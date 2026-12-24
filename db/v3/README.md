# v3 database migrations

Migrations for objects only the v3 API (`src/geneweaver/api`) uses. They live in the `v3`
schema and are numbered in their own series, separate from legacy's `legacy/migration`
(roadmap `docs/v3/V3_ROADMAP_AND_GAP.md`, section 4, guardrails 2 and 3).

- Number each file `NNN-short-name.sql`, in order, and never edit one an environment has
  already applied: add the next number (see `CLAUDE.md`).
- Run each as the role the API connects as, or grant that role what the file's header says.
- **No release workflow applies them.** `release.yml` builds and deploys the API image only, as
  legacy's migrations are applied by hand too. Apply each one per environment with
  `psql -v ON_ERROR_STOP=1 -f <file>`, ideally before the API that needs it reaches that
  environment.
- Code that needs a v3 table should keep working without it, so a release that reaches an
  environment first does no harm (see `run_sharing.ready`).

| File | What it adds | Ticket |
|---|---|---|
| `001-tool-run-sharing.sql` | `v3.tool_run_share` and its group, user and link-reader tables: sharing an analysis result | G3-845 |
