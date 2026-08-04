-- Module 15.3 — Bottleneck Detection: extend anomalies.type CHECK constraint
--
-- Adds three new anomaly type values to the existing CHECK list on
-- anomalies.type (migration 0045). PostgreSQL requires DROP + re-add to
-- extend a named CHECK constraint.
--
-- New types:
--   workflow_stuck_prs               — workspace-subject; fires when >= 50%
--                                      of open PRs have been open > 72 h.
--   review_bottleneck                — developer-subject (the bottleneck
--                                      reviewer's membership_id); fires when
--                                      one reviewer handles >= 60% of PRs
--                                      reviewed in the trailing 7 days.
--   critical_project_single_contributor — project-subject; fires when one
--                                      contributor accounts for >= 80% of
--                                      commits in the trailing 7 days AND the
--                                      project has <= 2 distinct contributors.
--
-- The partial unique index `anomalies_open_dedup_uidx` (migration 0049)
-- already covers all three new types — no index changes required.
--
-- Down: 0078_bottleneck_anomaly_types.down.sql

ALTER TABLE anomalies
  DROP CONSTRAINT IF EXISTS anomalies_type_check;

ALTER TABLE anomalies
  ADD CONSTRAINT anomalies_type_check CHECK (type IN (
    'inactivity',
    'force_push',
    'large_diff',
    'outside_hours',
    'file_deletion_spike',
    'revert_commit',
    'pr_stale',
    'pr_complex',
    'pr_merged_without_review',
    'pr_closed_no_merge',
    'pr_merge_conflict_detected',
    'project_inactivity',
    'project_concentration_risk',
    'project_contributor_drop',
    'workflow_stuck_prs',
    'review_bottleneck',
    'critical_project_single_contributor'
  ));
