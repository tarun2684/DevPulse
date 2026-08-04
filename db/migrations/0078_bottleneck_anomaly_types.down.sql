-- Revert: restore the original 14-value type CHECK (migration 0045 values).
-- Data rows with the three new types must be deleted first, or the
-- constraint re-add will fail — handle in your rollback runbook.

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
    'project_contributor_drop'
  ));
