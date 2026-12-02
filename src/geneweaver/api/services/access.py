"""Who may do what with gene sets, projects and groups, in one place (G3-796).

Every project, group and sharing endpoint asks here, and these rules are the database's
own where the database has one, so v3 and the legacy UI decide alike:

**Reading a gene set** is ``production.geneset_is_readable2``, set-based in
``geneweaver.db.query.readable``: the user owns it, it is public or in a public tier, one of
the user's groups shares it, one of the user's groups shares a project holding it, or the
user is an admin or curator. The gene-set and tool endpoints already read through it, so a
project or gene set shared here is honoured there with no change to them. A project route
never shows a gene set this rule refuses: a project's gene-set list leaves those out.

**Reading a project** is ``production.project_is_readable``: the user owns it, it is public
(``pj_groups = '0'``), or one of the user's groups shares it.

**Changing a project** -- its name, notes, star, gene sets, deletion -- is for its owner or a
GeneWeaver admin (``usr_admin`` 2 or 3, legacy's ``is_admin``), legacy's rule for removing a
project's gene sets. **Sharing a project** with groups is for its owner only, as in legacy.

**Adding a gene set to a project** needs the user to be able to read it. Legacy did not ask,
and a project shared with a group makes its gene sets readable by that group, so without this
a user could hand anyone a private gene set they cannot read themselves.

**Changing a group** -- its name, privacy, members, admins, deletion -- is for its admins
(``usr2grp.u2g_privileges = 1``). A member may leave. A group keeps at least one admin.

**Sharing a gene set** with groups is for its owner or a GeneWeaver admin. Legacy let anyone
who could read a gene set share it except a private (tier 5) one they did not own; tiers 1-4
are public already, so sharing one changes nothing and the rules agree in effect. A gene set
or project is shared only with groups the user belongs to.

Sharing never grants writing: the gene-set write endpoints stay owner-only, as in legacy.

**Concurrent changes** are serialised on the row they change, with ``SELECT ... FOR UPDATE``
held to the commit (``lock=True`` below): a gene set's row before rewriting ``gs_groups``, and
a group's row before any change to its members. A second request then waits, and decides on
what the first committed -- otherwise two shares could each overwrite the other's groups, and
two admins leaving at once could both pass the last-admin check and leave none.
"""

from collections.abc import Iterable
from typing import Any

from geneweaver.db import geneset as db_geneset
from psycopg import Cursor

from geneweaver.api.schemas.auth import User

#: ``usr2grp.u2g_privileges`` for a group admin; a member's is 0 or NULL.
GROUP_ADMIN = 1


class AccessError(Exception):
    """A request refused, with the HTTP status that says why."""

    status_code = 403


class SignInRequired(AccessError):
    """The caller is not signed in."""

    status_code = 401


class Forbidden(AccessError):
    """The caller may not do this."""

    status_code = 403


class NotFound(AccessError):
    """No such project, group or user."""

    status_code = 404


class Conflict(AccessError):
    """The request contradicts the current state (already a member, the last admin)."""

    status_code = 409


def user_id(user: User | None) -> int:
    """The signed-in caller's id.

    :raises SignInRequired: if there is no signed-in caller.
    """
    if user is None or user.id is None:
        raise SignInRequired("Sign in to use projects, groups and sharing.")
    return user.id


def is_site_admin(cursor: Cursor, uid: int) -> bool:
    """Whether the user is a GeneWeaver admin (``usr_admin`` 2 or 3, legacy's ``is_admin``)."""
    cursor.execute(
        "SELECT EXISTS (SELECT 1 FROM production.usr WHERE usr_id = %(uid)s"
        " AND usr_admin IN (2, 3)) AS admin",
        {"uid": uid},
    )
    return bool(_value(cursor.fetchone(), "admin"))


def _value(row: Any, key: str) -> Any:
    """One column of a row, from a dict row (the API's) or a tuple row."""
    if row is None:
        return None
    if isinstance(row, dict):
        return row[key]
    return row[0]


# --- Projects ---------------------------------------------------------------------------


def _project(cursor: Cursor, project_id: int, lock: bool = False) -> dict:
    cursor.execute(
        "SELECT pj_id, usr_id, pj_groups FROM production.project WHERE pj_id = %(pj)s"
        + (" FOR UPDATE" if lock else ""),
        {"pj": project_id},
    )
    row = cursor.fetchone()
    if row is None:
        raise NotFound(f"No project {project_id}.")
    return row


def can_read_project(cursor: Cursor, uid: int, project_id: int) -> bool:
    """``production.project_is_readable``: owner, public, or shared with one of their groups."""
    cursor.execute(
        "SELECT coalesce(production.project_is_readable(%(uid)s, %(pj)s), false) AS readable",
        {"uid": uid, "pj": project_id},
    )
    return bool(_value(cursor.fetchone(), "readable"))


def require_project_reader(cursor: Cursor, uid: int, project_id: int) -> dict:
    """The project, if the user may read it.

    :raises NotFound: no such project.
    :raises Forbidden: the user may not read it.
    """
    project = _project(cursor, project_id)
    if project["usr_id"] != uid and not can_read_project(cursor, uid, project_id):
        raise Forbidden(f"Project {project_id} is not shared with you.")
    return project


def require_project_editor(cursor: Cursor, uid: int, project_id: int) -> dict:
    """The project, if the user may change it: its owner, or a GeneWeaver admin.

    :raises NotFound: no such project.
    :raises Forbidden: the user may not change it.
    """
    project = _project(cursor, project_id)
    if project["usr_id"] != uid and not is_site_admin(cursor, uid):
        raise Forbidden(f"Only the owner of project {project_id} can change it.")
    return project


def require_project_owner(cursor: Cursor, uid: int, project_id: int, lock: bool = False) -> dict:
    """The project, if the user owns it (sharing a project is its owner's, as in legacy).

    With `lock`, locked to the commit, as for rewriting its `pj_groups`.

    :raises NotFound: no such project.
    :raises Forbidden: the user does not own it.
    """
    project = _project(cursor, project_id, lock=lock)
    if project["usr_id"] != uid:
        raise Forbidden(f"Only the owner of project {project_id} can share it.")
    return project


# --- Gene sets --------------------------------------------------------------------------


def readable_genesets(cursor: Cursor, uid: int, geneset_ids: Iterable[int]) -> set[int]:
    """Which of these gene sets the user may read (``geneset_is_readable2``'s rule)."""
    ids = sorted(set(geneset_ids))
    if not ids:
        return set()
    return db_geneset.readable_ids(cursor, uid, ids)


def require_readable_genesets(cursor: Cursor, uid: int, geneset_ids: Iterable[int]) -> None:
    """Refuse unless the user may read every one of these gene sets.

    A gene set that does not exist is refused the same way, so the answer does not say which
    private gene sets exist.

    :raises Forbidden: naming the gene sets the user may not read.
    """
    ids = set(geneset_ids)
    refused = sorted(ids - readable_genesets(cursor, uid, ids))
    if refused:
        names = ", ".join(f"GS{gs_id}" for gs_id in refused)
        raise Forbidden(f"You cannot read gene set(s) {names}.")


def require_geneset_sharer(cursor: Cursor, uid: int, geneset_id: int) -> dict:
    """The gene set, locked, if the user may change whom it is shared with: owner or admin.

    Locked to the commit, so `gs_groups` is rewritten from the value it has when written.

    :raises NotFound: no such gene set.
    :raises Forbidden: the user neither owns it nor is an admin.
    """
    cursor.execute(
        "SELECT gs_id, usr_id, cur_id, gs_groups FROM production.geneset WHERE gs_id = %(gs)s"
        " FOR UPDATE",
        {"gs": geneset_id},
    )
    geneset = cursor.fetchone()
    if geneset is None:
        raise NotFound(f"No gene set {geneset_id}.")
    if geneset["usr_id"] != uid and not is_site_admin(cursor, uid):
        raise Forbidden(f"Only the owner of GS{geneset_id} can change whom it is shared with.")
    return geneset


# --- Groups -----------------------------------------------------------------------------


def group_role(cursor: Cursor, uid: int, group_id: int) -> str | None:
    """``'admin'``, ``'member'``, or ``None`` if the user is not in the group."""
    cursor.execute(
        "SELECT u2g_privileges FROM production.usr2grp"
        " WHERE usr_id = %(uid)s AND grp_id = %(grp)s",
        {"uid": uid, "grp": group_id},
    )
    row = cursor.fetchone()
    if row is None:
        return None
    return "admin" if row["u2g_privileges"] == GROUP_ADMIN else "member"


def group(cursor: Cursor, group_id: int, lock: bool = False) -> dict:
    """The group's row; with `lock`, locked to the commit, serialising membership changes.

    :raises NotFound: no such group.
    """
    cursor.execute(
        "SELECT grp_id, grp_name, grp_private, grp_created FROM production.grp"
        " WHERE grp_id = %(grp)s" + (" FOR UPDATE" if lock else ""),
        {"grp": group_id},
    )
    row = cursor.fetchone()
    if row is None:
        raise NotFound(f"No group {group_id}.")
    return row


def require_group_member(cursor: Cursor, uid: int, group_id: int, lock: bool = False) -> str:
    """The user's role in the group, if they are in it; a GeneWeaver admin reads any group.

    :param lock: Lock the group first, for a change to its members (`group`).
    :raises NotFound: no such group.
    :raises Forbidden: the user is not in it.
    """
    group(cursor, group_id, lock=lock)
    role = group_role(cursor, uid, group_id)
    if role is None:
        if is_site_admin(cursor, uid):
            return "site_admin"
        raise Forbidden(f"You are not a member of group {group_id}.")
    return role


def require_group_admin(cursor: Cursor, uid: int, group_id: int, lock: bool = False) -> dict:
    """The group, if the user is one of its admins.

    :param lock: Lock the group first, for a change to it or its members (`group`): the
        user's role is then read after any change committed ahead of this one.
    :raises NotFound: no such group.
    :raises Forbidden: the user is not one of its admins.
    """
    row = group(cursor, group_id, lock=lock)
    if group_role(cursor, uid, group_id) != "admin":
        raise Forbidden(f"Only an admin of group {group_id} can change it.")
    return row


def member_groups(cursor: Cursor, uid: int) -> set[int]:
    """The groups the user belongs to, as admin or member."""
    cursor.execute(
        "SELECT grp_id FROM production.usr2grp WHERE usr_id = %(uid)s",
        {"uid": uid},
    )
    return {row["grp_id"] for row in cursor.fetchall()}


def require_member_groups(
    cursor: Cursor, uid: int, group_ids: Iterable[int], allowed: Iterable[int] = ()
) -> None:
    """Refuse unless the user belongs to every one of these groups.

    :param allowed: Groups accepted whether or not the user is in them -- those a project or
        gene set is already shared with, which an owner who has since left may keep.
    :raises Forbidden: naming the groups the user is not in.
    """
    outside = sorted(set(group_ids) - member_groups(cursor, uid) - set(allowed))
    if outside:
        raise Forbidden(
            "You can only share with groups you belong to; not a member of group(s) "
            + ", ".join(str(grp) for grp in outside)
            + "."
        )


# --- Legacy's comma-separated group lists -----------------------------------------------

#: ``gs_groups`` / ``pj_groups`` for "shared with no group" (private).
PRIVATE = "-1"
#: ``gs_groups`` / ``pj_groups`` for public.
PUBLIC = "0"


def parse_groups(value: str | None) -> list[int]:
    """The group ids in legacy's comma-separated column, less its private and public marks."""
    ids: list[int] = []
    for part in (value or "").split(","):
        part = part.strip()
        if part.lstrip("-").isdigit() and int(part) > 0 and int(part) not in ids:
            ids.append(int(part))
    return ids


def format_groups(group_ids: Iterable[int]) -> str:
    """Group ids as legacy writes them: ``'12,40'``, or ``'-1'`` for none."""
    ids = list(dict.fromkeys(group_ids))
    return ",".join(str(grp) for grp in ids) if ids else PRIVATE


def is_public(value: str | None) -> bool:
    """Whether legacy's group column marks the gene set or project public."""
    return PUBLIC in [part.strip() for part in (value or "").split(",")]
