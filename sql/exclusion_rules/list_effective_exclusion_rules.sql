/* @name ListEffectiveExclusionRules */
-- Returns all exclusion rules that apply to a specific repository.
-- "Effective" = global rules (repository_id IS NULL) UNION per-repo rules
-- for this repository.  This is the query the normalization worker uses to
-- load the ruleset before processing a commit batch.
--
-- Uses a single scan with an OR predicate (no UNION) so Postgres can use
-- the workspace_type_idx and the repository_idx in a bitmap OR plan.
--
-- Parameters:
--   $1  workspace_id   UUID
--   $2  repository_id  UUID  (the repository being processed)
SELECT
  id,
  workspace_id,
  repository_id,
  type,
  value,
  description,
  created_by,
  created_at
FROM exclusion_rules
WHERE workspace_id = $1::uuid
  AND (repository_id IS NULL OR repository_id = $2::uuid)
ORDER BY type, created_at ASC;
