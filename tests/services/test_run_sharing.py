"""Shared analysis results: the copies, links and recipients (G3-845).

The SQL itself was run against a database (dev, in a transaction rolled back); these check
what the service decides and writes, with a cursor that answers from rules.
"""

import pytest
from pydantic import ValidationError

from geneweaver.api.schemas.tools import RunShare, ShareLink
from geneweaver.api.services import access, run_sharing
from tests.services.fake_cursor import FakeCursor

OWNER, READER = 7, 8
RUN = {
    "run_id": 1,
    "workflow_id": "ats:GeneWeaverTools:abc",
    "tool": "upset",
    "name": "run 1",
    "geneset_ids": [5, 6],
    "request": {"geneset_ids": [5, 6], "parameters": {}},
    "result": {"intersections": []},
    "created": "2026-12-01T00:00:00+00:00",
}


@pytest.fixture(autouse=True)
def _sharing_tables_exist(monkeypatch):
    """The sharing migration is applied, unless a test says otherwise."""
    monkeypatch.setattr(run_sharing, "_ready", True)


def share_rules(
    link_hash: str | None = None,
    owner_groups: set[int] = frozenset({3}),
    current_groups: set[int] = frozenset(),
    emails: dict[str, int] | None = None,
) -> list:
    """Rules for saving RUN, owned by OWNER, whose copy has this link and these groups."""
    emails = emails or {}
    return [
        ("INSERT INTO v3.tool_run_share (", [{"link_token_hash": link_hash}]),
        (
            "SELECT grp_id FROM v3.tool_run_share_grp",
            [{"grp_id": grp} for grp in current_groups],
        ),
        (
            "SELECT grp_id FROM production.usr2grp WHERE usr_id",
            [{"grp_id": grp} for grp in owner_groups],
        ),
        (
            "SELECT grp_id FROM production.grp WHERE grp_id = ANY",
            lambda p: [{"grp_id": grp} for grp in p["ids"]],
        ),
        (
            "FROM production.usr WHERE lower(usr_email) = ANY",
            lambda p: [
                {"email": email, "usr_id": emails[email]}
                for email in p["emails"]
                if email in emails
            ],
        ),
    ]


def test_a_token_is_stored_only_as_its_hash() -> None:
    """256 random bits, URL-safe; the stored form is its SHA-256, which differs per token."""
    token = run_sharing.new_token()
    assert len(token) >= 43
    assert run_sharing.hash_token(token) != token
    assert len(run_sharing.hash_token(token)) == 64
    assert run_sharing.hash_token(token) != run_sharing.hash_token(run_sharing.new_token())


def test_sharing_with_a_group_and_a_user_writes_both_and_commits() -> None:
    """Exactly these groups and users replace any before; the owner is not their own reader."""
    cursor = FakeCursor(share_rules(emails={"a@b.org": READER, "me@b.org": OWNER}))

    token = run_sharing.save(cursor, OWNER, RUN, [3], ["a@b.org", "me@b.org"], False, False)

    assert token is None
    ((_, groups),) = cursor.statements("INSERT INTO v3.tool_run_share_grp")
    ((_, users),) = cursor.statements("INSERT INTO v3.tool_run_share_usr")
    assert groups["ids"] == [3]
    assert users["ids"] == [READER]
    assert cursor.committed


def test_a_stale_row_from_before_an_asynctask_reset_is_replaced() -> None:
    """A row under this run id but another workflow is another run's, and is dropped."""
    cursor = FakeCursor(share_rules())

    run_sharing.save(cursor, OWNER, RUN, [3], [], False, False)

    ((_, params),) = cursor.statements("DELETE FROM v3.tool_run_share WHERE run_id")
    assert params == {"run": 1, "workflow": RUN["workflow_id"]}


def test_a_group_the_owner_is_not_in_is_refused() -> None:
    """Share only with your own groups, as for projects."""
    cursor = FakeCursor(share_rules(owner_groups={3}))

    with pytest.raises(access.Forbidden):
        run_sharing.save(cursor, OWNER, RUN, [4], [], False, False)
    assert not cursor.committed


def test_a_group_shared_with_already_may_stay_after_the_owner_left_it() -> None:
    """The owner left group 4 but the run is shared with it: keeping it is not refused."""
    cursor = FakeCursor(share_rules(owner_groups=set(), current_groups={4}))

    run_sharing.save(cursor, OWNER, RUN, [4], [], False, False)

    assert cursor.committed


def test_an_unknown_email_is_refused_by_name() -> None:
    """No GeneWeaver user: 404, naming the email."""
    cursor = FakeCursor(share_rules(emails={}))

    with pytest.raises(access.NotFound, match=r"nobody@b\.org"):
        run_sharing.save(cursor, OWNER, RUN, [], ["nobody@b.org"], False, False)


def test_a_link_is_made_once_and_its_token_returned_once() -> None:
    """A new link's token is returned; its hash, not the token, is written."""
    cursor = FakeCursor(share_rules(link_hash=None))

    token = run_sharing.save(cursor, OWNER, RUN, [], [], True, False)

    ((_, params),) = cursor.statements("SET link_token_hash")
    assert token and params["hash"] == run_sharing.hash_token(token)
    assert token not in str(cursor.executed)


def test_an_existing_link_is_kept_and_not_shown_again() -> None:
    """Saving again with the link on changes nothing about it."""
    cursor = FakeCursor(share_rules(link_hash="a" * 64))

    token = run_sharing.save(cursor, OWNER, RUN, [], [], True, False)

    assert token is None
    assert not cursor.statements("SET link_token_hash")


def test_replacing_a_link_shuts_out_the_old_ones_readers() -> None:
    """A new hash, and the readers of the old link dropped."""
    cursor = FakeCursor(share_rules(link_hash="a" * 64))

    token = run_sharing.save(cursor, OWNER, RUN, [], [], True, True)

    ((_, params),) = cursor.statements("SET link_token_hash")
    assert params["hash"] == run_sharing.hash_token(token)
    assert cursor.statements("DELETE FROM v3.tool_run_link_reader")


def test_turning_a_link_off_clears_it() -> None:
    """No hash: nobody can redeem it, and its readers are dropped."""
    cursor = FakeCursor(share_rules(link_hash="a" * 64))

    run_sharing.save(cursor, OWNER, RUN, [3], [], False, False)

    ((_, params),) = cursor.statements("SET link_token_hash")
    assert params["hash"] is None
    assert cursor.statements("DELETE FROM v3.tool_run_link_reader")


def test_redeeming_a_link_admits_the_reader_against_its_hash() -> None:
    """The reader is recorded with the hash they redeemed, so a replaced link stops working."""
    token = run_sharing.new_token()
    cursor = FakeCursor([("WHERE link_token_hash = %(hash)s", [{"run_id": 1, "usr_id": OWNER}])])

    assert run_sharing.redeem_link(cursor, READER, token) == 1

    ((_, params),) = cursor.statements("INSERT INTO v3.tool_run_link_reader")
    assert params == {"run": 1, "uid": READER, "hash": run_sharing.hash_token(token)}
    assert cursor.committed


def test_the_owner_opening_their_own_link_is_not_recorded() -> None:
    """The owner reads their run from AsyncTask."""
    cursor = FakeCursor([("WHERE link_token_hash = %(hash)s", [{"run_id": 1, "usr_id": OWNER}])])

    assert run_sharing.redeem_link(cursor, OWNER, "t" * 43) == 1
    assert not cursor.statements("INSERT INTO v3.tool_run_link_reader")


def test_a_link_that_no_longer_works_is_not_found() -> None:
    """Turned off, replaced, or never made: the same answer."""
    with pytest.raises(access.NotFound):
        run_sharing.redeem_link(FakeCursor(), READER, "t" * 43)


def test_recipients_who_cannot_read_every_gene_set_are_named(monkeypatch) -> None:
    """Each recipient is checked; the owner is not one."""
    cursor = FakeCursor(
        [
            (
                "UNION SELECT ug.usr_id",
                [{"id": READER, "name": "Reader"}, {"id": 9, "name": "Other"}],
            )
        ]
    )
    readable = {READER: {5, 6}, 9: {5}}
    monkeypatch.setattr(
        access, "readable_genesets", lambda cursor, uid, ids: readable[uid] & set(ids)
    )

    found = run_sharing.unreadable_recipients(cursor, OWNER, 1, [5, 6])

    assert found == {
        "recipients": 2,
        "unreadable": [{"id": 9, "name": "Other", "geneset_ids": [6]}],
        "unchecked": 0,
    }


def test_a_share_request_cleans_its_emails_and_groups() -> None:
    """Emails lowercased and de-duplicated; a non-email or non-positive group refused."""
    body = RunShare(group_ids=[3, 3], user_emails=[" A@B.org ", "a@b.org"])
    assert (body.group_ids, body.user_emails) == ([3], ["a@b.org"])
    with pytest.raises(ValidationError):
        RunShare(user_emails=["not-an-email"])
    with pytest.raises(ValidationError):
        RunShare(group_ids=[0])
    with pytest.raises(ValidationError):
        RunShare(owner=1)


def test_a_link_token_is_only_ever_url_safe_characters() -> None:
    """What `new_token` makes, and nothing that could carry anything else."""
    ShareLink(token=run_sharing.new_token())
    for token in ["short", "x" * 129, "a b" * 10, "a/b" * 10]:
        with pytest.raises(ValidationError):
            ShareLink(token=token)


# --- Before the migration is applied --------------------------------------------------------


@pytest.fixture
def no_tables(monkeypatch):
    """A server whose sharing migration has not been applied, not yet checked."""
    monkeypatch.setattr(run_sharing, "_ready", False)
    monkeypatch.setattr(run_sharing, "_checked_at", None)
    return FakeCursor([("to_regclass('v3.tool_run_share')", [{"ready": False}])])


def _touched_the_tables(cursor: FakeCursor) -> bool:
    return any("FROM v3." in text or "INTO v3." in text for text, _ in cursor.executed)


def test_without_the_tables_the_owners_runs_are_listed_and_deleted_unshared(no_tables) -> None:
    """Listing, reading and deleting runs keep working before the migration is applied."""
    assert run_sharing.shared_run_ids(no_tables, OWNER, [1, 2]) == set()
    run_sharing.forget(no_tables, OWNER, [1])
    assert run_sharing.admitted_copy(no_tables, 8, 1) is None
    assert run_sharing.list_shared_with(no_tables, 8, 25, 0) == {"runs": [], "total": 0}

    assert not _touched_the_tables(no_tables)
    # Asked once; the answer is kept for a minute.
    assert sum("to_regclass" in text for text, _ in no_tables.executed) == 1


def test_without_the_tables_sharing_is_refused_as_unavailable(no_tables) -> None:
    """503, so the page says sharing is not available rather than failing."""
    with pytest.raises(run_sharing.SharingUnavailable) as raised:
        run_sharing.save(no_tables, OWNER, RUN, [], [], True, False)
    assert raised.value.status_code == 503
    with pytest.raises(run_sharing.SharingUnavailable):
        run_sharing.sharing(no_tables, OWNER, 1)
    with pytest.raises(run_sharing.SharingUnavailable):
        run_sharing.redeem_link(no_tables, 8, "t" * 43)
    assert not _touched_the_tables(no_tables)


def test_the_tables_are_looked_for_again_a_minute_later_and_then_kept(
    no_tables, monkeypatch
) -> None:
    """Applying the migration needs no restart; once found, they are never looked for again."""
    clock = [1000.0]
    monkeypatch.setattr(run_sharing.time, "monotonic", lambda: clock[0])
    assert run_sharing.ready(no_tables) is False

    no_tables.rules = [("to_regclass('v3.tool_run_share')", [{"ready": True}])]
    clock[0] += run_sharing.READY_RECHECK_SECONDS - 1
    assert run_sharing.ready(no_tables) is False
    clock[0] += 1
    assert run_sharing.ready(no_tables) is True
    clock[0] += 3600
    assert run_sharing.ready(no_tables) is True

    assert sum("to_regclass" in text for text, _ in no_tables.executed) == 2
