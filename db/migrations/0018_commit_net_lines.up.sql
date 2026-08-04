-- Module 3.1 — Commit-Level Metrics
-- Adds net_lines_changed as a stored generated column on commits.
--
-- PRD §3.1 lists "lines added, lines removed, net lines changed" as three
-- distinct persisted metrics. lines_added/lines_removed already exist
-- (migration 0013). net_lines_changed is derived but explicitly called out
-- as a metric to compute and persist — Rules §10.3 (pre-compute heavy
-- aggregates, don't recompute from raw at request time) favours storing it
-- as a generated column so every downstream query (dashboards, reports,
-- exports) reads a single indexed value instead of repeating the arithmetic.
--
-- Expand-only: adding a generated column to an existing table backfills
-- automatically from existing lines_added/lines_removed values; no
-- application code references it yet, so this is safe to ship alone.

ALTER TABLE commits
  ADD COLUMN net_lines_changed INT
    GENERATED ALWAYS AS (lines_added - lines_removed) STORED;

-- Supports range queries / sort-by-impact on commit listings
-- (e.g. "largest net change this week" in dashboards and exports).
-- Plain CREATE INDEX (not CONCURRENTLY) to match this repo's transactional
-- migration convention (see 0013) — run during a low-traffic window if
-- the commits table is already large in production.
CREATE INDEX commits_workspace_net_lines_idx
  ON commits (workspace_id, net_lines_changed);
