-- Module 8.3 — PR Anomalies (PRD §8.3, Plan Phase 9)
--
-- Widens anomalies.subject_type to include 'pull_request' — all per-PR
-- anomaly types (pr_stale, pr_complex, pr_merged_without_review,
-- pr_closed_no_merge) use subject_type='pull_request', subject_id=pr_id.
-- pr_merge_conflict_detected remains subject_type='project' (project-level
-- flag per PRD §8.3 — it does not name a developer or a specific PR).
--
-- Postgres has no ALTER CONSTRAINT for CHECK — the constraint must be
-- dropped and recreated (Rules §6.5/§6.6 expand/contract does not apply
-- here since this is purely additive to a closed-set CHECK, not a
-- destructive column/table change; both up and down are non-destructive
-- and instantaneous, no backfill required).
--
-- Down: 0050_anomalies_pull_request_subject.down.sql

ALTER TABLE anomalies DROP CONSTRAINT anomalies_subject_type_check;

ALTER TABLE anomalies ADD CONSTRAINT anomalies_subject_type_check
  CHECK (subject_type IN ('developer', 'project', 'workspace', 'pull_request'));

COMMENT ON COLUMN anomalies.subject_id IS
  'Polymorphic — membership_id (developer), project_id (project), workspace_id (workspace), or pr_id (pull_request). No FK by design (see migration 0045 header comment).';
