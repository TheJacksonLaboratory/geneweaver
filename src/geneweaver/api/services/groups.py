"""Groups: users who share gene sets and projects with each other (G3-796).

Rows are legacy's own (``production.grp`` and ``usr2grp``), written as the legacy UI writes
them, so a group made here is the same group there:

- a member's ``u2g_privileges`` is 1 for an admin and 0 for a member, ``u2g_status`` 2;
- the group's creator is its first admin;
- a public group (``grp_private`` false) can be joined by anyone signed in;
- deleting a group removes it from every project shared with it, as legacy does.

Legacy notifies a user added to or removed from a group, or promoted or demoted, with an
in-app notification (``production.notifications``); so does this. Legacy also emails users
who opted in to email notifications; this does not -- the API sends no email.

Who may do what is ``services/access.py``. Every change to a group or its members locks the
group's row first, so concurrent changes are decided one after the other: the last-admin
check cannot be passed by two requests at once. Every query is parameterised.
"""

from psycopg import Cursor
from psycopg.sql import SQL

from geneweaver.api.schemas.auth import User
from geneweaver.api.services import access

#: ``u2g_status`` legacy gives an active member.
ACTIVE = 2


def _summary(row: dict, role: str | None) -> dict:
    return {
        "id": row["grp_id"],
        "name": row["grp_name"],
        "private": row["grp_private"] is not False,
        "created": row["grp_created"],
        "role": role,
        "member_count": row.get("member_count"),
    }


_GROUP_COLUMNS = SQL("""
    g.grp_id, g.grp_name, g.grp_private, g.grp_created,
    (SELECT count(*) FROM production.usr2grp m WHERE m.grp_id = g.grp_id) AS member_count
""")


def list_groups(cursor: Cursor, user: User | None) -> list[dict]:
    """The groups the caller belongs to, with their role in each, by name."""
    uid = access.user_id(user)
    cursor.execute(
        SQL(
            "SELECT {columns}, u2g.u2g_privileges"
            " FROM production.grp g JOIN production.usr2grp u2g ON u2g.grp_id = g.grp_id"
            " WHERE u2g.usr_id = %(uid)s ORDER BY lower(g.grp_name), g.grp_id"
        ).format(columns=_GROUP_COLUMNS),
        {"uid": uid},
    )
    return [
        _summary(row, "admin" if row["u2g_privileges"] == access.GROUP_ADMIN else "member")
        for row in cursor.fetchall()
    ]


def list_public_groups(cursor: Cursor, user: User | None) -> list[dict]:
    """Public groups the caller is not in, which they may join (legacy's "other groups")."""
    uid = access.user_id(user)
    cursor.execute(
        SQL(
            "SELECT {columns} FROM production.grp g"
            " WHERE g.grp_private IS FALSE AND NOT EXISTS (SELECT 1 FROM production.usr2grp u2g"
            "   WHERE u2g.grp_id = g.grp_id AND u2g.usr_id = %(uid)s)"
            " ORDER BY lower(g.grp_name), g.grp_id"
        ).format(columns=_GROUP_COLUMNS),
        {"uid": uid},
    )
    return [_summary(row, None) for row in cursor.fetchall()]


def _members(cursor: Cursor, group_id: int) -> list[dict]:
    cursor.execute(
        "SELECT u.usr_id AS id, u.usr_email AS email,"
        " trim(coalesce(u.usr_first_name, '') || ' ' || coalesce(u.usr_last_name, '')) AS name,"
        " coalesce(u2g.u2g_privileges = %(admin)s, false) AS admin"
        " FROM production.usr2grp u2g JOIN production.usr u ON u.usr_id = u2g.usr_id"
        " WHERE u2g.grp_id = %(grp)s ORDER BY admin DESC, lower(u.usr_email)",
        {"grp": group_id, "admin": access.GROUP_ADMIN},
    )
    return cursor.fetchall()


def get_group(cursor: Cursor, user: User | None, group_id: int) -> dict:
    """A group the caller belongs to, with its members; a GeneWeaver admin reads any."""
    uid = access.user_id(user)
    role = access.require_group_member(cursor, uid, group_id)
    cursor.execute(
        SQL("SELECT {columns} FROM production.grp g WHERE g.grp_id = %(grp)s").format(
            columns=_GROUP_COLUMNS
        ),
        {"grp": group_id},
    )
    group = _summary(cursor.fetchone(), None if role == "site_admin" else role)
    # `is_you` marks the caller's own row, so a page can offer "Leave" there and not
    # "Remove", without knowing the caller's GeneWeaver id.
    group["members"] = [
        {**member, "is_you": member["id"] == uid} for member in _members(cursor, group_id)
    ]
    return group


def _notify(cursor: Cursor, user_ids: list[int], subject: str, message: str) -> None:
    """Legacy's in-app notification, one row per user."""
    for target in user_ids:
        cursor.execute(
            "INSERT INTO production.notifications (usr_id, subject, message)"
            " VALUES (%(uid)s, %(subject)s, %(message)s)",
            {"uid": target, "subject": subject, "message": message},
        )


def _name(cursor: Cursor, uid: int) -> str:
    cursor.execute(
        "SELECT trim(coalesce(usr_first_name, '') || ' ' || coalesce(usr_last_name, ''))"
        " AS name, usr_email FROM production.usr WHERE usr_id = %(uid)s",
        {"uid": uid},
    )
    row = cursor.fetchone()
    return (row["name"] or row["usr_email"]) if row else "a GeneWeaver user"


def create_group(cursor: Cursor, user: User | None, name: str, private: bool = True) -> dict:
    """A new group, with the caller as its admin."""
    uid = access.user_id(user)
    cursor.execute(
        "INSERT INTO production.grp (grp_name, grp_private, grp_created)"
        " VALUES (%(name)s, %(private)s, now()) RETURNING grp_id",
        {"name": name, "private": private},
    )
    group_id = cursor.fetchone()["grp_id"]
    cursor.execute(
        "INSERT INTO production.usr2grp (grp_id, usr_id, u2g_privileges, u2g_status, u2g_created)"
        " VALUES (%(grp)s, %(uid)s, %(admin)s, %(status)s, now())",
        {"grp": group_id, "uid": uid, "admin": access.GROUP_ADMIN, "status": ACTIVE},
    )
    cursor.connection.commit()
    return get_group(cursor, user, group_id)


def update_group(
    cursor: Cursor,
    user: User | None,
    group_id: int,
    name: str | None = None,
    private: bool | None = None,
) -> dict:
    """Rename a group or change whether it is private; group admins only."""
    uid = access.user_id(user)
    access.require_group_admin(cursor, uid, group_id, lock=True)
    if name is not None or private is not None:
        cursor.execute(
            "UPDATE production.grp SET grp_name = coalesce(%(name)s, grp_name),"
            " grp_private = coalesce(%(private)s, grp_private) WHERE grp_id = %(grp)s",
            {"name": name, "private": private, "grp": group_id},
        )
        cursor.connection.commit()
    return get_group(cursor, user, group_id)


def delete_group(cursor: Cursor, user: User | None, group_id: int) -> None:
    """Delete a group: its members, then it, then it from every project shared with it.

    Group admins only. Gene sets shared with the group keep its id in ``gs_groups``, as in
    legacy; with no members left it gives no one access.
    """
    uid = access.user_id(user)
    access.require_group_admin(cursor, uid, group_id, lock=True)
    cursor.execute(
        "SELECT pj_id, pj_groups FROM production.project"
        " WHERE %(grp)s = ANY(string_to_array(replace(pj_groups, ' ', ''), ','))"
        # Locked, so a project shared at the same moment is not overwritten from a stale read.
        " FOR UPDATE",
        {"grp": str(group_id)},
    )
    for project in cursor.fetchall():
        remaining = [grp for grp in access.parse_groups(project["pj_groups"]) if grp != group_id]
        groups = access.format_groups(remaining)
        if access.is_public(project["pj_groups"]):
            groups = access.PUBLIC if not remaining else f"{access.PUBLIC},{groups}"
        cursor.execute(
            "UPDATE production.project SET pj_groups = %(groups)s WHERE pj_id = %(pj)s",
            {"groups": groups, "pj": project["pj_id"]},
        )
    cursor.execute("DELETE FROM production.usr2grp WHERE grp_id = %(grp)s", {"grp": group_id})
    cursor.execute("DELETE FROM production.grp WHERE grp_id = %(grp)s", {"grp": group_id})
    cursor.connection.commit()


def _admin_count(cursor: Cursor, group_id: int) -> int:
    cursor.execute(
        "SELECT count(*) AS admins FROM production.usr2grp"
        " WHERE grp_id = %(grp)s AND u2g_privileges = %(admin)s",
        {"grp": group_id, "admin": access.GROUP_ADMIN},
    )
    return cursor.fetchone()["admins"]


def add_member(
    cursor: Cursor, user: User | None, group_id: int, email: str, admin: bool = False
) -> dict:
    """Add a GeneWeaver user to the group by email; group admins only.

    :raises access.NotFound: no user has that email.
    :raises access.Conflict: they are in the group already.
    """
    uid = access.user_id(user)
    group = access.require_group_admin(cursor, uid, group_id, lock=True)
    cursor.execute(
        "SELECT usr_id FROM production.usr WHERE lower(usr_email) = %(email)s"
        " ORDER BY usr_id LIMIT 1",
        {"email": email.lower()},
    )
    row = cursor.fetchone()
    if row is None:
        raise access.NotFound(f"No GeneWeaver user has the email {email}.")
    member = row["usr_id"]
    if access.group_role(cursor, member, group_id) is not None:
        raise access.Conflict(f"{email} is already in the group.")
    cursor.execute(
        "INSERT INTO production.usr2grp (grp_id, usr_id, u2g_privileges, u2g_status, u2g_created)"
        " VALUES (%(grp)s, %(uid)s, %(privileges)s, %(status)s, now())",
        {
            "grp": group_id,
            "uid": member,
            "privileges": access.GROUP_ADMIN if admin else 0,
            "status": ACTIVE,
        },
    )
    _notify(
        cursor,
        [member],
        "Added to Group",
        f"You have been added to the group {group['grp_name']} by {_name(cursor, uid)}",
    )
    cursor.connection.commit()
    return get_group(cursor, user, group_id)


def update_member(
    cursor: Cursor, user: User | None, group_id: int, member_id: int, admin: bool
) -> dict:
    """Make a member an admin, or an admin a member; group admins only.

    :raises access.Conflict: demoting the group's last admin.
    """
    uid = access.user_id(user)
    group = access.require_group_admin(cursor, uid, group_id, lock=True)
    role = access.group_role(cursor, member_id, group_id)
    if role is None:
        raise access.NotFound(f"User {member_id} is not in the group.")
    if (role == "admin") == admin:
        return get_group(cursor, user, group_id)
    if not admin and _admin_count(cursor, group_id) <= 1:
        raise access.Conflict("A group needs an admin: make someone else an admin first.")
    cursor.execute(
        "UPDATE production.usr2grp SET u2g_privileges = %(privileges)s"
        " WHERE grp_id = %(grp)s AND usr_id = %(uid)s",
        {"privileges": access.GROUP_ADMIN if admin else 0, "grp": group_id, "uid": member_id},
    )
    by = _name(cursor, uid)
    if admin:
        _notify(
            cursor,
            [member_id],
            "Promoted to Group Admin",
            f"You have been promoted to admin of the group {group['grp_name']} by {by}",
        )
    else:
        _notify(
            cursor,
            [member_id],
            "Admin Privileges Revoked",
            f"Your admin privileges of the group {group['grp_name']} have been removed by {by}."
            " You now have standard group membership.",
        )
    cursor.connection.commit()
    return get_group(cursor, user, group_id)


def remove_member(cursor: Cursor, user: User | None, group_id: int, member_id: int) -> None:
    """Remove a member (group admins), or leave the group (any member, for themselves).

    :raises access.Conflict: removing the group's last admin -- delete the group instead,
        or make someone else an admin first.
    """
    uid = access.user_id(user)
    if member_id == uid:
        role = access.require_group_member(cursor, uid, group_id, lock=True)
        group = access.group(cursor, group_id)
        if role == "site_admin":
            raise access.NotFound(f"You are not in group {group_id}.")
    else:
        group = access.require_group_admin(cursor, uid, group_id, lock=True)
        role = access.group_role(cursor, member_id, group_id)
        if role is None:
            raise access.NotFound(f"User {member_id} is not in the group.")
    if role == "admin" and _admin_count(cursor, group_id) <= 1:
        raise access.Conflict(
            "This is the group's only admin: make someone else an admin, or delete the group."
        )
    cursor.execute(
        "DELETE FROM production.usr2grp WHERE grp_id = %(grp)s AND usr_id = %(uid)s",
        {"grp": group_id, "uid": member_id},
    )
    if member_id != uid:
        _notify(
            cursor,
            [member_id],
            "Removed from Group",
            f"You have been removed from the group {group['grp_name']} by {_name(cursor, uid)}",
        )
    cursor.connection.commit()


def join_group(cursor: Cursor, user: User | None, group_id: int) -> dict:
    """Join a public group as a member (legacy's "add public groups").

    :raises access.Forbidden: the group is private; its admins add members.
    :raises access.Conflict: the caller is in it already.
    """
    uid = access.user_id(user)
    group = access.group(cursor, group_id, lock=True)
    if group["grp_private"] is not False:
        raise access.Forbidden("This group is private: ask one of its admins to add you.")
    if access.group_role(cursor, uid, group_id) is not None:
        raise access.Conflict("You are already in this group.")
    cursor.execute(
        "INSERT INTO production.usr2grp (grp_id, usr_id, u2g_privileges, u2g_status, u2g_created)"
        " VALUES (%(grp)s, %(uid)s, 0, %(status)s, now())",
        {"grp": group_id, "uid": uid, "status": ACTIVE},
    )
    cursor.connection.commit()
    return get_group(cursor, user, group_id)
