------------------------------------------------------------------------------------------------------------------------
-- G3-845 / GWC-55: share an analysis result with groups, named users, or by link
------------------------------------------------------------------------------------------------------------------------
--
-- v3 tool runs live on AsyncTask, which lets only a run's owner read it: its GET /runs/{id} and
-- /runs/{id}/results answer 403 when `run.owner_id != user.id`, with no admin or service
-- exception (asynctask src/asynctask/services/runs.py, get_run). The API calls AsyncTask with the
-- caller's own token, so it cannot read a run for anyone but its owner.
--
-- So sharing keeps a copy. When the owner shares a completed run, the API reads its result and
-- recorded request from AsyncTask *as the owner* and stores them here, with whom it is shared.
-- A recipient reads the copy. A completed run's result never changes, so the copy stays
-- faithful. This is the one exception to "v3 keeps no run table" (roadmap section 4,
-- guardrail 1): only shared runs have a row, and only while they are shared.
--
-- A row exists while the run is shared with anyone. Making it private, deleting the run through
-- the API, or the run's expiry under TOOL_RUN_RETENTION_DAYS deletes the row, and with it every
-- share (ON DELETE CASCADE). Deleting a user or a group removes their shares the same way.
--
-- Gene-set access is still checked per reader, on every read: `geneset_ids` is what the API
-- checks the reader against (production.geneset_is_readable2's rule), as for the owner.
--
-- Share links: `link_token_hash` is the SHA-256 (hex) of a random token the owner is shown
-- once; the token itself is never stored. A signed-in user who opens the link is recorded in
-- tool_run_link_reader against the hash they redeemed, and is admitted only while that hash is
-- still the row's: turning the link off (NULL) or replacing it shuts every earlier reader out.
--
-- Where this lives (roadmap section 4, guardrails 2 and 3): these are the first objects only v3
-- uses, so they go in their own schema, `v3`, not in `production`, and this file starts v3's own
-- migration series under db/v3/ rather than taking a number in legacy's (legacy/migration, which
-- the standalone repos apply to sqa/stage/prod). They reference production.usr and production.grp,
-- which legacy owns, and change nothing in them.
--
-- Run it as the role the API connects as (dev: geneweaver-dev), so that role owns the schema and
-- its tables. Run as another role, grant the API's role USAGE on schema v3 and SELECT, INSERT,
-- UPDATE, DELETE on these four tables.
--
-- New schema and tables only; nothing existing is changed. Idempotent? No -- run once.
-- Reversible? Yes:
--   DROP TABLE v3.tool_run_link_reader, v3.tool_run_share_usr,
--              v3.tool_run_share_grp, v3.tool_run_share;
-- (and DROP SCHEMA v3 if nothing else is in it), which only unshares every analysis: the runs
-- themselves are on AsyncTask, untouched.

BEGIN;

CREATE SCHEMA IF NOT EXISTS v3;
COMMENT ON SCHEMA v3 IS 'Objects only the v3 API uses (roadmap section 4, guardrail 2). Migrations: db/v3/.';

CREATE TABLE v3.tool_run_share (
    -- AsyncTask's run id, and the workflow id that makes it unique across AsyncTask resets.
    run_id          bigint PRIMARY KEY,
    workflow_id     text NOT NULL,
    -- The run's owner, who shared it (a GeneWeaver user id).
    usr_id          integer NOT NULL REFERENCES production.usr (usr_id) ON DELETE CASCADE,
    tool            text NOT NULL,
    name            text,
    -- The gene sets every reader must be able to read: the run's envelope's and record's.
    geneset_ids     integer[] NOT NULL,
    -- The run's recorded request, for a recipient's rerun; NULL if it recorded none.
    request         jsonb,
    -- The tool's output, as AsyncTask stored it when the run completed.
    result          jsonb NOT NULL,
    run_created     timestamptz,
    link_token_hash text UNIQUE CHECK (link_token_hash ~ '^[0-9a-f]{64}$'),
    shared_at       timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX tool_run_share_usr_id_idx ON v3.tool_run_share (usr_id);

CREATE TABLE v3.tool_run_share_grp (
    run_id bigint  NOT NULL REFERENCES v3.tool_run_share (run_id) ON DELETE CASCADE,
    grp_id integer NOT NULL REFERENCES production.grp (grp_id) ON DELETE CASCADE,
    PRIMARY KEY (run_id, grp_id)
);

CREATE INDEX tool_run_share_grp_grp_id_idx ON v3.tool_run_share_grp (grp_id);

CREATE TABLE v3.tool_run_share_usr (
    run_id bigint  NOT NULL REFERENCES v3.tool_run_share (run_id) ON DELETE CASCADE,
    usr_id integer NOT NULL REFERENCES production.usr (usr_id) ON DELETE CASCADE,
    PRIMARY KEY (run_id, usr_id)
);

CREATE INDEX tool_run_share_usr_usr_id_idx ON v3.tool_run_share_usr (usr_id);

CREATE TABLE v3.tool_run_link_reader (
    run_id          bigint  NOT NULL REFERENCES v3.tool_run_share (run_id) ON DELETE CASCADE,
    usr_id          integer NOT NULL REFERENCES production.usr (usr_id) ON DELETE CASCADE,
    -- The link the reader opened; they are admitted only while it is still the run's link.
    token_hash      text    NOT NULL,
    redeemed_at     timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (run_id, usr_id)
);

-- The primary key leads with run_id, so without this a user deleted from production.usr would
-- scan the whole table to cascade.
CREATE INDEX tool_run_link_reader_usr_id_idx ON v3.tool_run_link_reader (usr_id);

COMMIT;
