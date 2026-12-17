"""Which groups a gene set is shared with (G3-796).

``geneset.gs_groups`` is legacy's comma-separated group ids: ``'0'`` for a public gene set,
``'-1'`` for a private one shared with no group. Sharing a private gene set with a group
lets the group's members read it, through ``geneset_is_readable2`` -- the rule every gene-set
and tool endpoint already applies, so sharing here is honoured there with no change to them.

Owner or GeneWeaver admin only, and only with the user's own groups (``services/access.py``).
A public gene set is readable by everyone already: sharing one is refused rather than
recorded, as legacy's ``add_geneset_group`` refuses it.
"""

from psycopg import Cursor

from geneweaver.api.schemas.auth import User
from geneweaver.api.services import access


def _present(cursor: Cursor, geneset: dict, uid: int, owner_view: bool) -> dict:
    groups = access.parse_groups(geneset["gs_groups"])
    names: dict[int, str] = {}
    if groups:
        cursor.execute(
            "SELECT grp_id, grp_name FROM production.grp WHERE grp_id = ANY(%(ids)s)",
            {"ids": groups},
        )
        names = {row["grp_id"]: row["grp_name"] for row in cursor.fetchall()}
    visible = set(names) if owner_view else set(names) & access.member_groups(cursor, uid)
    return {
        "geneset_id": geneset["gs_id"],
        "public": access.is_public(geneset["gs_groups"]),
        "groups": [{"id": grp, "name": names[grp]} for grp in groups if grp in visible],
        # Whether the caller may change the sharing (owner or admin), so a page offers it
        # only to them: `require_geneset_sharer`'s rule.
        "can_share": owner_view,
    }


def _geneset(cursor: Cursor, geneset_id: int) -> dict:
    cursor.execute(
        "SELECT gs_id, usr_id, gs_groups FROM production.geneset WHERE gs_id = %(gs)s",
        {"gs": geneset_id},
    )
    row = cursor.fetchone()
    if row is None:
        raise access.NotFound(f"No gene set {geneset_id}.")
    return row


def get_sharing(cursor: Cursor, user: User | None, geneset_id: int) -> dict:
    """Whom a gene set the caller can read is shared with.

    Its owner (or an admin) sees every group; anyone else sees only the groups of theirs it
    is shared through.
    """
    uid = access.user_id(user)
    access.require_readable_genesets(cursor, uid, [geneset_id])
    geneset = _geneset(cursor, geneset_id)
    owner_view = geneset["usr_id"] == uid or access.is_site_admin(cursor, uid)
    return _present(cursor, geneset, uid, owner_view)


def share(cursor: Cursor, user: User | None, geneset_id: int, group_ids: list[int]) -> dict:
    """Share the gene set with these groups too; groups it is shared with already stay."""
    uid = access.user_id(user)
    geneset = access.require_geneset_sharer(cursor, uid, geneset_id)
    if access.is_public(geneset["gs_groups"]):
        raise access.Conflict(f"GS{geneset_id} is public: everyone can read it already.")
    access.require_member_groups(cursor, uid, group_ids)
    groups = access.parse_groups(geneset["gs_groups"]) + list(group_ids)
    cursor.execute(
        "UPDATE production.geneset SET gs_groups = %(groups)s WHERE gs_id = %(gs)s",
        {"groups": access.format_groups(groups), "gs": geneset_id},
    )
    cursor.connection.commit()
    return _present(cursor, _geneset(cursor, geneset_id), uid, True)


def unshare(cursor: Cursor, user: User | None, geneset_id: int, group_id: int) -> dict:
    """Stop sharing the gene set with a group; with none left it is private (``'-1'``)."""
    uid = access.user_id(user)
    geneset = access.require_geneset_sharer(cursor, uid, geneset_id)
    groups = access.parse_groups(geneset["gs_groups"])
    if group_id not in groups:
        raise access.NotFound(f"GS{geneset_id} is not shared with group {group_id}.")
    remaining = [grp for grp in groups if grp != group_id]
    value = access.format_groups(remaining)
    if access.is_public(geneset["gs_groups"]):
        value = access.PUBLIC if not remaining else f"{access.PUBLIC},{value}"
    cursor.execute(
        "UPDATE production.geneset SET gs_groups = %(groups)s WHERE gs_id = %(gs)s",
        {"groups": value, "gs": geneset_id},
    )
    cursor.connection.commit()
    return _present(cursor, _geneset(cursor, geneset_id), uid, True)
