"""Shared analysis results: the copies kept of shared runs, and who may read them (G3-845).

AsyncTask lets only a run's owner read it, and the API calls it with the caller's own token
(`services/asynctask.py`), so a run cannot be read from AsyncTask for anyone else. A shared
run is therefore *copied*: when its owner shares it, `tool_runs.share_run` reads the result
and recorded request from AsyncTask as the owner and stores them here
(``v3.tool_run_share``, db/v3/001-tool-run-sharing.sql), with whom it is shared. Recipients read the
copy. A completed run's result never changes, so the copy stays faithful.

A copy exists only while the run is shared with someone: making it private, deleting the run
through the API, or its expiry under ``TOOL_RUN_RETENTION_DAYS`` deletes it, and every share
with it. A run deleted on AsyncTask directly, not through the API, leaves its copy readable
until its owner unshares it.

**Who reads a copy**, besides its owner: a user it is shared with by name; a member of a
group it is shared with; and a signed-in user who opened its share link, while that link is
still the run's (`redeem_link`). Every reader's access to the run's gene sets is checked on
every read, by `tool_runs.read_run`, exactly as the owner's is.

**Share links** are random tokens (`secrets.token_urlsafe`, 256 bits). Only their SHA-256 is
stored, and a token is looked up by its hash, so neither the stored value nor the lookup's
timing reveals a token. The owner is shown a token once, when it is made; afterwards they can
replace it, which shuts out everyone who opened the old one. Tokens are never logged, and
never travel in a URL to the API: the page reads one from its own URL's fragment, which the
browser does not send, and posts it.

**Before its migration is applied** (``db/v3/001-tool-run-sharing.sql``), the API still works:
`ready` finds no tables, so listing, reading and deleting the owner's runs skip sharing, nothing
is shared with anyone, and the sharing routes answer 503 (`SharingUnavailable`). The check is
one query, repeated at most once a minute until the tables appear, then never again.

Every query is parameterised.
"""

import hashlib
import json
import secrets
import time
from collections.abc import Iterable
from typing import Any

from psycopg import Cursor
from psycopg.types.json import Jsonb

from geneweaver.api.core.config import settings
from geneweaver.api.services import access

#: Bytes of randomness in a share-link token.
LINK_TOKEN_BYTES = 32


def hash_token(token: str) -> str:
    """The stored form of a share-link token: its SHA-256, hex."""
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def new_token() -> str:
    """A fresh share-link token."""
    return secrets.token_urlsafe(LINK_TOKEN_BYTES)


class SharingUnavailable(access.AccessError):
    """The sharing tables do not exist yet: their migration has not been applied here."""

    status_code = 503


#: Seconds between looks for the sharing tables while they are missing.
READY_RECHECK_SECONDS = 60
_ready = False
_checked_at: float | None = None


def ready(cursor: Cursor) -> bool:
    """Whether the sharing tables exist. Once they do, the answer is kept and never asked again."""
    global _ready, _checked_at
    if _ready:
        return True
    now = time.monotonic()
    if _checked_at is not None and now - _checked_at < READY_RECHECK_SECONDS:
        return False
    cursor.execute("SELECT to_regclass('v3.tool_run_share') IS NOT NULL AS ready")
    row = cursor.fetchone()
    _checked_at = now
    _ready = bool(row and row["ready"])
    return _ready


def require_ready(cursor: Cursor) -> None:
    """Refuse a sharing request where the sharing tables do not exist yet."""
    if not ready(cursor):
        raise SharingUnavailable(
            "Sharing analyses is not available on this server yet. Try again later."
        )


#: The owner's name, from ``production.usr`` aliased ``o``.
_OWNER_NAME = (
    "trim(coalesce(o.usr_first_name, '') || ' ' || coalesce(o.usr_last_name, '')) AS owner_name"
)


#: Whether the user in ``%(uid)s`` is admitted to the copy aliased ``s``, other than as owner.
_ADMITTED = """(
    EXISTS (SELECT 1 FROM v3.tool_run_share_usr su
             WHERE su.run_id = s.run_id AND su.usr_id = %(uid)s)
    OR EXISTS (SELECT 1 FROM v3.tool_run_share_grp sg
                 JOIN production.usr2grp ug ON ug.grp_id = sg.grp_id
                WHERE sg.run_id = s.run_id AND ug.usr_id = %(uid)s)
    OR EXISTS (SELECT 1 FROM v3.tool_run_link_reader lr
                WHERE lr.run_id = s.run_id AND lr.usr_id = %(uid)s
                  AND lr.token_hash = s.link_token_hash)
)"""


def admitted_copy(cursor: Cursor, uid: int, run_id: int) -> dict[str, Any] | None:
    """The copy of another user's run that this user may read, or None.

    None also for the user's own run: its owner reads it from AsyncTask, live.
    """
    if not ready(cursor):
        return None
    cursor.execute(
        "SELECT s.run_id, s.usr_id, s.tool, s.name, s.geneset_ids, s.request, s.result,"
        " s.run_created, s.shared_at, " + _OWNER_NAME + " FROM v3.tool_run_share s"
        " JOIN production.usr o ON o.usr_id = s.usr_id"
        " WHERE s.run_id = %(run)s AND s.usr_id <> %(uid)s AND " + _ADMITTED,
        {"run": run_id, "uid": uid},
    )
    return cursor.fetchone()


def shared_run_ids(cursor: Cursor, uid: int, run_ids: Iterable[int]) -> set[int]:
    """Which of the owner's runs are shared with anyone."""
    ids = sorted(set(run_ids))
    if not ids or not ready(cursor):
        return set()
    cursor.execute(
        "SELECT run_id FROM v3.tool_run_share"
        " WHERE usr_id = %(uid)s AND run_id = ANY(%(ids)s::bigint[])",
        {"uid": uid, "ids": ids},
    )
    return {row["run_id"] for row in cursor.fetchall()}


def forget(cursor: Cursor, uid: int, run_ids: Iterable[int]) -> None:
    """Delete the owner's copies of these runs, and every share of them; commits."""
    ids = sorted(set(run_ids))
    if not ids or not ready(cursor):
        return
    cursor.execute(
        "DELETE FROM v3.tool_run_share WHERE usr_id = %(uid)s AND run_id = ANY(%(ids)s::bigint[])",
        {"uid": uid, "ids": ids},
    )
    cursor.connection.commit()


def list_shared_with(cursor: Cursor, uid: int, limit: int, offset: int) -> dict[str, Any]:
    """Other users' runs shared with this user by name or through their groups.

    Runs opened only by link are not listed: a link is for opening, not a share with them.
    Newest share first.
    """
    if not ready(cursor):
        return {"runs": [], "total": 0}
    direct = (
        "EXISTS (SELECT 1 FROM v3.tool_run_share_usr su"
        " WHERE su.run_id = s.run_id AND su.usr_id = %(uid)s)"
    )
    via_groups = (
        "ARRAY(SELECT g.grp_name FROM v3.tool_run_share_grp sg"
        " JOIN production.usr2grp ug ON ug.grp_id = sg.grp_id AND ug.usr_id = %(uid)s"
        " JOIN production.grp g ON g.grp_id = sg.grp_id"
        " WHERE sg.run_id = s.run_id ORDER BY lower(g.grp_name))"
    )
    # The total is counted in the outer query, after the filter on who it is shared with:
    # counted inside, it would include every other user's shares too.
    cursor.execute(
        "SELECT shared.*, count(*) OVER () AS total FROM ("
        " SELECT s.run_id, s.tool, s.name, s.geneset_ids, s.run_created AS created,"
        " s.shared_at, (s.request IS NOT NULL) AS can_rerun, "
        + _OWNER_NAME
        + ", "
        + direct
        + " AS shared_with_you, "
        + via_groups
        + " AS via_groups"
        " FROM v3.tool_run_share s JOIN production.usr o ON o.usr_id = s.usr_id"
        " WHERE s.usr_id <> %(uid)s) shared"
        " WHERE shared_with_you OR cardinality(via_groups) > 0"
        " ORDER BY shared_at DESC, run_id DESC LIMIT %(limit)s OFFSET %(offset)s",
        {"uid": uid, "limit": limit, "offset": offset},
    )
    rows = cursor.fetchall()
    total = rows[0]["total"] if rows else _count_shared_with(cursor, uid) if offset else 0
    return {
        "runs": [{key: value for key, value in row.items() if key != "total"} for row in rows],
        "total": total,
    }


def _count_shared_with(cursor: Cursor, uid: int) -> int:
    """How many runs are shared with the user: for a page past the last, which has no rows."""
    cursor.execute(
        "SELECT count(*) AS total FROM v3.tool_run_share s"
        " WHERE s.usr_id <> %(uid)s AND ("
        " EXISTS (SELECT 1 FROM v3.tool_run_share_usr su"
        " WHERE su.run_id = s.run_id AND su.usr_id = %(uid)s)"
        " OR EXISTS (SELECT 1 FROM v3.tool_run_share_grp sg"
        " JOIN production.usr2grp ug ON ug.grp_id = sg.grp_id"
        " WHERE sg.run_id = s.run_id AND ug.usr_id = %(uid)s))",
        {"uid": uid},
    )
    return cursor.fetchone()["total"]


def sharing(cursor: Cursor, uid: int, run_id: int) -> dict[str, Any]:
    """Whom the owner's run is shared with: groups, users, and whether it has a link."""
    require_ready(cursor)
    cursor.execute(
        "SELECT shared_at, link_token_hash IS NOT NULL AS link FROM v3.tool_run_share"
        " WHERE run_id = %(run)s AND usr_id = %(uid)s",
        {"run": run_id, "uid": uid},
    )
    row = cursor.fetchone()
    if row is None:
        return {"run_id": run_id, "groups": [], "users": [], "link": False, "shared_at": None}
    cursor.execute(
        "SELECT g.grp_id AS id, g.grp_name AS name FROM v3.tool_run_share_grp sg"
        " JOIN production.grp g ON g.grp_id = sg.grp_id"
        " WHERE sg.run_id = %(run)s ORDER BY lower(g.grp_name), g.grp_id",
        {"run": run_id},
    )
    groups = cursor.fetchall()
    cursor.execute(
        "SELECT u.usr_id AS id, u.usr_email AS email,"
        " trim(coalesce(u.usr_first_name, '') || ' ' || coalesce(u.usr_last_name, '')) AS name"
        " FROM v3.tool_run_share_usr su JOIN production.usr u ON u.usr_id = su.usr_id"
        " WHERE su.run_id = %(run)s ORDER BY lower(u.usr_email), u.usr_id",
        {"run": run_id},
    )
    users = cursor.fetchall()
    return {
        "run_id": run_id,
        "groups": groups,
        "users": users,
        "link": bool(row["link"]),
        "shared_at": row["shared_at"],
    }


def _users_by_email(cursor: Cursor, emails: Iterable[str]) -> dict[str, int]:
    """Each email's GeneWeaver user, as adding a group member finds them.

    :raises access.NotFound: naming the emails no user has.
    """
    wanted = list(dict.fromkeys(email.strip().lower() for email in emails if email.strip()))
    if not wanted:
        return {}
    cursor.execute(
        "SELECT DISTINCT ON (lower(usr_email)) lower(usr_email) AS email, usr_id"
        " FROM production.usr WHERE lower(usr_email) = ANY(%(emails)s)"
        " ORDER BY lower(usr_email), usr_id",
        {"emails": wanted},
    )
    found = {row["email"]: row["usr_id"] for row in cursor.fetchall()}
    missing = [email for email in wanted if email not in found]
    if missing:
        raise access.NotFound(f"No GeneWeaver user has the email(s) {', '.join(missing)}.")
    return found


def _existing_groups(cursor: Cursor, group_ids: list[int]) -> None:
    """:raises access.NotFound: naming the groups that do not exist."""
    if not group_ids:
        return
    cursor.execute(
        "SELECT grp_id FROM production.grp WHERE grp_id = ANY(%(ids)s)", {"ids": group_ids}
    )
    missing = set(group_ids) - {row["grp_id"] for row in cursor.fetchall()}
    if missing:
        raise access.NotFound(f"No group(s) {', '.join(str(g) for g in sorted(missing))}.")


def result_size(result: Any) -> int:
    """How many bytes a result takes as JSON, as it is stored."""
    return len(json.dumps(result, separators=(",", ":"), default=str).encode("utf-8"))


def save(
    cursor: Cursor,
    uid: int,
    run: dict[str, Any],
    group_ids: list[int],
    emails: list[str],
    link: bool,
    replace_link: bool,
) -> str | None:
    """Store or refresh the owner's copy of a run, and share it with exactly these.

    The caller has checked, through AsyncTask, that ``uid`` owns the run and that it
    completed. Groups must be the owner's, though one the run is shared with already may stay
    after they have left it, as for projects. Commits.

    :param run: ``run_id``, ``workflow_id``, ``tool``, ``name``, ``geneset_ids``, ``request``,
        ``result`` and ``created``, as read from AsyncTask.
    :param link: Whether the run has a share link; ``False`` turns it off.
    :param replace_link: Make a new link even if it has one, shutting out the old one's readers.
    :return: The new link's token, if one was made -- the only time it is ever shown.
    :raises access.Forbidden: a group the owner is not in.
    :raises access.NotFound: a group or email that does not exist.
    :raises SharingUnavailable: the sharing tables do not exist yet.
    """
    require_ready(cursor)
    run_id = run["run_id"]
    # A row under this run id from before an AsyncTask reset is another run's: drop it.
    cursor.execute(
        "DELETE FROM v3.tool_run_share"
        " WHERE run_id = %(run)s AND workflow_id IS DISTINCT FROM %(workflow)s",
        {"run": run_id, "workflow": run["workflow_id"]},
    )
    # Inserting or updating locks the row to the commit, so concurrent shares of one run
    # take turns, each deciding on what the one before committed.
    cursor.execute(
        "INSERT INTO v3.tool_run_share"
        " (run_id, workflow_id, usr_id, tool, name, geneset_ids, request, result, run_created)"
        " VALUES (%(run)s, %(workflow)s, %(uid)s, %(tool)s, %(name)s, %(genesets)s,"
        " %(request)s, %(result)s, %(created)s)"
        " ON CONFLICT (run_id) DO UPDATE SET tool = EXCLUDED.tool, name = EXCLUDED.name,"
        " geneset_ids = EXCLUDED.geneset_ids, request = EXCLUDED.request,"
        " result = EXCLUDED.result, run_created = EXCLUDED.run_created, updated_at = now()"
        " WHERE tool_run_share.usr_id = EXCLUDED.usr_id"
        " RETURNING link_token_hash",
        {
            "run": run_id,
            "workflow": run["workflow_id"],
            "uid": uid,
            "tool": run["tool"],
            "name": run.get("name"),
            "genesets": list(run["geneset_ids"]),
            "request": None if run.get("request") is None else Jsonb(run["request"]),
            "result": Jsonb(run["result"]),
            "created": run.get("created"),
        },
    )
    stored = cursor.fetchone()
    if stored is None:
        # The same run and workflow under another owner: AsyncTask says otherwise, so the
        # row cannot be this caller's to change.
        raise access.Forbidden(f"Run {run_id} is not yours to share.")
    cursor.execute(
        "SELECT grp_id FROM v3.tool_run_share_grp WHERE run_id = %(run)s",
        {"run": run_id},
    )
    current_groups = [row["grp_id"] for row in cursor.fetchall()]
    access.require_member_groups(cursor, uid, group_ids, allowed=current_groups)
    _existing_groups(cursor, group_ids)
    user_ids = sorted(set(_users_by_email(cursor, emails).values()) - {uid})

    cursor.execute("DELETE FROM v3.tool_run_share_grp WHERE run_id = %(run)s", {"run": run_id})
    if group_ids:
        cursor.execute(
            "INSERT INTO v3.tool_run_share_grp (run_id, grp_id)"
            " SELECT %(run)s, grp_id FROM unnest(%(ids)s::integer[]) AS grp_id",
            {"run": run_id, "ids": group_ids},
        )
    cursor.execute("DELETE FROM v3.tool_run_share_usr WHERE run_id = %(run)s", {"run": run_id})
    if user_ids:
        cursor.execute(
            "INSERT INTO v3.tool_run_share_usr (run_id, usr_id)"
            " SELECT %(run)s, usr_id FROM unnest(%(ids)s::integer[]) AS usr_id",
            {"run": run_id, "ids": user_ids},
        )

    token = None
    if link and (replace_link or stored["link_token_hash"] is None):
        token = new_token()
        link_hash: str | None = hash_token(token)
    elif link:
        link_hash = stored["link_token_hash"]
    else:
        link_hash = None
    if link_hash != stored["link_token_hash"]:
        cursor.execute(
            "UPDATE v3.tool_run_share SET link_token_hash = %(hash)s WHERE run_id = %(run)s",
            {"hash": link_hash, "run": run_id},
        )
        # Readers of the old link are shut out by the hash already; drop their rows too.
        cursor.execute(
            "DELETE FROM v3.tool_run_link_reader WHERE run_id = %(run)s",
            {"run": run_id},
        )
    cursor.connection.commit()
    return token


def redeem_link(cursor: Cursor, uid: int, token: str) -> int:
    """Admit the user to the run a share link is for; the run's id. Commits.

    Its owner is not recorded as a reader: they read their run from AsyncTask.

    :raises access.NotFound: no run has this link -- never had, turned off, or replaced.
    """
    require_ready(cursor)
    token_hash = hash_token(token)
    cursor.execute(
        "SELECT run_id, usr_id FROM v3.tool_run_share WHERE link_token_hash = %(hash)s",
        {"hash": token_hash},
    )
    row = cursor.fetchone()
    if row is None:
        raise access.NotFound(
            "This share link does not work: it was turned off or replaced by the person "
            "who shared the analysis, or the analysis is no longer shared."
        )
    if row["usr_id"] != uid:
        cursor.execute(
            "INSERT INTO v3.tool_run_link_reader (run_id, usr_id, token_hash)"
            " VALUES (%(run)s, %(uid)s, %(hash)s)"
            " ON CONFLICT (run_id, usr_id) DO UPDATE"
            " SET token_hash = EXCLUDED.token_hash, redeemed_at = now()",
            {"run": row["run_id"], "uid": uid, "hash": token_hash},
        )
        cursor.connection.commit()
    return row["run_id"]


def unreadable_recipients(
    cursor: Cursor, uid: int, run_id: int, geneset_ids: list[int]
) -> dict[str, Any]:
    """The run's recipients who cannot read all of its gene sets, to warn its owner.

    Recipients are the users it is shared with and the members of its groups, less the
    owner; at most ``TOOL_RUN_SHARE_CHECK_RECIPIENTS`` are checked, one query each, and the
    rest counted as ``unchecked``. Link readers are not known in advance and are not counted.
    """
    cursor.execute(
        "SELECT r.usr_id AS id,"
        " trim(coalesce(u.usr_first_name, '') || ' ' || coalesce(u.usr_last_name, '')) AS name"
        " FROM (SELECT usr_id FROM v3.tool_run_share_usr WHERE run_id = %(run)s"
        "       UNION SELECT ug.usr_id FROM v3.tool_run_share_grp sg"
        "       JOIN production.usr2grp ug ON ug.grp_id = sg.grp_id"
        "       WHERE sg.run_id = %(run)s) r"
        " JOIN production.usr u ON u.usr_id = r.usr_id"
        " WHERE r.usr_id <> %(uid)s ORDER BY r.usr_id",
        {"run": run_id, "uid": uid},
    )
    recipients = cursor.fetchall()
    limit = max(settings.TOOL_RUN_SHARE_CHECK_RECIPIENTS, 0)
    unreadable = []
    for recipient in recipients[:limit]:
        readable = access.readable_genesets(cursor, recipient["id"], geneset_ids)
        missing = sorted(set(geneset_ids) - readable)
        if missing:
            unreadable.append({**recipient, "geneset_ids": missing})
    return {
        "recipients": len(recipients),
        "unreadable": unreadable,
        "unchecked": max(len(recipients) - limit, 0),
    }
