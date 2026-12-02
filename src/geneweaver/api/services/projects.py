"""Projects: a user's named collections of gene sets, shared with groups (G3-796).

Rows are legacy's own (``production.project`` and ``project2geneset``), written the way the
legacy UI writes them, so a project made here is the same project there:

- ``pj_groups`` is the comma-separated ids of the groups it is shared with, ``'-1'`` for none
  and ``'0'`` for public;
- ``pj_star`` is ``'t'`` or ``'f'``;
- ``pj_created`` and ``project2geneset.modified_on`` are set on insert.

Who may do what is ``services/access.py``. Every query is parameterised.
"""

from geneweaver.db.query.readable import readable_by
from psycopg import Cursor
from psycopg.sql import SQL

from geneweaver.api.schemas.auth import User
from geneweaver.api.services import access

#: A project as the API answers with it; `groups` and `geneset_count` are added per query.
_PROJECT_COLUMNS = SQL("""
    p.pj_id AS id,
    p.pj_name AS name,
    coalesce(p.pj_notes, '') AS notes,
    p.pj_created AS created,
    coalesce(p.pj_star = 't', false) AS starred,
    p.usr_id AS owner_id,
    trim(coalesce(u.usr_first_name, '') || ' ' || coalesce(u.usr_last_name, '')) AS owner_name,
    p.pj_groups AS pj_groups,
    (SELECT count(*) FROM production.project2geneset p2g
      WHERE p2g.pj_id = p.pj_id) AS geneset_count
""")

_FROM = SQL("""
    FROM production.project p
    LEFT JOIN production.usr u ON u.usr_id = p.usr_id
""")


def _group_names(cursor: Cursor, group_ids: set[int]) -> dict[int, str]:
    if not group_ids:
        return {}
    cursor.execute(
        "SELECT grp_id, grp_name FROM production.grp WHERE grp_id = ANY(%(ids)s)",
        {"ids": sorted(group_ids)},
    )
    return {row["grp_id"]: row["grp_name"] for row in cursor.fetchall()}


def _present(cursor: Cursor, rows: list[dict], uid: int) -> list[dict]:
    """The rows as the API answers: groups named, `public`, and whether the caller owns it.

    A project's groups are listed for its owner. Anyone else it is shared with sees the
    groups of theirs it is shared through, not the owner's other groups.
    """
    ids = {grp for row in rows for grp in access.parse_groups(row["pj_groups"])}
    names = _group_names(cursor, ids)
    mine = access.member_groups(cursor, uid) if any(r["owner_id"] != uid for r in rows) else set()
    projects = []
    for row in rows:
        project = {key: value for key, value in row.items() if key != "pj_groups"}
        owned = row["owner_id"] == uid
        groups = access.parse_groups(row["pj_groups"])
        project["is_owner"] = owned
        project["public"] = access.is_public(row["pj_groups"])
        project["groups"] = [
            {"id": grp, "name": names.get(grp)}
            for grp in groups
            if grp in names and (owned or grp in mine)
        ]
        projects.append(project)
    return projects


def list_projects(cursor: Cursor, user: User | None, shared: bool = False) -> list[dict]:
    """The caller's projects -- or, with `shared`, other users' projects shared with them.

    Starred first, then by name, as legacy lists them.
    """
    uid = access.user_id(user)
    if shared:
        # Unshared projects ('-1', nearly all of them) are skipped before the per-row check.
        where = SQL(
            "WHERE p.usr_id IS DISTINCT FROM %(uid)s"
            " AND p.pj_groups IS DISTINCT FROM '-1'"
            " AND production.project_is_readable(%(uid)s, p.pj_id)"
        )
    else:
        where = SQL("WHERE p.usr_id = %(uid)s")
    cursor.execute(
        SQL(
            "SELECT {columns} {source} {where}"
            " ORDER BY coalesce(p.pj_star = 't', false) DESC, lower(p.pj_name), p.pj_id"
        ).format(columns=_PROJECT_COLUMNS, source=_FROM, where=where),
        {"uid": uid},
    )
    return _present(cursor, cursor.fetchall(), uid)


def _one(cursor: Cursor, project_id: int, uid: int) -> dict:
    cursor.execute(
        SQL("SELECT {columns} {source} WHERE p.pj_id = %(pj)s").format(
            columns=_PROJECT_COLUMNS, source=_FROM
        ),
        {"pj": project_id},
    )
    return _present(cursor, [cursor.fetchone()], uid)[0]


def get_project(cursor: Cursor, user: User | None, project_id: int) -> dict:
    """One project the caller may read."""
    uid = access.user_id(user)
    access.require_project_reader(cursor, uid, project_id)
    return _one(cursor, project_id, uid)


def create_project(
    cursor: Cursor,
    user: User | None,
    name: str,
    notes: str = "",
    starred: bool = False,
    geneset_ids: list[int] | None = None,
) -> dict:
    """A new project of the caller's, private, holding `geneset_ids` if given.

    The gene sets must be ones the caller can read; if any is not, nothing is created.
    """
    uid = access.user_id(user)
    if geneset_ids:
        access.require_readable_genesets(cursor, uid, geneset_ids)
    cursor.execute(
        "INSERT INTO production.project (pj_name, usr_id, pj_notes, pj_star, pj_groups, pj_created)"
        " VALUES (%(name)s, %(uid)s, %(notes)s, %(star)s, %(groups)s, now()) RETURNING pj_id",
        {
            "name": name,
            "uid": uid,
            "notes": notes,
            "star": "t" if starred else "f",
            "groups": access.PRIVATE,
        },
    )
    project_id = cursor.fetchone()["pj_id"]
    if geneset_ids:
        _insert_genesets(cursor, project_id, geneset_ids)
    cursor.connection.commit()
    return _one(cursor, project_id, uid)


def update_project(
    cursor: Cursor,
    user: User | None,
    project_id: int,
    name: str | None = None,
    notes: str | None = None,
    starred: bool | None = None,
) -> dict:
    """Rename, re-note or (un)star a project; owner or GeneWeaver admin."""
    uid = access.user_id(user)
    access.require_project_editor(cursor, uid, project_id)
    if name is not None or notes is not None or starred is not None:
        cursor.execute(
            "UPDATE production.project SET pj_name = coalesce(%(name)s, pj_name),"
            " pj_notes = coalesce(%(notes)s, pj_notes), pj_star = coalesce(%(star)s, pj_star)"
            " WHERE pj_id = %(pj)s",
            {
                "name": name,
                "notes": notes,
                "star": None if starred is None else ("t" if starred else "f"),
                "pj": project_id,
            },
        )
        cursor.connection.commit()
    return _one(cursor, project_id, uid)


def delete_project(cursor: Cursor, user: User | None, project_id: int) -> None:
    """Delete a project and its gene-set links (not the gene sets); owner or admin."""
    uid = access.user_id(user)
    access.require_project_editor(cursor, uid, project_id)
    cursor.execute(
        "DELETE FROM production.project2geneset WHERE pj_id = %(pj)s", {"pj": project_id}
    )
    cursor.execute("DELETE FROM production.project WHERE pj_id = %(pj)s", {"pj": project_id})
    cursor.connection.commit()


_GENESET_COLUMNS = SQL("""
    g.gs_id AS id,
    g.gs_name AS name,
    g.gs_abbreviation AS abbreviation,
    g.sp_id AS species_id,
    g.cur_id AS curation_id,
    g.gs_count AS count,
    g.gs_threshold_type AS score_type,
    g.gs_status AS status,
    p2g.modified_on AS added
""")


def list_project_genesets(cursor: Cursor, user: User | None, project_id: int) -> dict:
    """The project's gene sets that the caller can read, and how many others it holds.

    A project shared with someone may hold gene sets shared with its owner but not with
    them; those are counted in `withheld`, not listed -- the gene-set rule decides, here as
    on every other route.
    """
    uid = access.user_id(user)
    access.require_project_reader(cursor, uid, project_id)
    cursor.execute(
        SQL(
            "SELECT {columns} FROM production.project2geneset p2g"
            " JOIN production.geneset g ON g.gs_id = p2g.gs_id"
            " WHERE p2g.pj_id = %(pj)s AND {readable} ORDER BY g.gs_id"
        ).format(columns=_GENESET_COLUMNS, readable=readable_by("g", "uid")),
        {"pj": project_id, "uid": uid},
    )
    genesets = cursor.fetchall()
    cursor.execute(
        "SELECT count(*) AS total FROM production.project2geneset WHERE pj_id = %(pj)s",
        {"pj": project_id},
    )
    total = cursor.fetchone()["total"]
    return {
        "project_id": project_id,
        "genesets": genesets,
        "withheld": max(total - len(genesets), 0),
    }


def _insert_genesets(cursor: Cursor, project_id: int, geneset_ids: list[int]) -> list[int]:
    """Link the gene sets to the project, skipping those already in it; the ids added."""
    cursor.execute(
        "INSERT INTO production.project2geneset (pj_id, gs_id, modified_on)"
        " SELECT %(pj)s, gs_id, now() FROM unnest(%(ids)s::bigint[]) AS gs_id"
        " ON CONFLICT (pj_id, gs_id) DO NOTHING RETURNING gs_id",
        {"pj": project_id, "ids": list(geneset_ids)},
    )
    return sorted(row["gs_id"] for row in cursor.fetchall())


def add_genesets(
    cursor: Cursor, user: User | None, project_id: int, geneset_ids: list[int]
) -> dict:
    """Add gene sets the caller can read to a project of theirs (owner or admin).

    All or nothing: one gene set the caller cannot read refuses the request.
    """
    uid = access.user_id(user)
    access.require_project_editor(cursor, uid, project_id)
    access.require_readable_genesets(cursor, uid, geneset_ids)
    added = _insert_genesets(cursor, project_id, geneset_ids)
    cursor.connection.commit()
    return {
        "project_id": project_id,
        "added": added,
        "already_in_project": sorted(set(geneset_ids) - set(added)),
    }


def remove_genesets(
    cursor: Cursor, user: User | None, project_id: int, geneset_ids: list[int]
) -> dict:
    """Take gene sets out of a project (owner or admin); ids not in it are ignored."""
    uid = access.user_id(user)
    access.require_project_editor(cursor, uid, project_id)
    cursor.execute(
        "DELETE FROM production.project2geneset"
        " WHERE pj_id = %(pj)s AND gs_id = ANY(%(ids)s::bigint[]) RETURNING gs_id",
        {"pj": project_id, "ids": list(geneset_ids)},
    )
    removed = sorted(row["gs_id"] for row in cursor.fetchall())
    cursor.connection.commit()
    return {"project_id": project_id, "removed": removed}


def share_project(
    cursor: Cursor, user: User | None, project_id: int, group_ids: list[int]
) -> dict:
    """Share the project with exactly these groups; an empty list makes it private again.

    Owner only, as in legacy. The groups must be the owner's own, though a group the project
    is already shared with may stay after the owner has left it. Replaces a public project's
    ``'0'`` too: there is no making a project public here, as legacy offered none.
    """
    uid = access.user_id(user)
    project = access.require_project_owner(cursor, uid, project_id, lock=True)
    current = access.parse_groups(project["pj_groups"])
    access.require_member_groups(cursor, uid, group_ids, allowed=current)
    missing = set(group_ids) - set(_group_names(cursor, set(group_ids)))
    if missing:
        raise access.NotFound(f"No group(s) {', '.join(str(g) for g in sorted(missing))}.")
    cursor.execute(
        "UPDATE production.project SET pj_groups = %(groups)s WHERE pj_id = %(pj)s",
        {"groups": access.format_groups(group_ids), "pj": project_id},
    )
    cursor.connection.commit()
    return _one(cursor, project_id, uid)
