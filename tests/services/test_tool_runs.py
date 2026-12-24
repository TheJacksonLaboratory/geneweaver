"""A user's tool runs on AsyncTask: list, read, delete, rerun, expire (G3-801).

The fake below answers as AsyncTask's API does at 5f2acea -- runs of every plugin under
``GET /runs``, descriptions under ``GET /inputs``, a run's input under its id -- and records
every call, so the order AsyncTask requires for a delete can be checked.
"""

from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from unittest.mock import Mock, patch

import pytest
from geneweaver.tools.abba.identity import sign

from geneweaver.api.core.exceptions import UnauthorizedException
from geneweaver.api.services import abba as abba_service
from geneweaver.api.services import run_sharing
from geneweaver.api.services import tool_runs as service
from geneweaver.api.services.asynctask import AsyncTaskError, RunState
from geneweaver.api.services.run_record import RunRecord
from geneweaver.api.services.tools import SignInRequired, ToolRequestError, ToolRunPending
from tests.services.fake_cursor import FakeCursor


@pytest.fixture(autouse=True)
def _sharing_tables_exist(monkeypatch):
    """The sharing migration is applied, unless a test says otherwise."""
    monkeypatch.setattr(run_sharing, "_ready", True)


NOW = datetime(2026, 11, 19, 12, 0, tzinfo=timezone.utc)
OURS = "ats:GeneWeaverTools:"
STATUS = {"running": 1, "completed": 2, "failed": 3}


def _at(**ago) -> str:
    return (NOW - timedelta(**ago)).isoformat()


def _record(tool="upset", geneset_ids=(1, 2), **request) -> str:
    request = request or {"geneset_ids": list(geneset_ids), "parameters": {}}
    return RunRecord(tool=tool, geneset_ids=list(geneset_ids), request=request).to_description()


def _abba_values(seed_geneset_ids=(), genes=("Drd2",)) -> dict:
    """An ABBA envelope as the API submits it: input, signed identity, signed seed gene sets."""
    tool_input = {"genes": list(genes)}
    identity = sign(7, abba_service._secret(), tool_input)
    return {
        "tool": "abba",
        "input": tool_input,
        "identity": identity,
        abba_service.SEED_GENESETS_KEY: abba_service.seed_provenance(
            identity, list(seed_geneset_ids), abba_service._secret()
        ),
    }


def _record_tool(description: str | None) -> str:
    record = RunRecord.from_description(description)
    return record.tool if record else "upset"


class _FakeAsyncTask:
    """AsyncTask's run API for one user, in memory."""

    def __init__(self) -> None:
        self.runs: dict[int, dict] = {}
        self.inputs: dict[int, dict] = {}
        self.results: dict[int, dict] = {}  # run id -> {"id", "values"}
        self.calls: list[tuple] = []
        self.cancel_error: AsyncTaskError | None = None
        self.delete_error: AsyncTaskError | None = None
        #: Runs of another user's: AsyncTask refuses them (403), as its owner check does.
        self.foreign: set[int] = set()

    def add(
        self,
        run_id: int,
        status: str = "completed",
        started: str | None = None,
        description: str | None = None,
        values: dict | None = None,
        workflow: str = OURS,
        result: dict | None = None,
    ) -> None:
        self.runs[run_id] = {
            "id": run_id,
            "input_id": 100 + run_id,
            "workflow_id": f"{workflow}{run_id}",
            "status": STATUS.get(status, status),
            "init_time": started or _at(minutes=5),
        }
        self.inputs[100 + run_id] = {
            "id": 100 + run_id,
            "name": f"run {run_id}",
            "description": description,
            # As submitted: the envelope names the record's tool, as the API writes them.
            "values": values or {"tool": _record_tool(description), "input": {}},
        }
        if status == "completed":
            self.results[run_id] = {"id": 900 + run_id, "values": result or {"ok": run_id}}

    def _state(self, run_id: int) -> RunState:
        if run_id in self.foreign:
            raise AsyncTaskError("Unauthorized.", status_code=403)
        if run_id not in self.runs:
            raise AsyncTaskError("Run not found.", status_code=404)
        run = self.runs[run_id]
        return RunState(
            run_id=run_id,
            workflow_id=run["workflow_id"],
            status={1: "running", 2: "completed", 3: "failed"}[run["status"]],
            init_time=run["init_time"],
        )

    def list_runs(self):
        self.calls.append(("list_runs",))
        return list(self.runs.values())

    def list_inputs(self):
        self.calls.append(("list_inputs",))
        return [{k: v for k, v in i.items() if k != "values"} for i in self.inputs.values()]

    def get_status(self, run_id):
        self.calls.append(("get_status", run_id))
        return self._state(run_id)

    def get_run_input(self, run_id):
        self.calls.append(("get_run_input", run_id))
        return self.inputs[self.runs[run_id]["input_id"]]

    def get_result(self, run_id, timeout=None):
        self.calls.append(("get_result", run_id))
        return self.results[run_id]["values"]

    def cancel(self, run_id):
        self.calls.append(("cancel", run_id))
        if self.cancel_error:
            raise self.cancel_error
        self.runs[run_id]["status"] = 4

    def result_id(self, run_id):
        self.calls.append(("result_id", run_id))
        result = self.results.get(run_id)
        return result["id"] if result else None

    def delete_result(self, result_id):
        self.calls.append(("delete_result", result_id))
        self.results = {k: v for k, v in self.results.items() if v["id"] != result_id}

    def delete_run(self, run_id):
        self.calls.append(("delete_run", run_id))
        if self.delete_error:
            raise self.delete_error
        if run_id in self.results:
            raise AsyncTaskError("it has associated results", status_code=400)
        del self.runs[run_id]


@pytest.fixture
def fake():
    """The signed-in caller's AsyncTask."""
    client = _FakeAsyncTask()
    with patch.object(service, "client_for", return_value=client):
        yield client


@contextmanager
def _cursors():
    yield FakeCursor()


def _open_cursor():
    return _cursors()


# --- which client -----------------------------------------------------------------------


def test_without_asynctask_there_are_no_runs_to_manage() -> None:
    """A 404 at the endpoint: this environment stores no runs."""
    with (
        patch.object(service, "asynctask_configured", return_value=False),
        pytest.raises(service.RunsNotStored),
    ):
        service.client_for(Mock())
    assert issubclass(service.RunsNotStored, service.RunNotFound)


def test_an_anonymous_caller_has_no_runs() -> None:
    """AsyncTask authenticates every call, so there is no one to list runs as."""
    with (
        patch.object(service, "asynctask_configured", return_value=True),
        patch.object(service, "asynctask_client_for", return_value=None),
        pytest.raises(SignInRequired),
    ):
        service.client_for(None)


# --- listing --------------------------------------------------------------------------------


def test_only_geneweaver_tool_runs_are_listed_newest_first(fake) -> None:
    """AsyncTask lists every plugin's runs; the workflow id tells ours apart."""
    fake.add(1, started=_at(hours=3), description=_record("upset", (1, 2)))
    fake.add(2, started=_at(hours=1), description=_record("mset", (3, 4)))
    fake.add(3, started=_at(hours=2), workflow="ats:StrainRecommendation:")

    listed = service.list_runs(_open_cursor, Mock(), now=NOW)

    assert [run["run_id"] for run in listed["runs"]] == [2, 1]
    assert listed["total"] == 2
    assert listed["runs"][0] == {
        "run_id": 2,
        "tool": "mset",
        "name": "run 2",
        "geneset_ids": [3, 4],
        "status": "completed",
        "stalled": False,
        "problem": None,
        "created": _at(hours=1),
        "can_rerun": True,
        "shared": False,
    }


def test_the_list_is_paged(fake) -> None:
    """Total counts every run; the page is a slice of them, newest first."""
    for run_id in range(1, 6):
        fake.add(run_id, started=_at(hours=10 - run_id))

    listed = service.list_runs(_open_cursor, Mock(), limit=2, offset=1, now=NOW)

    assert [run["run_id"] for run in listed["runs"]] == [4, 3]
    assert listed["total"] == 5


def test_a_run_without_a_record_is_listed_but_cannot_be_rerun(fake) -> None:
    """Runs from before G3-801, or free-text descriptions, still show."""
    fake.add(1, description="notes")

    run = service.list_runs(_open_cursor, Mock(), now=NOW)["runs"][0]

    assert (run["tool"], run["geneset_ids"], run["can_rerun"]) == (None, None, False)


def test_runs_past_retention_are_deleted_as_the_caller_when_listing(fake) -> None:
    """AsyncTask keeps runs forever; their owner expires them (TOOL_RUN_RETENTION_DAYS)."""
    fake.add(1, started=_at(days=91))
    fake.add(2, started=_at(days=89))

    listed = service.list_runs(_open_cursor, Mock(), now=NOW)

    assert [run["run_id"] for run in listed["runs"]] == [2]
    assert (listed["expired"], listed["expiring"], listed["retention_days"]) == (1, 0, 90)
    assert 1 not in fake.runs
    assert ("delete_result", 901) in fake.calls


def test_a_run_that_cannot_be_expired_does_not_cost_the_list(fake) -> None:
    """Expiry is housekeeping: a failure is logged and the run stays listed."""
    fake.add(1, started=_at(days=200))
    fake.delete_error = AsyncTaskError("down", status_code=503)

    listed = service.list_runs(_open_cursor, Mock(), now=NOW)

    assert [run["run_id"] for run in listed["runs"]] == [1]
    assert listed["expired"] == 0


# --- stalled and failed runs (G3-739) -----------------------------------------------------


def test_a_run_running_past_the_limit_is_stalled_with_an_explanation(fake) -> None:
    """AsyncTask sets no workflow timeout: a workflow that never starts runs forever."""
    fake.add(1, status="running", started=_at(minutes=46))
    fake.add(2, status="running", started=_at(minutes=10))

    runs = {run["run_id"]: run for run in service.list_runs(_open_cursor, Mock(), now=NOW)["runs"]}

    assert runs[1]["stalled"] is True
    assert runs[1]["status"] == "running"
    assert "never started" in runs[1]["problem"]
    assert (runs[2]["stalled"], runs[2]["problem"]) == (False, None)


def test_a_failed_run_says_what_is_known_of_it(fake) -> None:
    """AsyncTask records no reason; the API says so rather than inventing one."""
    fake.add(1, status="failed")

    run = service.list_runs(_open_cursor, Mock(), now=NOW)["runs"][0]

    assert run["status"] == "failed"
    assert "only that it failed" in run["problem"]


@pytest.mark.parametrize("init_time", [None, "yesterday", 5])
def test_a_run_with_no_usable_start_time_is_never_stalled_or_expired(init_time) -> None:
    """Without a start time there is nothing to measure."""
    assert service.run_problem("running", init_time, NOW) == (False, None)


# --- delete ------------------------------------------------------------------------------


def test_a_running_run_is_cancelled_then_its_result_and_it_deleted(fake) -> None:
    """AsyncTask refuses to delete a run with a result, and deleting does not stop it."""
    fake.add(1, status="running")
    fake.results[1] = {"id": 901, "values": {}}

    service.delete_run(_open_cursor, Mock(), 1)

    mutations = [c for c in fake.calls if c[0] in ("cancel", "delete_result", "delete_run")]
    assert mutations == [("cancel", 1), ("delete_result", 901), ("delete_run", 1)]
    assert 1 not in fake.runs


def test_a_run_that_stopped_before_the_cancel_is_still_deleted(fake) -> None:
    """AsyncTask answers 400 to cancelling a run that is no longer running."""
    fake.add(1, status="running")
    fake.cancel_error = AsyncTaskError("not running", status_code=400)

    service.delete_run(_open_cursor, Mock(), 1)

    assert 1 not in fake.runs


def test_another_plugins_run_is_not_ours_to_delete(fake) -> None:
    """Only GeneWeaver tool runs are managed here."""
    fake.add(1, workflow="ats:StrainRecommendation:")

    with pytest.raises(service.RunNotFound):
        service.delete_run(_open_cursor, Mock(), 1)
    assert 1 in fake.runs


def test_runs_older_than_n_days_are_deleted_and_counted(fake) -> None:
    """The caller's own bulk delete; a failure is the caller's to see."""
    fake.add(1, started=_at(days=10))
    fake.add(2, started=_at(days=10), status="running")
    fake.add(3, started=_at(days=2))

    assert service.delete_runs_older_than(_open_cursor, Mock(), 7, now=NOW) == 2
    assert list(fake.runs) == [3]

    fake.add(4, started=_at(days=10))
    fake.delete_error = AsyncTaskError("down", status_code=503)
    with pytest.raises(AsyncTaskError):
        service.delete_runs_older_than(_open_cursor, Mock(), 7, now=NOW)


# --- read, with access checked again (G3-736) ------------------------------------------------


def test_a_completed_run_is_read_after_its_gene_sets_are_checked(fake) -> None:
    """The caller must still be able to read the run's gene sets."""
    fake.add(1, description=_record("upset", (5, 6)), result={"intersections": []})
    with patch.object(service, "_gate_geneset_access") as gate:
        run = service.read_run(_open_cursor, Mock(), 1, now=NOW)

    assert gate.call_args.args[2] == [5, 6]
    assert run["result"] == {"intersections": []}
    assert (run["tool"], run["geneset_ids"], run["can_rerun"]) == ("upset", [5, 6], True)
    assert run["withheld_genesets"] == 0


def test_a_result_whose_gene_sets_are_no_longer_readable_is_refused(fake) -> None:
    """Access lost since the run means no result (403), whoever owns the run."""
    fake.add(1, description=_record("upset", (5,)))
    with (
        patch.object(
            service, "_gate_geneset_access", side_effect=UnauthorizedException(detail="5")
        ),
        pytest.raises(UnauthorizedException),
    ):
        service.read_run(_open_cursor, Mock(), 1, now=NOW)


def test_gene_sets_a_result_names_are_withheld_once_unreadable(fake) -> None:
    """ABBA and Similar gene sets list gene sets beyond the input."""
    result = {"genesets": [{"gs_id": 10}, {"gs_id": 11}, {"gs_id": 12}], "genes": []}
    fake.add(
        1, description=_record("abba", (), genes=["Drd2"]), values=_abba_values(), result=result
    )
    with (
        patch.object(service, "_gate_geneset_access"),
        patch.object(service.db_geneset, "readable_ids", return_value={10, 12}) as readable,
    ):
        run = service.read_run(_open_cursor, Mock(id=7), 1, now=NOW)

    assert readable.call_args.args[2] == [10, 11, 12]
    assert run["result"]["genesets"] == [{"gs_id": 10}, {"gs_id": 12}]
    assert run["withheld_genesets"] == 1


def test_a_run_without_a_record_is_checked_by_its_envelopes_gene_sets(fake) -> None:
    """Runs from before G3-801 carry their gene set ids, as strings, in the envelope."""
    fake.add(
        1, values={"values": {"tool": "jaccard_similarity", "input": {"geneset_ids": ["5", "6"]}}}
    )
    with patch.object(service, "_gate_geneset_access") as gate:
        run = service.read_run(_open_cursor, Mock(), 1, now=NOW)

    assert gate.call_args.args[2] == [5, 6]
    assert (run["tool"], run["can_rerun"]) == ("jaccard_similarity", False)


def test_a_completed_run_whose_gene_sets_cannot_be_found_is_not_returned(fake) -> None:
    """Fail closed: a result whose access cannot be checked is not handed out."""
    fake.add(1, values={"tool": "mset", "input": {}})

    with pytest.raises(service.RunNotReadable):
        service.read_run(_open_cursor, Mock(), 1, now=NOW)
    assert ("get_result", 1) not in fake.calls


def test_a_running_run_is_read_without_a_connection_or_its_result(fake) -> None:
    """Polling touches no database until there is a result to check."""
    fake.add(1, status="running", description=_record())
    opened = Mock(side_effect=AssertionError("no cursor while running"))

    run = service.read_run(opened, Mock(), 1, now=NOW)

    assert (run["status"], run["result"]) == ("running", None)
    assert ("get_result", 1) not in fake.calls


def test_another_plugins_run_is_not_read(fake) -> None:
    """A strain recommender run of the same user is not a GeneWeaver run."""
    fake.add(1, workflow="ats:StrainRecommendation:")

    with pytest.raises(service.RunNotFound):
        service.read_run(_open_cursor, Mock(), 1, now=NOW)


# --- rerun --------------------------------------------------------------------------------


def test_a_tool_run_is_rerun_through_the_gate_with_its_recorded_request(fake) -> None:
    """Resolved and gated again, as a new run."""
    description = RunRecord(
        tool="jaccard_similarity",
        geneset_ids=[5, 6],
        request={"geneset_ids": [5, 6], "parameters": {"p_value_threshold": 0.05}},
    ).to_description()
    fake.add(1, description=description)
    with (
        patch.object(service, "precheck_run"),
        patch.object(service, "prepare_tool_run") as prepare,
        patch.object(service, "execute_tool_run", return_value={"run_id": 2, "result": {}}),
    ):
        output = service.rerun(_open_cursor, Mock(), 1)

    assert prepare.call_args.kwargs["tool_name"] == "jaccard_similarity"
    assert prepare.call_args.kwargs["geneset_ids"] == [5, 6]
    assert prepare.call_args.kwargs["parameters"] == {"p_value_threshold": 0.05}
    assert (output["run_id"], output["rerun_of"]) == (2, 1)


def test_abba_is_rerun_through_its_own_service_and_signed_again(fake) -> None:
    """ABBA's signed identity expires, so it is never resubmitted as it was."""
    request = {"genes": ["Drd2"], "geneset_ids": [5]}
    fake.add(1, description=RunRecord("abba", [5], request).to_description())
    from geneweaver.api.services import abba as abba_service

    with patch.object(abba_service, "run_abba", return_value={"run_id": 2}) as run_abba:
        output = service.rerun(_open_cursor, Mock(), 1)

    request = run_abba.call_args.args[1]
    assert (request.genes, request.geneset_ids) == (["Drd2"], [5])
    assert output["rerun_of"] == 1


def test_a_rerun_still_running_says_what_it_reruns(fake) -> None:
    """The 202 body names the original too."""
    fake.add(1, description=_record())
    pending = ToolRunPending({"tool": "upset", "geneset_ids": [1, 2]}, 2, "running")
    with (
        patch.object(service, "precheck_run"),
        patch.object(service, "prepare_tool_run"),
        patch.object(service, "execute_tool_run", side_effect=pending),
        pytest.raises(ToolRunPending) as raised,
    ):
        service.rerun(_open_cursor, Mock(), 1)

    assert raised.value.body["rerun_of"] == 1
    assert raised.value.body["run_id"] == 2


def test_a_run_without_a_record_cannot_be_rerun(fake) -> None:
    """Its envelope is resolved data and, for ABBA, an expired identity: not a request."""
    fake.add(1)

    with pytest.raises(service.RunNotRerunnable):
        service.rerun(_open_cursor, Mock(), 1)


def test_a_recorded_request_that_no_longer_validates_is_a_request_error(fake) -> None:
    """E.g. a schema that tightened since the run: a 422, not a crash."""
    fake.add(1, description=_record("similar_genesets", (5,), geneset_id=0))

    with pytest.raises(ToolRequestError):
        service.rerun(_open_cursor, Mock(), 1)


# --- the record is the owner's to edit; the envelope is not (PR 43 review) ------------------


def test_a_record_rewritten_to_another_tool_is_ignored(fake) -> None:
    """Patched to claim UpSet with no gene sets, a Similar gene sets run is still gated."""
    forged = RunRecord("upset", [], {"geneset_ids": [], "parameters": {}}).to_description()
    fake.add(
        1,
        description=forged,
        values={"tool": "similar_genesets", "input": {"geneset_id": 5}},
        result={"genesets": [{"gs_id": 10}]},
    )
    with (
        patch.object(service, "_gate_geneset_access") as gate,
        patch.object(service.db_geneset, "readable_ids", return_value=set()),
    ):
        run = service.read_run(_open_cursor, Mock(), 1, now=NOW)

    assert gate.call_args.args[2] == [5]
    assert (run["tool"], run["can_rerun"]) == ("similar_genesets", False)
    assert run["result"]["genesets"] == []
    with pytest.raises(service.RunNotRerunnable):
        service.rerun(_open_cursor, Mock(), 1)


def test_the_envelopes_gene_sets_are_checked_whatever_the_record_says(fake) -> None:
    """A record that leaves gene sets out does not narrow the check."""
    fake.add(
        1,
        description=RunRecord("upset", [5], {}).to_description(),
        values={"tool": "upset", "input": {"geneset_ids": ["5", "6"]}},
    )
    with patch.object(service, "_gate_geneset_access") as gate:
        service.read_run(_open_cursor, Mock(), 1, now=NOW)

    assert gate.call_args.args[2] == [5, 6]


@pytest.mark.parametrize(
    ("values", "expected"),
    [
        ({"tool": "mset", "input": {}, "universe": {"geneset_ids": [5, 6]}}, [5, 6]),
        ({"tool": "phenome_map", "input": {"gene_sets": {"7": ["a"], "5": ["b"]}}}, [5, 7]),
        ({"tool": "triclique", "input": {"group_a": ["5"], "group_b": ["6", "7"]}}, [5, 6, 7]),
        ({"tool": "similar_genesets", "input": {"geneset_id": 9}}, [9]),
        # An ABBA envelope without signed seed gene sets proves nothing: unknown, not "none".
        ({"tool": "abba", "input": {"genes": ["Drd2"]}}, None),
        ({"tool": "upset", "input": {}}, None),
    ],
)
def test_each_tools_envelope_shows_its_gene_sets(values, expected) -> None:
    """Runs from before records, still being polled, read by their envelope."""
    assert service._from_envelope({"values": values})[1] == expected


def test_abbas_signed_seed_gene_sets_show_in_its_envelope() -> None:
    """Seed gene sets are expanded to genes, so the envelope carries them signed beside."""
    assert service._from_envelope({"values": _abba_values((6, 5))}) == ("abba", [5, 6])
    assert service._from_envelope({"values": _abba_values(())}) == ("abba", [])


# --- ABBA's seed gene sets cannot be dropped from the check (PR 43 review, finding 1) ------


def _revoked(gs_id: int):
    """The gate, as it answers once the caller can no longer read ``gs_id``."""

    def gate(cursor, user, geneset_ids, **kwargs):
        if gs_id in geneset_ids:
            raise UnauthorizedException(detail=f"GS{gs_id}")

    return patch.object(service, "_gate_geneset_access", side_effect=gate)


@pytest.mark.parametrize(
    "description",
    [
        RunRecord("abba", [5], {"genes": ["Drd2"], "geneset_ids": [5]}).to_description(),
        None,  # cleared with AsyncTask's PATCH /inputs/{id}
        RunRecord("abba", [], {}).to_description(),  # same tool, gene sets left out
        "notes",  # replaced by text that is not a record
    ],
    ids=["as submitted", "cleared", "same tool without gene sets", "not a record"],
)
def test_an_abba_run_seeded_from_a_revoked_gene_set_stays_refused(fake, description) -> None:
    """Whatever its owner does to the description, GS5 is still checked.

    The seed's genes came from GS5, so they are not returned once GS5 is unreadable.
    """
    fake.add(1, description=description, values=_abba_values((5,)), result={"seed_genes": ["x"]})

    with _revoked(5), pytest.raises(UnauthorizedException):
        service.read_run(_open_cursor, Mock(), 1, now=NOW)


@pytest.mark.parametrize(
    "tamper",
    [
        lambda v: {k: x for k, x in v.items() if k != abba_service.SEED_GENESETS_KEY},
        lambda v: {
            **v,
            abba_service.SEED_GENESETS_KEY: {
                **v[abba_service.SEED_GENESETS_KEY],
                "geneset_ids": [],
            },
        },
        lambda v: {
            **v,
            abba_service.SEED_GENESETS_KEY: {"geneset_ids": [], "signature": "0" * 64},
        },
        lambda v: {**v, "identity": {**v["identity"], "signature": "f" * 64}},
    ],
    ids=["no provenance", "gene sets removed", "forged signature", "other identity"],
)
def test_an_abba_envelope_that_does_not_prove_its_seed_is_not_read(fake, tamper) -> None:
    """Missing or altered provenance is unknown, not "no seed gene sets": no result.

    Covers a run from before provenance, and a copy of an envelope submitted to AsyncTask
    directly with its gene sets left out -- the signature is bound to the identity's.
    """
    fake.add(
        1,
        description=RunRecord("abba", [], {}).to_description(),
        values=tamper(_abba_values((5,))),
    )

    with patch.object(service, "_gate_geneset_access"), pytest.raises(service.RunNotReadable):
        service.read_run(_open_cursor, Mock(), 1, now=NOW)
    assert ("get_result", 1) not in fake.calls


def test_a_rerun_gets_the_endpoints_own_request_checks(fake) -> None:
    """One gene set, or a repeat, is refused as `POST /tools/{tool}` would refuse it."""
    record = RunRecord("upset", [5], {"geneset_ids": [5, 5], "parameters": {}})
    fake.add(1, description=record.to_description())

    with pytest.raises(ToolRequestError):
        service.rerun(_open_cursor, Mock(), 1)


def test_retention_of_zero_days_expires_nothing(fake) -> None:
    """Off, not "delete everything" on every listing."""
    fake.add(1, started=_at(days=400))
    with patch.object(service.settings, "TOOL_RUN_RETENTION_DAYS", 0):
        listed = service.list_runs(_open_cursor, Mock(), now=NOW)

    assert [run["run_id"] for run in listed["runs"]] == [1]
    assert listed["expired"] == 0


# --- expiry is bounded per listing (PR 43 review, finding 3) -------------------------------


def test_a_large_backlog_is_expired_a_batch_at_a_time_oldest_first(fake, monkeypatch) -> None:
    """200 expired runs no longer cost 602 AsyncTask calls before the list comes back."""
    monkeypatch.setattr(service.settings, "TOOL_RUN_EXPIRY_BATCH", 10)
    for run_id in range(1, 201):
        fake.add(run_id, started=_at(days=91 + run_id))  # run 200 is the oldest
    fake.add(500, started=_at(days=1))

    listed = service.list_runs(_open_cursor, Mock(), limit=1, now=NOW)

    mutations = [c for c in fake.calls if c[0] in ("result_id", "delete_result", "delete_run")]
    assert len(mutations) == 30  # ten runs, three calls each
    assert set(range(191, 201)).isdisjoint(fake.runs)  # the ten oldest went
    assert [run["run_id"] for run in listed["runs"]] == [500]
    assert (listed["expired"], listed["expiring"], listed["total"]) == (10, 190, 191)

    again = service.list_runs(_open_cursor, Mock(), limit=1, now=NOW)

    assert (again["expired"], again["expiring"]) == (10, 180)


def test_expiry_stops_starting_deletions_once_its_time_is_spent(fake, monkeypatch) -> None:
    """Slow or failing deletions cannot hold the list past `TOOL_RUN_EXPIRY_SECONDS`."""
    monkeypatch.setattr(service.settings, "TOOL_RUN_EXPIRY_BATCH", 100)
    monkeypatch.setattr(service.settings, "TOOL_RUN_EXPIRY_SECONDS", 5.0)
    for run_id in range(1, 6):
        fake.add(run_id, started=_at(days=100 + run_id))
    clock = iter([0.0, 1.0, 2.0, 6.0, 7.0, 8.0])  # the budget runs out before the third

    with patch.object(service.time, "monotonic", side_effect=lambda: next(clock)):
        listed = service.list_runs(_open_cursor, Mock(), now=NOW)

    assert (listed["expired"], listed["expiring"]) == (2, 3)


# --- sharing (G3-845) ---------------------------------------------------------------------

OWNER_ID, READER_ID = 7, 8


def _copy(**fields) -> dict:
    """A shared run's copy, as `run_sharing.admitted_copy` returns it."""
    copy = {
        "run_id": 1,
        "usr_id": OWNER_ID,
        "tool": "upset",
        "name": "run 1",
        "geneset_ids": [5, 6],
        "request": {"geneset_ids": [5, 6], "parameters": {}},
        "result": {"intersections": []},
        "run_created": NOW,
        "shared_at": NOW,
        "owner_name": "Owner Person",
    }
    copy.update(fields)
    return copy


def test_a_completed_run_is_copied_when_it_is_shared(fake) -> None:
    """The result and request are read as the owner, and stored with whom it is shared."""
    fake.add(1, description=_record("upset", (5, 6)), result={"intersections": [1]})
    with (
        patch.object(service, "_gate_geneset_access") as gate,
        patch.object(service.run_sharing, "save", return_value="tok") as save,
        patch.object(service.run_sharing, "sharing", return_value={"run_id": 1}),
        patch.object(
            service.run_sharing,
            "unreadable_recipients",
            return_value={"recipients": 2, "unreadable": [], "unchecked": 0},
        ),
    ):
        shared = service.share_run(
            _open_cursor, Mock(id=OWNER_ID), 1, [3, 3], ["a@b.org"], link=True
        )

    assert gate.call_args.args[2] == [5, 6]
    _, uid, copy, groups, emails, link, replace = save.call_args.args
    assert (uid, groups, emails, link, replace) == (OWNER_ID, [3], ["a@b.org"], True, False)
    assert copy["tool"] == "upset"
    assert copy["geneset_ids"] == [5, 6]
    assert copy["request"] == {"geneset_ids": [5, 6], "parameters": {}}
    assert copy["result"] == {"intersections": [1]}
    assert copy["workflow_id"] == f"{OURS}1"
    assert shared["link_token"] == "tok"
    assert shared["recipients"] == 2


def test_only_a_completed_run_can_be_shared(fake) -> None:
    """A running or failed run has no result to share."""
    fake.add(1, status="running", description=_record())

    with pytest.raises(service.RunNotShareable):
        service.share_run(_open_cursor, Mock(id=OWNER_ID), 1, [3], [])
    assert ("get_result", 1) not in fake.calls


def test_sharing_with_no_one_makes_a_run_private_again(fake) -> None:
    """No groups, users or link: the copy is deleted; AsyncTask's result is not read."""
    fake.add(1, description=_record())
    with patch.object(service.run_sharing, "forget") as forget:
        shared = service.share_run(_open_cursor, Mock(id=OWNER_ID), 1, [], [], link=False)

    assert forget.call_args.args[1:] == (OWNER_ID, [1])
    assert ("get_result", 1) not in fake.calls
    assert (shared["groups"], shared["users"], shared["link"]) == ([], [], False)


def test_only_its_owner_can_share_a_run(fake) -> None:
    """AsyncTask's owner check refuses anyone else, before anything is copied."""
    fake.add(1, description=_record())
    fake.foreign.add(1)

    with pytest.raises(AsyncTaskError) as refused:
        service.share_run(_open_cursor, Mock(id=READER_ID), 1, [3], [])
    assert refused.value.status_code == 403


def test_a_result_too_large_to_keep_is_not_shared(fake) -> None:
    """Sharing keeps a copy in the database; a huge one is refused, not stored."""
    fake.add(1, description=_record(), result={"genes": ["x" * 100]})
    with (
        patch.object(service.settings, "TOOL_RUN_SHARE_MAX_BYTES", 50),
        patch.object(service.run_sharing, "save") as save,
        pytest.raises(service.RunNotShareable),
    ):
        service.share_run(_open_cursor, Mock(id=OWNER_ID), 1, [3], [])
    save.assert_not_called()


def test_a_run_whose_gene_sets_are_unknown_is_not_shared(fake) -> None:
    """Without its gene sets, recipients' access could not be checked: fail closed."""
    fake.add(1, values={"tool": "mset", "input": {}})

    with pytest.raises(service.RunNotReadable):
        service.share_run(_open_cursor, Mock(id=OWNER_ID), 1, [3], [])


def test_a_run_shared_with_the_caller_is_read_from_its_copy(fake) -> None:
    """AsyncTask refuses a reader; the copy is checked against the *reader's* access."""
    fake.foreign.add(1)
    copy = _copy(tool="similar_genesets", result={"genesets": [{"gs_id": 10}, {"gs_id": 11}]})
    with (
        patch.object(service.run_sharing, "admitted_copy", return_value=copy) as admitted,
        patch.object(service, "_gate_geneset_access") as gate,
        patch.object(service.db_geneset, "readable_ids", return_value={10}) as readable,
    ):
        run = service.read_run(_open_cursor, Mock(id=READER_ID), 1, now=NOW)

    assert admitted.call_args.args[1:] == (READER_ID, 1)
    assert gate.call_args.args[1].id == READER_ID
    assert gate.call_args.args[2] == [5, 6]
    assert readable.call_args.args[1] == READER_ID
    assert run["result"] == {"genesets": [{"gs_id": 10}]}
    assert run["withheld_genesets"] == 1
    assert (run["is_owner"], run["shared_by"], run["status"]) == (
        False,
        "Owner Person",
        "completed",
    )
    assert run["can_rerun"] is True


def test_a_run_not_shared_with_the_caller_stays_refused(fake) -> None:
    """No copy for them: AsyncTask's own 403 is what they get."""
    fake.foreign.add(1)
    with (
        patch.object(service.run_sharing, "admitted_copy", return_value=None),
        pytest.raises(AsyncTaskError) as refused,
    ):
        service.read_run(_open_cursor, Mock(id=READER_ID), 1, now=NOW)
    assert refused.value.status_code == 403


def test_an_asynctask_outage_is_not_answered_from_a_copy(fake) -> None:
    """Only a refusal (403/404) looks for a copy; an outage stays an outage."""
    with (
        patch.object(fake, "get_status", side_effect=AsyncTaskError("down", status_code=503)),
        patch.object(service.run_sharing, "admitted_copy") as admitted,
        pytest.raises(AsyncTaskError),
    ):
        service.read_run(_open_cursor, Mock(id=READER_ID), 1, now=NOW)
    admitted.assert_not_called()


def test_the_owner_reads_their_own_run_live_and_is_told_so(fake) -> None:
    """The owner's read never touches the copies."""
    fake.add(1, description=_record("upset", (5, 6)))
    with (
        patch.object(service, "_gate_geneset_access"),
        patch.object(service.run_sharing, "admitted_copy") as admitted,
    ):
        run = service.read_run(_open_cursor, Mock(id=OWNER_ID), 1, now=NOW)

    admitted.assert_not_called()
    assert (run["is_owner"], run["shared_by"]) == (True, None)


def test_a_shared_run_is_rerun_as_the_readers_own(fake) -> None:
    """From the copy's request, through the reader's own gate and AsyncTask."""
    fake.foreign.add(1)
    reader = Mock(id=READER_ID)
    with (
        patch.object(service.run_sharing, "admitted_copy", return_value=_copy()),
        patch.object(service, "precheck_run"),
        patch.object(service, "prepare_tool_run", return_value="prepared") as prepare,
        patch.object(service, "execute_tool_run", return_value={"run_id": 12}),
    ):
        output = service.rerun(_open_cursor, reader, 1)

    assert prepare.call_args.kwargs["user"] is reader
    assert prepare.call_args.kwargs["geneset_ids"] == [5, 6]
    assert output == {"run_id": 12, "rerun_of": 1}


def test_a_shared_run_without_a_request_cannot_be_rerun(fake) -> None:
    """A copy of a run that recorded no request has nothing to submit."""
    fake.foreign.add(1)
    with (
        patch.object(service.run_sharing, "admitted_copy", return_value=_copy(request=None)),
        pytest.raises(service.RunNotRerunnable),
    ):
        service.rerun(_open_cursor, Mock(id=READER_ID), 1)


def test_a_reader_cannot_delete_a_shared_run(fake) -> None:
    """Deleting asks AsyncTask as the caller, which refuses a run that is not theirs."""
    fake.foreign.add(1)
    with (
        patch.object(service.run_sharing, "forget") as forget,
        pytest.raises(AsyncTaskError),
    ):
        service.delete_run(_open_cursor, Mock(id=READER_ID), 1)
    forget.assert_not_called()


def test_deleting_a_run_unshares_it_first(fake) -> None:
    """If AsyncTask then fails, the run is left unshared rather than shared but deleted."""
    fake.add(1, description=_record())
    order = []
    with patch.object(
        service.run_sharing, "forget", side_effect=lambda *a: order.append(("forget", a[2]))
    ):
        fake_delete = fake.delete_run
        with patch.object(
            fake, "delete_run", side_effect=lambda r: (order.append(("delete", r)), fake_delete(r))
        ):
            service.delete_run(_open_cursor, Mock(id=OWNER_ID), 1)

    assert order == [("forget", [1]), ("delete", 1)]


def test_expired_runs_are_unshared_first_and_shared_runs_are_marked(fake) -> None:
    """Expiry removes each run's copy before AsyncTask deletes the run, as delete_run does."""
    fake.add(1, started=_at(days=200))
    fake.add(4, started=_at(days=150))
    fake.add(2, started=_at(hours=1))
    fake.add(3, started=_at(hours=2))
    order = []
    fake_delete = fake.delete_run
    with (
        patch.object(
            service.run_sharing, "forget", side_effect=lambda *a: order.append(("forget", a[2]))
        ),
        patch.object(service.run_sharing, "shared_run_ids", return_value={3}),
        patch.object(
            fake, "delete_run", side_effect=lambda r: (order.append(("delete", r)), fake_delete(r))
        ),
    ):
        listed = service.list_runs(_open_cursor, Mock(id=OWNER_ID), now=NOW)

    assert order == [("forget", [1]), ("delete", 1), ("forget", [4]), ("delete", 4)]
    assert {run["run_id"]: run["shared"] for run in listed["runs"]} == {2: False, 3: True}


def test_a_run_whose_copy_cannot_be_removed_is_not_expired(fake) -> None:
    """It stays listed, for a later listing to try again.

    Deleting it would leave a copy nothing retries removing: its recipients could still read
    it, and its owner could no longer unshare it.
    """
    import psycopg

    fake.add(1, started=_at(days=200))
    fake.add(2, started=_at(days=150))

    def forget(_cursor, _uid, run_ids):
        if run_ids == [1]:
            raise psycopg.OperationalError("connection lost")

    with patch.object(service.run_sharing, "forget", side_effect=forget):
        listed = service.list_runs(_open_cursor, Mock(id=OWNER_ID), now=NOW)

    assert 1 in fake.runs
    assert ("delete_run", 1) not in fake.calls
    assert 2 not in fake.runs
    assert [run["run_id"] for run in listed["runs"]] == [1]
    assert (listed["expired"], listed["expiring"]) == (1, 1)


def test_a_share_link_needs_a_signed_in_user() -> None:
    """Links work only for signed-in users."""
    with pytest.raises(SignInRequired):
        service.redeem_link(_open_cursor, Mock(id=None), "t" * 43)
    with pytest.raises(SignInRequired):
        service.list_shared(_open_cursor, None)
