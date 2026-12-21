------------------------------------------------------------------------------------------------------------------------
-- G3-835: the API's keyword search matched a gene only where it passed the uploader's threshold
------------------------------------------------------------------------------------------------------------------------
--
-- REPLACES MIGRATION 116's DEFINITION OF production.geneset_search. Migration 116 is applied in
-- every environment and is left as it is. Its geneset and publication tsvector columns and triggers
-- are untouched. Only the materialized view is rebuilt here, with one change.
--
-- THE CHANGE: geneset_gene_query no longer filters on gsv_in_threshold. 116 had
--     WHERE gs.gs_status <> 'deleted' AND gsv_in_threshold AND ode_pref
-- and this file has
--     WHERE gs.gs_status <> 'deleted' AND ode_pref
-- Every other column, join and expression is 116's, with the tables schema-qualified as the
-- live view resolves them (production, extsrc, odestatic).
--
-- WHY. `GET /api/genesets/search?search_text=...` matches `_combined_tsvector`, which includes each
-- gene set's preferred gene symbols. Only genes inside the uploader's stored threshold were
-- included, so typing "Drd2" found the gene sets where Drd2 passes that threshold and silently
-- missed the ones that hold it below it. The gene filter (Filters > Genes, G3-764) finds every gene
-- set that contains the gene, so the two disagreed on the same gene with nothing to say why.
--
-- Curation decided on 2026-10-16 (Tessa, Heidi; docs/tools/TOOL_GENE_SCORE_THRESHOLD.md): "Gene
-- sets won't be inherently thresholded anymore. They can be thresholded for analysis by whoever is
-- running the analysis, but otherwise exist as the full set of genes and scores." A search index
-- that holds only the in-threshold genes applies the uploader's threshold for the person
-- searching. This file indexes the full set of genes instead. Whoever wants a cutoff sets it on the
-- gene filter.
--
-- The other option in G3-835, indexing no genes and leaving genes to the gene filter, is a further
-- product change that curation has not asked for. It is not done here.
--
-- WHAT CHANGES FOR USERS. A gene typed as a keyword now finds every gene set holding it as a
-- preferred symbol. When no cutoffs are set, the keyword and the gene filter now agree on the
-- gene's own gene sets. The keyword search still differs from the gene filter: it matches only
-- preferred symbols, and it does no homology. Results only grow. No gene set that matched before
-- stops matching, because the indexed text gains genes and loses nothing. The API builds every
-- keyword query with plainto_tsquery, ANDed and ORed, with no phrase, negation or ranking
-- (packages/db/src/geneweaver/db/query/search/utils.py), so extra lexemes can only add matches.
--
-- MEASURED on dev, 2026-12-08 (read-only). Gene sets holding the gene, inside the uploader's
-- threshold vs at all, which is what a keyword search returns before vs after:
--
--     Drd2   5,332 -> 5,497   (+165)        App    6,635 -> 6,960   (+325)
--     Tp53   8,053 -> 8,155   (+102)        Gapdh  3,306 -> 3,514   (+208)
--     Bdnf   6,590 -> 6,825   (+235)        Snca   5,413 -> 5,621   (+208)
--
-- SIZE AND THE TSVECTOR LIMIT. A tsvector's lexeme text must stay under 1 MB, or to_tsvector raises
-- and the whole REFRESH fails. The largest gene set on dev, GS407413 (80,645 preferred genes), gives
-- 672,638 characters of gene text: a 1,304,614-byte tsvector, whose lexeme text is under the limit.
-- GS407301 (74,778 genes, of which 1,064 in threshold) goes from a small tsvector to 1,203,064 bytes.
-- A gene set would need roughly 125,000 distinct preferred symbols to reach the limit, more than any
-- one species has.
--
-- WHOLE-VIEW COST, measured on dev 2026-12-08 by building only the gene half of the view (the
-- gene CTE and its tsvectors), read-only, without writing anything:
--
--                              gene sets with genes   gene tsvector bytes   build time
--     in threshold (116)              190,865               935 MB             359 s
--     every gene (this file)          192,288             1,028 MB             418 s
--
-- So the gene text grows by about 10% and its build by about 60 s (16%). 1,423 gene sets had no
-- gene inside the uploader's threshold and so no genes in the index at all; they now have them.
-- The full nightly refresh measured 527 s on dev under 116 (migration 121), so expect about 10
-- minutes. That is well inside the refresh job's 55-minute statement_timeout and its 3,600 s pod
-- deadline (legacy/deploy/k8s/base/search-view-refresh-cronjob.yaml). These timings come from the
-- dev/sqa Cloud SQL instance, which the two environments share, so expect some variation.
--
-- THE LIVE VIEWS ARE NOT ALL 116's, measured 2026-12-08:
--
--   dev  has an extra text column, _search_text (the same concatenation, untokenised), that no
--        migration creates and nothing in this repository reads. It is about half of dev's 2,591 MB
--        (sqa's view is 1,222 MB). This file follows 116 and sqa, so dev loses that column.
--   sqa  matches 116 exactly.
--   both carry geneset_search_unique_idx (unique, gs_id) and geneset_search_idx (GIN). The
--        rebuilt view gets both, under the same names, so the nightly refresh job (121,
--        jobs/refresh_search_view.py) finds its unique index as before.
--   stage, prod: not measured (no database access from here). Check pg_get_viewdef before applying.
--
------------------------------------------------------------------------------------------------------------------------
-- SCOPE  -- read before running
------------------------------------------------------------------------------------------------------------------------
--
-- DOES: build the new view beside the live one, index it, check it, then swap the two in one
-- short transaction that a failed check aborts. Search keeps answering from the old view while the new one builds.
--
-- DOES NOT: write any gene set, gene, threshold, flag or membership. gsv_in_threshold is read by
-- nothing here and changes nowhere. The view is derived data, rebuilt from its sources, so no audit
-- table is needed.
--
-- Run it as the environment's application role (geneweaver-dev, geneweaver-sqa, ...), which owns the
-- live view. The rebuilt view must keep that owner so the nightly refresh job can refresh it.
--
-- Apply plainly, NOT with --single-transaction (step 1 is long and runs outside the swap):
--     psql -v ON_ERROR_STOP=1 -f 122-geneset-search-index-every-gene.sql
--
-- Do not run it while the nightly refresh CronJob is running. Its schedule is in
-- legacy/deploy/k8s/base/search-view-refresh-cronjob.yaml. The swap waits for the refresh's lock.
--
-- Cost: step 1 has the same cost as a full refresh, plus the extra genes (see the numbers above).
-- It reads extsrc.geneset_value (~35M rows) and needs room for a second copy of the view
-- until step 3 drops the old one. Step 3 takes an ACCESS EXCLUSIVE lock on the view for as long as
-- a DROP and three RENAMEs take, which is well under a second. Searches during that moment wait for
-- it, then read the new view.
--
-- Idempotent? Step 1 drops any leftover production.geneset_search_g3835 from an interrupted run
-- first, so the file can be rerun from the top. After a completed run, rerunning rebuilds the same
-- view again.
--
-- Rollback: see the end of this file.

-- 0) Before, for the record.
SELECT count(*) AS rows_before, pg_size_pretty(pg_total_relation_size('production.geneset_search')) AS size_before
FROM production.geneset_search;

-- 1) Build the replacement beside the live view. The live view is not locked.
DROP MATERIALIZED VIEW IF EXISTS production.geneset_search_g3835;

CREATE MATERIALIZED VIEW production.geneset_search_g3835 AS
WITH geneset_query AS (
    SELECT gs.gs_id, 'GS'||gs.gs_id AS gsid_prefixed,
           gs.gs_name AS name,
           gs.gs_description AS description,
           gs.gs_abbreviation AS label,
           gs.usr_id,
           gs.gs_count,
           gs.gs_threshold_type,
           gs.gs_gene_id_type,
           p.pub_id,
           p.pub_pubmed,
           p.pub_authors,
           p.pub_title,
           p.pub_abstract,
           p.pub_journal,
           sp.sp_name AS species,
           sp.sp_taxid AS taxid,
           COALESCE(gs.cur_id, 0) AS cur_id,
           COALESCE(gs.sp_id, 0) AS sp_id,
           COALESCE(gs.gs_attribution, 0) AS attribution,
           CASE
               WHEN gs.gs_status='provisional' THEN 1
               WHEN gs.gs_status LIKE 'deprecated%' THEN 2
               ELSE 0
               END AS gs_status,
           CASE
               WHEN gs.sp_id=1 THEN 'mouse'
               WHEN gs.sp_id=2 THEN 'human'
               WHEN gs.sp_id=3 THEN 'rat'
               WHEN gs.sp_id=4 THEN 'zebrafish'
               WHEN gs.sp_id=5 THEN 'fly'
               WHEN gs.sp_id=6 THEN 'monkey'
               WHEN gs.sp_id=8 THEN 'c. elegans'
               WHEN gs.sp_id=9 THEN 'yeast'
               END AS common_name,
           CASE
               WHEN gs.gs_threshold_type=1 THEN 'p-value'
               WHEN gs.gs_threshold_type=2 THEN 'q-value'
               WHEN gs.gs_threshold_type=3 THEN 'binary'
               WHEN gs.gs_threshold_type=4 THEN 'correlation'
               WHEN gs.gs_threshold_type=5 THEN 'effect'
               END AS threshold_name,
           -- Kept as 116 wrote it: it reads gs_threshold_type, not gs_gene_id_type, so it is
           -- always NULL. Fixing it would add words to every gene set's index, which is a separate
           -- change.
           CASE
               WHEN gs.gs_threshold_type=-1 THEN 'Entrez'
               WHEN gs.gs_threshold_type=-2 THEN 'Ensemble Gene'
               WHEN gs.gs_threshold_type=-3 THEN 'Ensemble Protein'
               WHEN gs.gs_threshold_type=-4 THEN 'Ensemble Transcript'
               WHEN gs.gs_threshold_type=-5 THEN 'Unigene'
               WHEN gs.gs_threshold_type=-7 THEN 'Gene Symbol'
               WHEN gs.gs_threshold_type=-8 THEN 'Unannotated'
               WHEN gs.gs_threshold_type=-10 THEN 'MGI'
               WHEN gs.gs_threshold_type=-11 THEN 'HGNC'
               WHEN gs.gs_threshold_type=-12 THEN 'RGD'
               WHEN gs.gs_threshold_type=-13 THEN 'ZFIN'
               WHEN gs.gs_threshold_type=-14 THEN 'FlyBase'
               WHEN gs.gs_threshold_type=-15 THEN 'Wormbase'
               WHEN gs.gs_threshold_type=-16 THEN 'SGD'
               WHEN gs.gs_threshold_type=-17 THEN 'miRBase'
               WHEN gs.gs_threshold_type=-20 THEN 'CGNC'
               END AS gene_id_type_name
    FROM production.geneset gs
             LEFT OUTER JOIN production.publication p USING(pub_id)
             LEFT OUTER JOIN odestatic.species sp USING(sp_id)
    WHERE gs.gs_status<>'deleted'
), geneset_gene_query AS (
    -- G3-835: every preferred gene symbol in the gene set, whatever its score. 116 also required
    -- gsv_in_threshold here, which applied the uploader's threshold to keyword search.
    SELECT gs.gs_id, STRING_AGG(ode_ref_id, ' ') AS genes
    FROM production.geneset gs
             JOIN extsrc.geneset_value USING(gs_id)
             JOIN extsrc.gene USING(ode_gene_id)
             JOIN extsrc.gene_info USING(ode_gene_id)
    WHERE gs.gs_status <> 'deleted' AND ode_pref
    GROUP BY gs.gs_id
), geneset_ontology_query AS (
    SELECT gso.gs_id, STRING_AGG(o.ont_ref_id || ' ' || o.ont_name || ' ' || o.ont_description, ' ') AS ontologies
    FROM extsrc.ontology o
             JOIN extsrc.geneset_ontology gso ON gso.ont_id = o.ont_id
             JOIN production.geneset gs ON gs.gs_id = gso.gs_id
    WHERE gso.gso_ref_type != 'Blacklist' AND gs.gs_status <> 'deleted'
    GROUP BY gso.gs_id
)
SELECT gq.gs_id,
       gq.usr_id,
       gq.gs_count,
       gq.pub_id,
       gq.pub_pubmed,
       gq.taxid,
       gq.cur_id,
       gq.sp_id,
       gq.gs_status,
       to_tsvector('english',
                   COALESCE(gq.gs_id::text, '') || ' ' || COALESCE(gq.gsid_prefixed, '') || ' ' ||
                   COALESCE(gq.name, '') || ' ' || COALESCE(gq.description, '') || ' ' ||
                   COALESCE(gq.threshold_name, '') || ' ' || COALESCE(gq.gene_id_type_name, '') || ' ' ||
                   COALESCE(gq.label, '') || ' ' || COALESCE(gq.pub_id::text, '') || ' ' ||
                   COALESCE(gq.pub_pubmed, '') || ' ' || COALESCE(gq.pub_authors, '') || ' ' ||
                   COALESCE(gq.pub_title, '') || ' ' || COALESCE(gq.pub_abstract, '') || ' ' ||
                   COALESCE(gq.pub_journal, '') || ' ' || COALESCE(gq.species, '') || ' ' ||
                   COALESCE(gq.taxid::text, '') || ' ' || COALESCE(gq.common_name, '') || ' ' ||
                   COALESCE(ggq.genes, '') || ' ' || COALESCE(goq.ontologies, '')
       ) AS _combined_tsvector
FROM geneset_query gq
         LEFT JOIN geneset_gene_query ggq ON gq.gs_id = ggq.gs_id
         LEFT JOIN geneset_ontology_query goq ON gq.gs_id = goq.gs_id;

-- The unique index is what REFRESH ... CONCURRENTLY needs (121). The GIN index is what the API's
-- full-text predicate uses (116).
CREATE UNIQUE INDEX geneset_search_g3835_unique_idx ON production.geneset_search_g3835 (gs_id);
CREATE INDEX geneset_search_g3835_idx ON production.geneset_search_g3835 USING gin (_combined_tsvector);

-- 2) Verify the replacement, then 3) swap, in one transaction. The checks run first and RAISE on
--    failure, before the DROP takes any lock, so a failed check leaves the live view untouched and
--    serving. Because they sit inside the transaction, a failure aborts the swap whether or not psql
--    was given ON_ERROR_STOP: every later statement fails, and COMMIT rolls back. To undo step 1
--    after a failure, `DROP MATERIALIZED VIEW production.geneset_search_g3835;`.
--
--    a) One row per non-deleted gene set, the same as the live tables. A gene set created or
--       deleted while step 1 ran also makes the counts differ; rerun the file from the top.
--    b) A gene outside its gene set's threshold is now found by keyword. Skipped on a database
--       with no out-of-threshold genes. Run against the live view on dev before this change,
--       2026-12-08, the same probe returned (746, 'C1qb', false): GS746 holds C1qb outside its
--       threshold, and the keyword "C1qb" did not find it.
BEGIN;

DO $$
DECLARE
    new_rows      bigint;
    live_genesets bigint;
    probe_gs_id   bigint;
    probe_gene    text;
    probe_found   boolean;
BEGIN
    SELECT count(*) INTO new_rows FROM production.geneset_search_g3835;
    SELECT count(*) INTO live_genesets FROM production.geneset WHERE gs_status <> 'deleted';
    RAISE NOTICE 'G3-835 check a: % rows in the new view, % non-deleted gene sets', new_rows, live_genesets;
    IF new_rows <> live_genesets THEN
        RAISE EXCEPTION 'G3-835 check a failed: the new view has % rows but there are % non-deleted gene sets; the live view is unchanged',
            new_rows, live_genesets;
    END IF;

    SELECT gsv.gs_id, g.ode_ref_id INTO probe_gs_id, probe_gene
    FROM extsrc.geneset_value gsv
             JOIN extsrc.gene g USING (ode_gene_id)
             JOIN extsrc.gene_info USING (ode_gene_id)
             JOIN production.geneset gs USING (gs_id)
    WHERE NOT gsv.gsv_in_threshold AND g.ode_pref AND gs.gs_status <> 'deleted'
      AND g.ode_ref_id ~ '^[A-Za-z][A-Za-z0-9]{2,}$'
    LIMIT 1;

    IF probe_gs_id IS NULL THEN
        RAISE NOTICE 'G3-835 check b: skipped, no out-of-threshold preferred gene to probe';
    ELSE
        SELECT EXISTS (SELECT 1 FROM production.geneset_search_g3835 s
                       WHERE s.gs_id = probe_gs_id
                         AND s._combined_tsvector @@ plainto_tsquery('english', probe_gene))
        INTO probe_found;
        RAISE NOTICE 'G3-835 check b: GS% holds % outside its threshold; keyword finds it: %',
            probe_gs_id, probe_gene, probe_found;
        IF NOT probe_found THEN
            RAISE EXCEPTION 'G3-835 check b failed: keyword % does not find GS% in the new view; the live view is unchanged',
                probe_gene, probe_gs_id;
        END IF;
    END IF;
END
$$;

-- 3) Swap. Searches see either the old view or the new one.
DROP MATERIALIZED VIEW production.geneset_search;
ALTER MATERIALIZED VIEW production.geneset_search_g3835 RENAME TO geneset_search;
ALTER INDEX production.geneset_search_g3835_unique_idx RENAME TO geneset_search_unique_idx;
ALTER INDEX production.geneset_search_g3835_idx RENAME TO geneset_search_idx;
COMMIT;

ANALYZE production.geneset_search;

-- 4) After. The row count can differ from rows_before by gene sets created or deleted since the
--    last nightly refresh. That is the view catching up, not this change.
SELECT count(*) AS rows_after, pg_size_pretty(pg_total_relation_size('production.geneset_search')) AS size_after
FROM production.geneset_search;

SELECT i.relname AS index_name, x.indisunique
FROM pg_index x
         JOIN pg_class i ON i.oid = x.indexrelid
WHERE x.indrelid = 'production.geneset_search'::regclass;

------------------------------------------------------------------------------------------------------------------------
-- Rollback
------------------------------------------------------------------------------------------------------------------------
-- Rebuild the view as 116 defined it: run this file again with `AND gsv_in_threshold` added back to
-- geneset_gene_query's WHERE clause. That restores 116's behaviour. It does not restore dev's
-- out-of-band _search_text column.
