/* @name DeleteExclusionRule */
-- Removes an exclusion rule.
-- workspace_id scope guard prevents cross-workspace deletion.
-- Returns the deleted row for the audit_log entry.
-- Called inside a transaction alongside the audit_log write.
--
-- Parameters:
--   $1  rule_id       UUID
--   $2  workspace_id  UUID
DELETE FROM exclusion_rules
WHERE id           = $1::uuid
  AND workspace_id = $2::uuid
RETURNING id, workspace_id, repository_id, type, value, description, created_by, created_at;
