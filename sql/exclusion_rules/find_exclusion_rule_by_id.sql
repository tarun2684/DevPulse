/* @name FindExclusionRuleById */
-- Fetches a single exclusion rule scoped to the workspace.
-- workspace_id scope guard prevents cross-workspace access.
--
-- Parameters:
--   $1  rule_id       UUID
--   $2  workspace_id  UUID
SELECT
  id, workspace_id, repository_id, type, value, description, created_by, created_at
FROM exclusion_rules
WHERE id           = $1::uuid
  AND workspace_id = $2::uuid;
