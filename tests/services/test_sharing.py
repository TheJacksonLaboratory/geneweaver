"""Projects, groups and gene-set sharing: who may do what, and what is written (G3-796)."""

import contextlib
from datetime import date

import pytest

from geneweaver.api.schemas.auth import User
from geneweaver.api.services import access, geneset_sharing, groups, projects
from tests.services.fake_cursor import FakeCursor

OWNER, OTHER, ADMIN = 10, 20, 30
PROJECT = 5


def user(uid: int) -> User:
    """A signed-in caller with this GeneWeaver id."""
    return User(gw_id=uid)


def project_row(**fields) -> dict:
    """A project as `_one` selects it, with these fields changed."""
    row = {
        "id": PROJECT,
        "name": "Dopamine",
        "notes": "",
        "created": date(2026, 12, 1),
        "starred": False,
        "owner_id": OWNER,
        "owner_name": "Owner",
        "pj_groups": "-1",
        "geneset_count": 0,
    }
    row.update(fields)
    return row


def project_rules(
    pj_groups: str = "-1",
    readable_project: bool = False,
    readable_genesets: set[int] = frozenset(),
    member_of: dict[int, set[int]] | None = None,
    group_names: dict[int, str] | None = None,
    existing_links: set[int] = frozenset(),
) -> list:
    """Rules for a project PROJECT owned by OWNER; ADMIN is a GeneWeaver admin."""
    member_of = member_of or {}
    group_names = group_names or {}
    return [
        (
            "SELECT pj_id, usr_id, pj_groups FROM production.project",
            [{"pj_id": PROJECT, "usr_id": OWNER, "pj_groups": pj_groups}],
        ),
        ("project_is_readable(%(uid)s, %(pj)s)", [{"readable": readable_project}]),
        ("usr_admin IN (2, 3)", lambda p: [{"admin": p["uid"] == ADMIN}]),
        (
            "geneset.gs_id = ANY(%(gs_ids)s)",
            lambda p: [(gs,) for gs in p["gs_ids"] if gs in readable_genesets],
        ),
        (
            "SELECT grp_id FROM production.usr2grp WHERE usr_id",
            lambda p: [{"grp_id": grp} for grp in member_of.get(p["uid"], set())],
        ),
        (
            "SELECT grp_id, grp_name FROM production.grp WHERE grp_id = ANY",
            lambda p: [
                {"grp_id": g, "grp_name": group_names[g]} for g in p["ids"] if g in group_names
            ],
        ),
        ("INSERT INTO production.project (", [{"pj_id": PROJECT}]),
        (
            "INSERT INTO production.project2geneset",
            lambda p: [{"gs_id": gs} for gs in p["ids"] if gs not in existing_links],
        ),
        ("AS geneset_count", [project_row(pj_groups=pj_groups)]),
    ]


# --- access -----------------------------------------------------------------------------


def test_anonymous_callers_must_sign_in():
    """Anonymous callers must sign in."""
    with pytest.raises(access.SignInRequired):
        projects.list_projects(FakeCursor(), None)


@pytest.mark.parametrize(
    ("value", "ids", "public"),
    [
        ("-1", [], False),
        ("0", [], True),
        ("12,40", [12, 40], False),
        (" 12, 40 ,12", [12, 40], False),
        ("0,7", [7], True),
        (None, [], False),
        ("", [], False),
    ],
)
def test_legacy_group_columns_are_read_as_legacy_writes_them(value, ids, public):
    """Legacy group columns are read as legacy writes them."""
    assert access.parse_groups(value) == ids
    assert access.is_public(value) is public


def test_no_groups_is_written_as_legacy_private():
    """No groups is written as legacy private."""
    assert access.format_groups([]) == "-1"
    assert access.format_groups([12, 40, 12]) == "12,40"


def test_a_project_is_read_by_its_owner_without_asking_the_database_rule():
    """A project is read by its owner without asking the database rule."""
    cursor = FakeCursor(project_rules())
    access.require_project_reader(cursor, OWNER, PROJECT)
    assert not cursor.statements("project_is_readable")


def test_a_project_not_shared_with_the_caller_is_refused():
    """A project not shared with the caller is refused."""
    with pytest.raises(access.Forbidden):
        access.require_project_reader(FakeCursor(project_rules()), OTHER, PROJECT)


def test_a_missing_project_is_not_found():
    """A missing project is not found."""
    with pytest.raises(access.NotFound):
        access.require_project_reader(FakeCursor(), OWNER, 999)


def test_a_project_shared_with_the_caller_is_read_through_the_legacy_function():
    """A project shared with the caller is read through the legacy function."""
    cursor = FakeCursor(project_rules(pj_groups="7", readable_project=True))
    access.require_project_reader(cursor, OTHER, PROJECT)
    assert cursor.statements("production.project_is_readable")


def test_only_the_owner_or_an_admin_changes_a_project():
    """Only the owner or an admin changes a project."""
    access.require_project_editor(FakeCursor(project_rules()), OWNER, PROJECT)
    access.require_project_editor(FakeCursor(project_rules()), ADMIN, PROJECT)
    with pytest.raises(access.Forbidden):
        access.require_project_editor(FakeCursor(project_rules()), OTHER, PROJECT)


def test_only_the_owner_shares_a_project_not_even_an_admin():
    """Only the owner shares a project not even an admin."""
    with pytest.raises(access.Forbidden):
        access.require_project_owner(FakeCursor(project_rules()), ADMIN, PROJECT)


def test_unreadable_gene_sets_are_named_in_the_refusal():
    """Unreadable gene sets are named in the refusal."""
    cursor = FakeCursor(project_rules(readable_genesets={1}))
    with pytest.raises(access.Forbidden, match="GS2, GS3"):
        access.require_readable_genesets(cursor, OTHER, [1, 2, 3])


# --- projects ---------------------------------------------------------------------------


def test_a_new_project_is_private_and_unstarred_as_legacy_writes_it():
    """A new project is private and unstarred as legacy writes it."""
    cursor = FakeCursor(project_rules())
    project = projects.create_project(cursor, user(OWNER), "Dopamine")
    [(_, params)] = cursor.statements("INSERT INTO production.project (")
    assert params["groups"] == "-1"
    assert params["star"] == "f"
    assert params["uid"] == OWNER
    assert cursor.committed
    assert project["is_owner"] is True
    assert project["groups"] == []


def test_a_new_project_can_hold_the_basket_from_the_start():
    """A new project can hold the basket from the start."""
    cursor = FakeCursor(project_rules(readable_genesets={1, 2}))
    projects.create_project(cursor, user(OWNER), "Basket", geneset_ids=[1, 2])
    [(_, params)] = cursor.statements("INSERT INTO production.project2geneset")
    assert params == {"pj": PROJECT, "ids": [1, 2]}


def test_no_project_is_made_with_a_gene_set_the_caller_cannot_read():
    """No project is made with a gene set the caller cannot read."""
    cursor = FakeCursor(project_rules(readable_genesets={1}))
    with pytest.raises(access.Forbidden, match="GS2"):
        projects.create_project(cursor, user(OWNER), "Basket", geneset_ids=[1, 2])
    assert not cursor.statements("INSERT")
    assert not cursor.committed


def test_adding_gene_sets_reports_those_already_in_the_project():
    """Adding gene sets reports those already in the project."""
    cursor = FakeCursor(project_rules(readable_genesets={1, 2, 3}, existing_links={2}))
    result = projects.add_genesets(cursor, user(OWNER), PROJECT, [1, 2, 3])
    assert result == {"project_id": PROJECT, "added": [1, 3], "already_in_project": [2]}
    assert cursor.committed


def test_a_gene_set_the_caller_cannot_read_is_not_added_to_their_project():
    """Sharing the project would otherwise hand it to the project's groups."""
    cursor = FakeCursor(project_rules(readable_genesets={1}))
    with pytest.raises(access.Forbidden):
        projects.add_genesets(cursor, user(OWNER), PROJECT, [1, 99])
    assert not cursor.statements("INSERT")


def test_someone_else_cannot_add_to_a_project():
    """Someone else cannot add to a project."""
    cursor = FakeCursor(project_rules(readable_genesets={1}))
    with pytest.raises(access.Forbidden):
        projects.add_genesets(cursor, user(OTHER), PROJECT, [1])


def test_a_project_lists_only_the_gene_sets_the_caller_can_read():
    """A project lists only the gene sets the caller can read."""
    rules = project_rules(pj_groups="7", readable_project=True)
    rules[:0] = [
        ("FROM production.project2geneset p2g JOIN production.geneset g", [{"id": 1}]),
        ("count(*) AS total", [{"total": 3}]),
    ]
    cursor = FakeCursor(rules)
    result = projects.list_project_genesets(cursor, user(OTHER), PROJECT)
    assert result == {"project_id": PROJECT, "genesets": [{"id": 1}], "withheld": 2}
    [(text, params)] = cursor.statements("JOIN production.geneset g")
    assert "production.usr2grp" in text  # the gene-set readable rule, not just the link
    assert params["uid"] == OTHER


def test_sharing_a_project_writes_legacy_group_list():
    """Sharing a project writes legacy group list."""
    cursor = FakeCursor(
        project_rules(member_of={OWNER: {7, 8}}, group_names={7: "Lab", 8: "Core"})
    )
    projects.share_project(cursor, user(OWNER), PROJECT, [7, 8])
    [(_, params)] = cursor.statements("UPDATE production.project SET pj_groups")
    assert params == {"groups": "7,8", "pj": PROJECT}


def test_unsharing_a_project_makes_it_legacy_private():
    """Unsharing a project makes it legacy private."""
    cursor = FakeCursor(project_rules(pj_groups="7", member_of={OWNER: {7}}))
    projects.share_project(cursor, user(OWNER), PROJECT, [])
    [(_, params)] = cursor.statements("UPDATE production.project SET pj_groups")
    assert params["groups"] == "-1"


def test_a_project_is_shared_only_with_the_owners_groups():
    """A project is shared only with the owners groups."""
    cursor = FakeCursor(project_rules(member_of={OWNER: {7}}, group_names={7: "Lab", 9: "X"}))
    with pytest.raises(access.Forbidden, match="9"):
        projects.share_project(cursor, user(OWNER), PROJECT, [7, 9])
    assert not cursor.statements("UPDATE production.")


def test_an_owner_who_left_a_group_may_keep_sharing_with_it():
    """An owner who left a group may keep sharing with it."""
    cursor = FakeCursor(
        project_rules(pj_groups="9", member_of={OWNER: {7}}, group_names={7: "Lab", 9: "Old"})
    )
    projects.share_project(cursor, user(OWNER), PROJECT, [9, 7])
    [(_, params)] = cursor.statements("UPDATE production.project SET pj_groups")
    assert params["groups"] == "9,7"


def test_others_see_only_their_own_groups_a_project_is_shared_through():
    """Others see only their own groups a project is shared through."""
    cursor = FakeCursor(
        project_rules(
            pj_groups="7,8",
            readable_project=True,
            member_of={OTHER: {8}},
            group_names={7: "Owner's lab", 8: "Shared"},
        )
    )
    project = projects.get_project(cursor, user(OTHER), PROJECT)
    assert project["groups"] == [{"id": 8, "name": "Shared"}]
    assert project["is_owner"] is False


def test_updating_a_project_leaves_unsent_fields_alone():
    """Updating a project leaves unsent fields alone."""
    cursor = FakeCursor(project_rules())
    projects.update_project(cursor, user(OWNER), PROJECT, starred=True)
    [(text, params)] = cursor.statements("UPDATE production.project SET")
    assert "coalesce(%(name)s, pj_name)" in text
    assert params == {"name": None, "notes": None, "star": "t", "pj": PROJECT}


def test_deleting_a_project_removes_its_links_first():
    """Deleting a project removes its links first."""
    cursor = FakeCursor(project_rules())
    projects.delete_project(cursor, user(OWNER), PROJECT)
    deletes = [text for text, _ in cursor.executed if text.startswith("DELETE")]
    assert deletes == [
        "DELETE FROM production.project2geneset WHERE pj_id = %(pj)s",
        "DELETE FROM production.project WHERE pj_id = %(pj)s",
    ]


def test_listing_shared_projects_skips_unshared_ones_before_the_per_row_check():
    """Listing shared projects skips unshared ones before the per row check."""
    cursor = FakeCursor()
    projects.list_projects(cursor, user(OTHER), shared=True)
    [(text, _)] = cursor.statements("FROM production.project p")
    assert "p.pj_groups IS DISTINCT FROM '-1'" in text
    assert "production.project_is_readable(%(uid)s, p.pj_id)" in text


# --- groups -----------------------------------------------------------------------------

GROUP = 7


def group_rules(
    roles: dict[int, int | None] | None = None,
    private: bool | None = True,
    admins: int = 1,
    emails: dict[str, int] | None = None,
    projects_shared: list[dict] | None = None,
) -> list:
    """Rules for group GROUP; `roles` maps user -> u2g_privileges (1 admin, 0 member)."""
    roles = roles if roles is not None else {OWNER: 1}
    emails = emails or {}
    group = {
        "grp_id": GROUP,
        "grp_name": "Lab",
        "grp_private": private,
        "grp_created": date(2026, 1, 1),
        "member_count": len(roles),
    }
    return [
        (
            "SELECT u2g_privileges FROM production.usr2grp",
            lambda p: [{"u2g_privileges": roles[p["uid"]]}] if p["uid"] in roles else [],
        ),
        ("count(*) AS admins", [{"admins": admins}]),
        ("usr_admin IN (2, 3)", lambda p: [{"admin": p["uid"] == ADMIN}]),
        (
            "WHERE lower(usr_email) = %(email)s",
            lambda p: [{"usr_id": emails[p["email"]]}] if p["email"] in emails else [],
        ),
        ("AS name, usr_email FROM production.usr", [{"name": "Owner", "usr_email": "o@x"}]),
        ("FROM production.grp g WHERE g.grp_id", [group]),
        ("SELECT grp_id, grp_name, grp_private, grp_created FROM production.grp", [group]),
        ("INSERT INTO production.grp", [{"grp_id": GROUP}]),
        ("SELECT pj_id, pj_groups FROM production.project", projects_shared or []),
    ]


def test_a_new_group_has_its_creator_as_admin():
    """A new group has its creator as admin."""
    cursor = FakeCursor(group_rules())
    groups.create_group(cursor, user(OWNER), "Lab")
    [(_, params)] = cursor.statements("INSERT INTO production.usr2grp")
    assert params == {"grp": GROUP, "uid": OWNER, "admin": 1, "status": 2}
    assert cursor.committed


def test_only_a_group_admin_adds_members():
    """Only a group admin adds members."""
    cursor = FakeCursor(group_rules(roles={OWNER: 1, OTHER: 0}, emails={"new@x.org": 40}))
    with pytest.raises(access.Forbidden):
        groups.add_member(cursor, user(OTHER), GROUP, "new@x.org")


def test_adding_a_member_notifies_them_as_legacy_does():
    """Adding a member notifies them as legacy does."""
    cursor = FakeCursor(group_rules(emails={"new@x.org": 40}))
    groups.add_member(cursor, user(OWNER), GROUP, "New@X.org")
    [(_, member)] = cursor.statements("INSERT INTO production.usr2grp")
    assert member == {"grp": GROUP, "uid": 40, "privileges": 0, "status": 2}
    [(_, note)] = cursor.statements("INSERT INTO production.notifications")
    assert note["uid"] == 40
    assert note["subject"] == "Added to Group"
    assert note["message"] == "You have been added to the group Lab by Owner"


def test_an_unknown_email_is_not_found():
    """An unknown email is not found."""
    with pytest.raises(access.NotFound):
        groups.add_member(FakeCursor(group_rules()), user(OWNER), GROUP, "nobody@x.org")


def test_a_member_is_not_added_twice():
    """A member is not added twice."""
    cursor = FakeCursor(group_rules(roles={OWNER: 1, 40: None}, emails={"m@x.org": 40}))
    with pytest.raises(access.Conflict):
        groups.add_member(cursor, user(OWNER), GROUP, "m@x.org")


def test_the_last_admin_cannot_be_demoted():
    """The last admin cannot be demoted."""
    cursor = FakeCursor(group_rules(admins=1))
    with pytest.raises(access.Conflict):
        groups.update_member(cursor, user(OWNER), GROUP, OWNER, admin=False)
    assert not cursor.statements("UPDATE production.")


def test_an_admin_can_be_demoted_while_another_remains():
    """An admin can be demoted while another remains."""
    cursor = FakeCursor(group_rules(roles={OWNER: 1, OTHER: 1}, admins=2))
    groups.update_member(cursor, user(OWNER), GROUP, OTHER, admin=False)
    [(_, params)] = cursor.statements("UPDATE production.usr2grp")
    assert params == {"privileges": 0, "grp": GROUP, "uid": OTHER}
    [(_, note)] = cursor.statements("INSERT INTO production.notifications")
    assert note["subject"] == "Admin Privileges Revoked"


def test_a_member_may_leave():
    """A member may leave."""
    cursor = FakeCursor(group_rules(roles={OWNER: 1, OTHER: 0}))
    groups.remove_member(cursor, user(OTHER), GROUP, OTHER)
    [(_, params)] = cursor.statements("DELETE FROM production.usr2grp")
    assert params == {"grp": GROUP, "uid": OTHER}
    assert not cursor.statements("notifications")  # no note to oneself


def test_the_last_admin_cannot_leave():
    """The last admin cannot leave."""
    with pytest.raises(access.Conflict):
        groups.remove_member(FakeCursor(group_rules()), user(OWNER), GROUP, OWNER)


def test_a_member_cannot_remove_another():
    """A member cannot remove another."""
    cursor = FakeCursor(group_rules(roles={OWNER: 1, OTHER: 0, 40: 0}))
    with pytest.raises(access.Forbidden):
        groups.remove_member(cursor, user(OTHER), GROUP, 40)


def test_deleting_a_group_unshares_every_project_shared_with_it():
    """Deleting a group unshares every project shared with it."""
    cursor = FakeCursor(
        group_rules(
            projects_shared=[
                {"pj_id": 1, "pj_groups": "7,40"},
                {"pj_id": 2, "pj_groups": "7"},
                {"pj_id": 3, "pj_groups": "0,7"},
            ]
        )
    )
    groups.delete_group(cursor, user(OWNER), GROUP)
    updates = [p for _, p in cursor.statements("UPDATE production.project SET pj_groups")]
    assert updates == [
        {"groups": "40", "pj": 1},
        {"groups": "-1", "pj": 2},
        {"groups": "0", "pj": 3},
    ]
    deletes = [text for text, _ in cursor.executed if text.startswith("DELETE")]
    assert deletes == [
        "DELETE FROM production.usr2grp WHERE grp_id = %(grp)s",
        "DELETE FROM production.grp WHERE grp_id = %(grp)s",
    ]


@pytest.mark.parametrize("private", [True, None])
def test_a_private_group_cannot_be_joined(private):
    """A private group cannot be joined."""
    cursor = FakeCursor(group_rules(private=private))
    with pytest.raises(access.Forbidden):
        groups.join_group(cursor, user(OTHER), GROUP)


def test_a_public_group_is_joined_as_a_member():
    """A public group is joined as a member."""
    cursor = FakeCursor(group_rules(private=False))
    # After joining, reading the group finds the caller in it.
    cursor.rules.insert(
        0,
        (
            "SELECT u2g_privileges FROM production.usr2grp",
            lambda p: (
                [{"u2g_privileges": 0}]
                if cursor.statements("INSERT INTO production.usr2grp")
                else []
            ),
        ),
    )
    groups.join_group(cursor, user(OTHER), GROUP)
    [(_, params)] = cursor.statements("INSERT INTO production.usr2grp")
    assert params == {"grp": GROUP, "uid": OTHER, "status": 2}


def test_a_group_and_its_members_are_shown_only_to_members():
    """A group and its members are shown only to members."""
    with pytest.raises(access.Forbidden):
        groups.get_group(FakeCursor(group_rules()), user(OTHER), GROUP)


# --- gene-set sharing -------------------------------------------------------------------

GENESET = 500


def geneset_rules(gs_groups: str = "-1", owner: int = OWNER, member_of=None) -> list:
    """Rules for gene set GENESET owned by `owner`; ADMIN is a GeneWeaver admin."""
    member_of = member_of or {OWNER: {7, 8}}
    names = {7: "Lab", 8: "Core", 9: "Other"}
    row = {"gs_id": GENESET, "usr_id": owner, "cur_id": 5, "gs_groups": gs_groups}
    return [
        ("FROM production.geneset WHERE gs_id", [row]),
        ("usr_admin IN (2, 3)", lambda p: [{"admin": p["uid"] == ADMIN}]),
        (
            "SELECT grp_id FROM production.usr2grp WHERE usr_id",
            lambda p: [{"grp_id": g} for g in member_of.get(p["uid"], set())],
        ),
        (
            "SELECT grp_id, grp_name FROM production.grp",
            lambda p: [{"grp_id": g, "grp_name": names[g]} for g in p["ids"] if g in names],
        ),
        ("geneset.gs_id = ANY(%(gs_ids)s)", lambda p: [(gs,) for gs in p["gs_ids"]]),
    ]


def test_sharing_a_private_gene_set_replaces_legacy_private_mark():
    """Sharing a private gene set replaces legacy private mark."""
    cursor = FakeCursor(geneset_rules())
    geneset_sharing.share(cursor, user(OWNER), GENESET, [7, 8])
    [(_, params)] = cursor.statements("UPDATE production.geneset SET gs_groups")
    assert params == {"groups": "7,8", "gs": GENESET}


def test_sharing_adds_to_the_groups_already_shared_with():
    """Sharing adds to the groups already shared with."""
    cursor = FakeCursor(geneset_rules(gs_groups="9"))
    geneset_sharing.share(cursor, user(OWNER), GENESET, [7])
    [(_, params)] = cursor.statements("UPDATE production.geneset SET gs_groups")
    assert params["groups"] == "9,7"


def test_a_public_gene_set_is_not_shared():
    """A public gene set is not shared."""
    with pytest.raises(access.Conflict):
        geneset_sharing.share(FakeCursor(geneset_rules(gs_groups="0")), user(OWNER), GENESET, [7])


def test_only_the_owner_or_an_admin_shares_a_gene_set():
    """Only the owner or an admin shares a gene set."""
    with pytest.raises(access.Forbidden):
        geneset_sharing.share(FakeCursor(geneset_rules()), user(OTHER), GENESET, [7])


def test_a_gene_set_is_shared_only_with_the_callers_groups():
    """A gene set is shared only with the callers groups."""
    with pytest.raises(access.Forbidden):
        geneset_sharing.share(FakeCursor(geneset_rules()), user(OWNER), GENESET, [9])


def test_unsharing_the_last_group_makes_the_gene_set_private():
    """Unsharing the last group makes the gene set private."""
    cursor = FakeCursor(geneset_rules(gs_groups="7"))
    geneset_sharing.unshare(cursor, user(OWNER), GENESET, 7)
    [(_, params)] = cursor.statements("UPDATE production.geneset SET gs_groups")
    assert params["groups"] == "-1"


def test_a_reader_sees_only_their_groups_a_gene_set_is_shared_through():
    """A reader sees only their groups a gene set is shared through."""
    cursor = FakeCursor(geneset_rules(gs_groups="7,8", member_of={OTHER: {8}}))
    sharing = geneset_sharing.get_sharing(cursor, user(OTHER), GENESET)
    assert sharing == {
        "geneset_id": GENESET,
        "public": False,
        "groups": [{"id": 8, "name": "Core"}],
        "can_share": False,
    }


def test_the_owner_and_an_admin_are_told_they_may_change_the_sharing():
    """The owner and an admin are told they may change the sharing; a reader is not."""
    for caller, expected in ((OWNER, True), (ADMIN, True), (OTHER, False)):
        cursor = FakeCursor(geneset_rules(gs_groups="7", member_of={OTHER: {7}}))
        assert geneset_sharing.get_sharing(cursor, user(caller), GENESET)["can_share"] is expected


def test_removing_gene_sets_from_a_project_reports_those_removed():
    """Removing gene sets from a project reports those removed."""
    rules = project_rules()
    rules.insert(0, ("DELETE FROM production.project2geneset", [{"gs_id": 1}]))
    cursor = FakeCursor(rules)
    result = projects.remove_genesets(cursor, user(OWNER), PROJECT, [1, 2])
    assert result == {"project_id": PROJECT, "removed": [1]}
    [(_, params)] = cursor.statements("DELETE FROM production.project2geneset")
    assert params == {"pj": PROJECT, "ids": [1, 2]}


def test_a_users_groups_carry_their_role_in_each():
    """A users groups carry their role in each."""
    rows = [
        {
            "grp_id": 7,
            "grp_name": "Lab",
            "grp_private": True,
            "grp_created": None,
            "member_count": 3,
            "u2g_privileges": 1,
        },
        {
            "grp_id": 8,
            "grp_name": "Core",
            "grp_private": None,
            "grp_created": None,
            "member_count": 9,
            "u2g_privileges": None,
        },
    ]
    cursor = FakeCursor([("JOIN production.usr2grp u2g ON u2g.grp_id = g.grp_id", rows)])
    listed = groups.list_groups(cursor, user(OWNER))
    assert [(g["id"], g["role"], g["private"]) for g in listed] == [
        (7, "admin", True),
        (8, "member", True),  # legacy's NULL privacy is private: only `false` is public
    ]


def test_public_groups_are_those_marked_not_private_that_the_user_is_not_in():
    """Public groups are those marked not private that the user is not in."""
    cursor = FakeCursor()
    groups.list_public_groups(cursor, user(OWNER))
    [(text, params)] = cursor.executed
    assert "g.grp_private IS FALSE AND NOT EXISTS" in text
    assert params == {"uid": OWNER}


def test_an_admin_reads_any_group_without_a_role_in_it():
    """An admin reads any group without a role in it."""
    cursor = FakeCursor(group_rules(roles={OWNER: 1}))
    group = groups.get_group(cursor, user(ADMIN), GROUP)
    assert group["role"] is None
    assert cursor.statements("JOIN production.usr u ON u.usr_id = u2g.usr_id")


def test_a_group_marks_the_callers_own_member_row():
    """A group marks the caller's own member row, so the page offers Leave there."""
    rules = group_rules(roles={OWNER: 1, OTHER: 0})
    members = [
        {"id": OWNER, "email": "o@x", "name": "Owner", "admin": True},
        {"id": OTHER, "email": "t@x", "name": "Other", "admin": False},
    ]
    rules.insert(0, ("JOIN production.usr u ON u.usr_id = u2g.usr_id", members))
    group = groups.get_group(FakeCursor(rules), user(OTHER), GROUP)
    assert [(m["id"], m["is_you"]) for m in group["members"]] == [(OWNER, False), (OTHER, True)]


# --- concurrent changes (review on PR #48) ----------------------------------------------


def _first_index(cursor: FakeCursor, needle: str) -> int:
    """Where the first query containing `needle` ran."""
    return next(i for i, (text, _) in enumerate(cursor.executed) if needle in text)


def test_sharing_a_gene_set_locks_it_before_reading_its_groups():
    """Two shares at once each keep the other's groups: the second waits for the first."""
    cursor = FakeCursor(geneset_rules(gs_groups="9"))
    geneset_sharing.share(cursor, user(OWNER), GENESET, [7])
    [(text, _)] = cursor.statements("FROM production.geneset WHERE gs_id")[:1]
    assert text.endswith("FOR UPDATE")
    assert _first_index(cursor, "FOR UPDATE") < _first_index(cursor, "UPDATE production.geneset")


def test_unsharing_a_gene_set_locks_it_too():
    """An unshare rewrites the same column, from a locked read."""
    cursor = FakeCursor(geneset_rules(gs_groups="7,8"))
    geneset_sharing.unshare(cursor, user(OWNER), GENESET, 7)
    assert cursor.statements("FROM production.geneset WHERE gs_id")[0][0].endswith("FOR UPDATE")


@pytest.mark.parametrize(
    "change",
    [
        lambda c: groups.remove_member(c, user(OWNER), GROUP, OTHER),
        lambda c: groups.remove_member(c, user(OTHER), GROUP, OTHER),
        lambda c: groups.update_member(c, user(OWNER), GROUP, OTHER, admin=False),
    ],
    ids=["admin removes an admin", "an admin leaves", "admin demotes an admin"],
)
def test_membership_changes_lock_the_group_before_the_last_admin_check(change):
    """Two admins leaving at once cannot both pass the check: the group row serialises them."""
    cursor = FakeCursor(group_rules(roles={OWNER: 1, OTHER: 1}, admins=2))
    change(cursor)
    lock = _first_index(cursor, "FROM production.grp WHERE grp_id = %(grp)s FOR UPDATE")
    assert lock < _first_index(cursor, "SELECT u2g_privileges FROM production.usr2grp")
    assert lock < _first_index(cursor, "count(*) AS admins")


@pytest.mark.parametrize(
    "change",
    [
        lambda c: groups.add_member(c, user(OWNER), GROUP, "new@x.org"),
        lambda c: groups.update_group(c, user(OWNER), GROUP, name="Renamed"),
        lambda c: groups.delete_group(c, user(OWNER), GROUP),
        lambda c: groups.join_group(c, user(OTHER), GROUP),
    ],
    ids=["add member", "rename", "delete", "join"],
)
def test_every_group_change_starts_by_locking_the_group(change):
    """Changes to a group are decided one after another."""
    # OTHER is in the group already, so joining is refused -- after the lock is taken.
    cursor = FakeCursor(
        group_rules(roles={OWNER: 1, OTHER: 0}, private=False, emails={"new@x.org": 40})
    )
    with contextlib.suppress(access.Conflict):
        change(cursor)
    assert "FROM production.grp WHERE grp_id = %(grp)s FOR UPDATE" in cursor.executed[0][0]


def test_reading_a_group_takes_no_lock():
    """Only changes lock."""
    cursor = FakeCursor(group_rules())
    groups.get_group(cursor, user(OWNER), GROUP)
    assert not cursor.statements("FOR UPDATE")


def test_deleting_a_group_locks_the_projects_it_unshares():
    """A project shared at the same moment is not overwritten from a stale read."""
    cursor = FakeCursor(group_rules(projects_shared=[{"pj_id": 1, "pj_groups": "7"}]))
    groups.delete_group(cursor, user(OWNER), GROUP)
    [(text, _)] = cursor.statements("SELECT pj_id, pj_groups FROM production.project")
    assert text.endswith("FOR UPDATE")


def test_sharing_a_project_locks_it():
    """Replacing a project's groups reads them locked, as deleting a group rewrites them."""
    cursor = FakeCursor(project_rules(member_of={OWNER: {7}}, group_names={7: "Lab"}))
    projects.share_project(cursor, user(OWNER), PROJECT, [7])
    assert cursor.executed[0][0].endswith("FOR UPDATE")
