"""Endpoints for running the ported analysis tools.

`GET /tools` lists every registered tool and whether it can run here; `POST /tools/{tool}`
runs one. `POST /tools/abba` runs ABBA, the gene-centred search, which is a database search
rather than a registered tool but otherwise runs the same way (see `services/abba.py`).

Seven of the nine tools can run in-process. MSET and PhenomeMap cannot -- they shell
out to compiled TOOLBOX binaries that the API image deliberately does not carry, and reach
them instead through the native worker on AsyncTask. Asking for one returns that
explanation rather than a missing-binary stack trace.

`POST /tools/upset` is kept as well, because its typed response (`UpSetResult`) is what the
Analyze page reads for the plot. The generic endpoint returns the tool's own output
verbatim, which is right for eight tools and a needless reshape for the ninth.

**Running an analysis requires a signed-in user** -- by bearer token, or by the session
cookie that server-side sign-in (`controller/auth.py`) sets for `/next`. An anonymous run is
refused with 401. Listing the tools (`GET /tools`) stays public.

Where AsyncTask is configured (`ASYNCTASK_API_URL`), every run goes there as that user,
including MSET and PhenomeMap. `POST /tools/{tool}` waits up to `ASYNCTASK_WAIT_SECONDS` and
returns the result; a run still going at that point is answered **202** with its `run_id`,
which `GET /tools/runs/{run_id}` polls. Where it is not configured, the seven Python tools run
in-process and synchronously.

The user is resolved through `optional_full_user_released`, and the gene-set access gate
lives in the service layer so it cannot be skipped by a future endpoint.

**Run management** (G3-801): `GET /tools/runs` lists the caller's runs, `DELETE` removes one
or all older than N days, `POST /tools/runs/{id}/rerun` submits one again, and
`GET /tools/runs/{id}/download` gives its result as a file -- all on AsyncTask, as the user, with
the run's gene sets access-checked again on read (`services/tool_runs.py`). `GET /tools/{tool}`
describes a tool's form fields from `odestatic.tool_param`.

**Sharing** (G3-845): `PUT /tools/runs/{id}/sharing` shares a completed run with groups, named
users, or a link; `GET /tools/runs/shared` lists runs shared with the caller, and
`POST /tools/shared-links/redeem` opens a link. A run shared with the caller is read, downloaded
and rerun through the same `/tools/runs/{id}` routes as their own, from a copy kept when it was
shared (`services/run_sharing.py`), with the caller's own gene-set access checked.

**The legacy `/api/tool/get/{file,link,status}` routes are not served here.** They take the
legacy API key in the URL (or no credential, for status) and point at public result files; v3
runs live in AsyncTask behind the user's Auth0 token and produce data, not files. Legacy keeps
serving them for legacy runs (docs/v3/V3_ROADMAP_AND_GAP.md, A4).

**No database connection is held across a run.** Each run endpoint does its database work
(user lookup, access gate, input resolution) on short-lived cursors from
`deps.cursor_factory`, returns them to the pool, and only then executes -- which may mean
waiting on AsyncTask for `ASYNCTASK_WAIT_SECONDS`. Holding the request's connection through
that wait would let eight concurrent runs exhaust the pool for every other request.
"""

from collections.abc import Callable
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Body, Depends, HTTPException, Path, Query, Security, status
from fastapi import Response as HTTPResponse
from fastapi.responses import JSONResponse
from jax.apiutils import Response, StreamingResponse

from geneweaver.api import dependencies as deps
from geneweaver.api.schemas.auth import UserInternal
from geneweaver.api.schemas.tools import (
    ABBARequest,
    RunShare,
    ShareLink,
    SimilarGenesetsRequest,
    ToolRunRequest,
    UpSetRequest,
)
from geneweaver.api.services import abba as abba_service
from geneweaver.api.services import access, tool_catalog
from geneweaver.api.services import similar_genesets as similar_service
from geneweaver.api.services import tool_downloads as download_service
from geneweaver.api.services import tool_runs as run_service
from geneweaver.api.services import tools as tool_service
from geneweaver.api.services.asynctask import AsyncTaskError

router = APIRouter(prefix="/tools", tags=["tools"])


@router.post("/upset")
def run_upset(
    request: Annotated[UpSetRequest, Body(description="Gene sets to intersect.")],
    http_response: HTTPResponse,
    user: UserInternal = Security(deps.optional_full_user_released),
    open_cursor: deps.CursorFactory = Depends(deps.cursor_factory),
) -> Response:
    """Run UpSet over two or more gene sets.

    Returns the number of genes exclusive to each combination of gene sets -- the data
    behind an UpSet plot. Responds 403 if any requested gene set is not readable; the
    AsyncTask outcomes are as for `POST /tools/{tool}`.
    """

    def run() -> Any:
        tool_service.precheck_run(None, user)
        with open_cursor() as cursor:
            prepared = tool_service.prepare_upset(
                cursor,
                geneset_ids=request.geneset_ids,
                user=user,
                include_zeros=request.include_zeros,
                include_homology=request.include_homology,
                thresholds=request,
            )
        return tool_service.execute_upset(prepared)

    return _run_and_map(http_response, run)


@router.post("/abba")
def run_abba(
    request: Annotated[ABBARequest, Body(description="Seed genes and search options.")],
    http_response: HTTPResponse,
    user: UserInternal = Security(deps.optional_full_user_released),
    open_cursor: deps.CursorFactory = Depends(deps.cursor_factory),
) -> Response:
    """Run ABBA, legacy's gene-centred search.

    From seed genes (and the genes of any gene sets named), finds the gene sets that contain
    them and the other genes that recur across those gene sets: the top 50 of each, with
    each gene's gene-set counts per curation tier and per species.

    Runs on AsyncTask where it is configured, like every tool, and answers as
    `POST /tools/{tool}` does: the result if the search finishes within the wait, else 202
    with a `run_id` to poll at `GET /tools/runs/{run_id}`. Searches take 20 to 60 seconds.
    Responds 401 if the caller is not signed in, 403 if a seed gene set is not readable, 422
    for an invalid request (including a seed of more than 20,000 genes), and -- only where it
    runs in-process -- 503 if too many searches are already running, or 504 if the search
    outlasts `ABBA_REQUEST_TIMEOUT_SECONDS`.

    Declared before `POST /tools/{tool}`, which would otherwise take "abba" as a tool name.
    """

    def run() -> Any:
        try:
            return abba_service.run_abba(open_cursor, request, user)
        except abba_service.ABBABusy as error:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail=str(error),
                headers={"Retry-After": "60"},
            ) from error
        except abba_service.ABBATimedOut as error:
            # Answered before the ingress gives up (300 s), so the caller hears why.
            raise HTTPException(
                status_code=status.HTTP_504_GATEWAY_TIMEOUT, detail=str(error)
            ) from error

    return _run_and_map(http_response, run)


@router.post("/similar_genesets")
def run_similar_genesets(
    request: Annotated[SimilarGenesetsRequest, Body(description="The gene set to compare.")],
    http_response: HTTPResponse,
    user: UserInternal = Security(deps.optional_full_user_released),
    open_cursor: deps.CursorFactory = Depends(deps.cursor_factory),
) -> Response:
    """Find the gene sets most like one gene set: legacy's "Find Similar GeneSets".

    The top `limit` (default 500) gene sets the caller may read, by Jaccard over their
    genes with homologs counted as one gene, under the run's threshold choice. Read-only:
    nothing is cached.

    Runs on AsyncTask where it is configured, and answers as `POST /tools/{tool}` does: the
    result if the search finishes within the wait, else 202 with a `run_id` to poll at
    `GET /tools/runs/{run_id}`. Searches take about two minutes. Responds 401 if the caller
    is not signed in, 403 if the gene set is not readable, 422 for an invalid request, and
    -- only where it runs in-process -- 503 if a search is already running.

    Declared before `POST /tools/{tool}`, which would otherwise take the name as a tool's.
    """

    def run() -> Any:
        try:
            return similar_service.run_similar_genesets(open_cursor, request, user)
        except similar_service.SimilarGenesetsBusy as error:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail=str(error),
                headers={"Retry-After": "120"},
            ) from error

    return _run_and_map(http_response, run)


@router.get("")
def list_tools(cursor: deps.Cursor = Depends(deps.cursor)) -> Response:
    """List every tool the API runs, whether it can run here, and what it is.

    Served from the registry rather than a hand-maintained list so the front end cannot
    drift from what is actually installed -- the Analyze page previously offered five of
    the nine tools, which understated the port. Each entry adds the tool's name,
    description and order from `odestatic.tool`, as legacy's tool list showed them;
    `GET /tools/{tool}` gives its form fields. ABBA and Similar gene sets are database
    searches with their own endpoints, not registered tools, and are listed too.
    """
    return Response(object={"tools": tool_catalog.catalogue(cursor)})


def _asynctask_http_error(error: AsyncTaskError) -> HTTPException:
    """Pass AsyncTask's ownership and not-found answers through; anything else is a 502.

    A 403 from AsyncTask means the run belongs to someone else, and must stay a 403 here --
    reporting it as an outage would be wrong, and reporting it as a 404 would hide that the
    ownership check is AsyncTask's.
    """
    if error.status_code in (status.HTTP_403_FORBIDDEN, status.HTTP_404_NOT_FOUND):
        return HTTPException(status_code=error.status_code, detail=str(error))
    return HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=str(error))


def _request_error(error: "tool_service.ToolRequestError") -> JSONResponse:
    """A 422 the UI can both show and attach to fields.

    ``detail`` stays the whole message, as the Analyze page reads it; ``errors`` adds one
    ``{loc, msg, type}`` per problem, in FastAPI's own validation-error shape, with ``loc``
    naming the request field -- e.g. ``["body", "parameters", "method"]``.
    """
    # A literal: Starlette renamed the 422 constant, and the old name now warns while the new
    # one is missing from releases `fastapi>=0.115.5` still allows.
    return JSONResponse(status_code=422, content={"detail": str(error), "errors": error.errors})


def _run_and_map(http_response: HTTPResponse, run: Callable[[], Any]) -> Response:
    """Run a tool and translate each way it can end into its HTTP status.

    Shared by both run endpoints so `/tools/upset` -- the Analyze page's default -- cannot
    drift from `/tools/{tool}` in how an AsyncTask outcome is reported.
    """
    try:
        return Response(object=run())
    except tool_service.UnknownToolError as error:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(error)) from error
    except tool_service.SignInRequired as error:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=str(error)) from error
    except tool_service.ToolRequestError as error:
        return _request_error(error)
    except run_service.RunNotFound as error:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(error)) from error
    except run_service.RunNotRerunnable as error:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(error)) from error
    except tool_service.ToolRunPending as pending:
        http_response.status_code = status.HTTP_202_ACCEPTED
        return Response(object=pending.body)
    except tool_service.ToolRunFailed as error:
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=str(error)) from error
    except tool_service.ToolUnavailable as error:
        # Registered but not runnable here: a conflict with the server's state, not a
        # malformed request. Its own exception type, so a parameter error -- pydantic's
        # ValidationError is a ValueError -- can never land here.
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(error)) from error
    except AsyncTaskError as error:
        raise _asynctask_http_error(error) from error


def _map_run_errors(read: Callable[[], Any]) -> Any:
    """Run a run-management call and translate how it can fail into its HTTP status."""
    try:
        return read()
    except tool_service.SignInRequired as error:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=str(error)) from error
    except run_service.RunNotFound as error:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(error)) from error
    except (
        run_service.RunNotReadable,
        run_service.RunNotRerunnable,
        run_service.RunNotShareable,
    ) as error:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(error)) from error
    except access.AccessError as error:
        raise HTTPException(status_code=error.status_code, detail=str(error)) from error
    except AsyncTaskError as error:
        raise _asynctask_http_error(error) from error


RunId = Annotated[int, Path(description="A run id returned by POST /tools/{tool}.")]


@router.get("/runs")
def list_tool_runs(
    limit: Annotated[int, Query(ge=1, le=100, description="Runs per page.")] = 25,
    offset: Annotated[int, Query(ge=0, description="Runs to skip, newest first.")] = 0,
    user: UserInternal = Security(deps.optional_full_user_released),
    open_cursor: deps.CursorFactory = Depends(deps.cursor_factory),
) -> Response:
    """List the caller's analysis runs, newest first.

    Each run gives its tool, gene sets and name, its status, whether it has `stalled` (still
    running past `TOOL_RUN_STALLED_AFTER_MINUTES`, which a run never recovers from) and what
    is known of a `problem`, whether it `can_rerun`, and whether it is `shared`. Runs older than
    `TOOL_RUN_RETENTION_DAYS` are deleted first, a bounded batch per listing, oldest first;
    `expired` says how many were, `expiring` how many are left for later listings. Responds
    401 if the caller is not signed in, 404 where runs are not sent to AsyncTask.
    """
    return Response(
        object=_map_run_errors(
            lambda: run_service.list_runs(open_cursor, user, limit=limit, offset=offset)
        )
    )


@router.get("/runs/shared")
def list_shared_tool_runs(
    limit: Annotated[int, Query(ge=1, le=100, description="Runs per page.")] = 25,
    offset: Annotated[int, Query(ge=0, description="Runs to skip, newest share first.")] = 0,
    user: UserInternal = Security(deps.optional_full_user_released),
    open_cursor: deps.CursorFactory = Depends(deps.cursor_factory),
) -> Response:
    """List other users' analyses shared with you, by name or through your groups.

    Newest share first. Each gives its tool, gene sets, name, who shared it (`owner_name`),
    whether it is shared with you by name (`shared_with_you`) and through which of your groups
    (`via_groups`), and whether you can rerun it. Analyses you opened only by link are not
    listed. Open one with `GET /tools/runs/{run_id}`. 401 if you are not signed in.

    Declared before `/runs/{run_id}`, which would otherwise take `shared` as a run id.
    """
    return Response(
        object=_map_run_errors(
            lambda: run_service.list_shared(open_cursor, user, limit=limit, offset=offset)
        )
    )


@router.delete("/runs")
def delete_old_tool_runs(
    older_than_days: Annotated[
        int,
        Query(ge=1, description="Delete the caller's runs started more than this many days ago."),
    ],
    user: UserInternal = Security(deps.optional_full_user_released),
    open_cursor: deps.CursorFactory = Depends(deps.cursor_factory),
) -> Response:
    """Delete every run of the caller's older than `older_than_days`, running ones included.

    Returns how many were deleted. Those that were shared are unshared.
    """
    deleted = _map_run_errors(
        lambda: run_service.delete_runs_older_than(open_cursor, user, older_than_days)
    )
    return Response(object={"deleted": deleted})


@router.get("/runs/{run_id}")
def get_tool_run(
    run_id: RunId,
    user: UserInternal = Security(deps.optional_full_user_released),
    open_cursor: deps.CursorFactory = Depends(deps.cursor_factory),
) -> Response:
    """Poll a tool run submitted to AsyncTask.

    `status` is one of running, completed, failed, cancelled, terminated or timed_out, with
    `stalled` and `problem` as in `GET /tools/runs`; `result` is the tool's output once
    completed. Its owner may read it (AsyncTask's check), and so may anyone it is shared
    with -- by name, through a group, or by a link they opened -- who reads the copy kept when
    it was shared: `is_owner` is false and `shared_by` names its owner. Anyone else gets 403.
    Every reader must still be able to read its gene sets (403): an ABBA or Similar gene sets
    result leaves out gene sets they cannot read, counted in `withheld_genesets`. Responds 404
    for a run that is not a GeneWeaver tool run, and 409 for a completed run from before runs
    recorded their gene sets, whose access cannot be checked.
    """
    return Response(
        object=_map_run_errors(lambda: run_service.read_run(open_cursor, user, run_id))
    )


@router.get("/runs/{run_id}/download")
def download_tool_run(
    run_id: RunId,
    format: Annotated[
        Literal["json", "csv", "tsv", "odemat", "newick"],
        Query(description="json for every tool; csv/tsv for tables; odemat (Combine); newick."),
    ] = "json",
    table: Annotated[
        str | None,
        Query(description="For csv/tsv: which of the tool's tables; its first if unset."),
    ] = None,
    user: UserInternal = Security(deps.optional_full_user_released),
    open_cursor: deps.CursorFactory = Depends(deps.cursor_factory),
) -> StreamingResponse:
    """Download a completed run's result as a file.

    JSON for every tool. CSV or TSV for each tool's tables -- e.g. Jaccard Similarity's pairs,
    Similar gene sets' list, PhenomeMap's nodes, ABBA's `genesets` and `genes` -- with
    `table` choosing one. Combine's gene x gene-set matrix also as legacy's `odemat`, and
    the clustering tree as `newick`. Charts download as SVG from the page itself, as legacy's
    figures did from the browser. The same checks as reading the run apply; 409 if it has
    not completed, 422 for a format or table the tool does not have.
    """
    run = _map_run_errors(lambda: run_service.read_run(open_cursor, user, run_id))
    if run["status"] != "completed":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Run {run_id} is {run['status']}; only a completed run has a result.",
        )
    try:
        download = download_service.render(run["tool"], run["result"], format, table, run_id)
    except download_service.DownloadError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    return StreamingResponse(
        iter([download.content]),
        media_type=download.media_type,
        headers={"Content-Disposition": f'attachment; filename="{download.filename}"'},
    )


@router.delete("/runs/{run_id}")
def delete_tool_run(
    run_id: RunId,
    user: UserInternal = Security(deps.optional_full_user_released),
    open_cursor: deps.CursorFactory = Depends(deps.cursor_factory),
) -> Response:
    """Delete one of the caller's runs and its result, cancelling it first if it is running.

    Its owner only (403 otherwise, a run shared with you included). A shared run is unshared.
    """
    _map_run_errors(lambda: run_service.delete_run(open_cursor, user, run_id))
    return Response(object={"deleted": run_id})


@router.post("/runs/{run_id}/rerun")
def rerun_tool_run(
    run_id: RunId,
    http_response: HTTPResponse,
    user: UserInternal = Security(deps.optional_full_user_released),
    open_cursor: deps.CursorFactory = Depends(deps.cursor_factory),
) -> Response:
    """Run a past run's request again, as a new run.

    The gene sets go through the access gate and are resolved again, and the run is signed
    afresh. Answers as `POST /tools/{tool}` does, with `rerun_of` naming the original; 409 if
    the run is from before runs recorded their request. A run shared with you is rerun as your
    own new run, from its copy's request, checked against your access.
    """
    return _run_and_map(http_response, lambda: run_service.rerun(open_cursor, user, run_id))


@router.get("/runs/{run_id}/sharing")
def get_tool_run_sharing(
    run_id: RunId,
    user: UserInternal = Security(deps.optional_full_user_released),
    open_cursor: deps.CursorFactory = Depends(deps.cursor_factory),
) -> Response:
    """Whom one of your runs is shared with: `groups`, `users`, and whether it has a `link`.

    Its owner only (403 otherwise). A link's address is shown only when it is made.
    """
    return Response(
        object=_map_run_errors(lambda: run_service.get_sharing(open_cursor, user, run_id))
    )


@router.put("/runs/{run_id}/sharing")
def share_tool_run(
    run_id: RunId,
    body: RunShare,
    user: UserInternal = Security(deps.optional_full_user_released),
    open_cursor: deps.CursorFactory = Depends(deps.cursor_factory),
) -> Response:
    """Share one of your completed runs, read-only, with exactly these groups and users.

    `group_ids` must be groups you belong to; `user_emails` are GeneWeaver users. With `link`,
    any signed-in user who opens the run's share link may read it too: `link_token` is given
    once, when a link is made (`replace_link` makes a new one and stops the old one working),
    and goes after `#` in the UI's `/shared` address. No groups, users or link makes the run
    private again. Recipients may open, download and rerun it as their own; only you may
    delete or reshare it.

    `unreadable` lists recipients who cannot read all of the run's gene sets: they will be
    refused it, or see it with those gene sets left out. Its owner only (403); 409 if the run
    has not completed, its result is too large to share, or its gene sets are unknown; 404 for
    an unknown group or email.
    """
    return Response(
        object=_map_run_errors(
            lambda: run_service.share_run(
                open_cursor,
                user,
                run_id,
                body.group_ids,
                body.user_emails,
                link=body.link,
                replace_link=body.replace_link,
            )
        )
    )


@router.post("/shared-links/redeem")
def redeem_share_link(
    body: ShareLink,
    user: UserInternal = Security(deps.optional_full_user_released),
    open_cursor: deps.CursorFactory = Depends(deps.cursor_factory),
) -> Response:
    """Open a share link: you may read its run while the link lasts; returns its `run_id`.

    A link works only for a signed-in user (401 otherwise), and stops working for everyone
    who opened it when its owner turns it off or replaces it (404 then). The token is sent in
    the body, never in a URL, so it is not written to access logs.
    """
    return Response(
        object=_map_run_errors(lambda: run_service.redeem_link(open_cursor, user, body.token))
    )


@router.get("/{tool}")
def describe_tool(
    tool: Annotated[str, Path(description="Tool name, as listed by GET /tools.")],
    cursor: deps.Cursor = Depends(deps.cursor),
) -> Response:
    """One tool and the form fields it takes, from `odestatic.tool` and `tool_param`.

    `parameters` are its options under the names and types `POST /tools/{tool}` takes --
    each with a label, description, default, choices, widget and the legacy option it came
    from -- so a page can build the form from data. `unsupported_legacy_parameters` lists
    the legacy options v3 does not offer, with why. `thresholds` is the JSON Schema of the
    run threshold options every tool accepts in `parameters`. 404 for an unknown tool.

    Declared after the `/runs` routes, which `{tool}` would otherwise take.
    """
    try:
        return Response(object=tool_catalog.describe(cursor, tool))
    except tool_service.UnknownToolError as error:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(error)) from error


@router.post("/{tool}")
def run_tool(
    tool: Annotated[str, Path(description="Tool name, as listed by GET /tools.")],
    request: Annotated[ToolRunRequest, Body(description="Gene sets and tool options.")],
    http_response: HTTPResponse,
    user: UserInternal = Security(deps.optional_full_user_released),
    open_cursor: deps.CursorFactory = Depends(deps.cursor_factory),
) -> Response:
    """Run one tool over two or more gene sets.

    Responds 401 if the caller is not signed in -- for every registered tool, checked before
    whether the tool can run here; 404 for an unknown tool; 403 if any requested gene set is
    not readable; 409 for a tool that is registered but cannot run in this environment, with
    the reason, so the caller knows whether to wait for a deployment or fix the request; 422
    if the request does not suit the tool; 202 with a `run_id` if an AsyncTask run is still
    going after the wait; 502 if AsyncTask fails the run or cannot be reached.

    Only `UnknownToolError` becomes a 404, not any `LookupError`: an `IndexError` raised
    inside a tool is also a LookupError, and catching the base class reported a bug in the
    tool as a missing tool.
    """

    def run() -> Any:
        # Before the cursor: an anonymous or unknown-tool request must not lease a
        # connection just to be refused.
        tool_service.precheck_run(tool, user)
        with open_cursor() as cursor:
            prepared = tool_service.prepare_tool_run(
                cursor,
                tool_name=tool,
                geneset_ids=request.geneset_ids,
                user=user,
                parameters=request.parameters,
            )
        return tool_service.execute_tool_run(prepared)

    return _run_and_map(http_response, run)
