-- set_unmonitored_by_integration.sql
-- Bulk-marks all monitored repositories under an integration as unmonitored.
-- Called inside the disconnect transaction (Rules §4.7.1).
-- Returns count of affected rows for audit metadata.
--
-- Parameters:
--   $1  integration_id  uuid
--   $2  workspace_id    uuid

WITH updated AS (
  UPDATE repositories
  SET monitored       = false,
      unmonitored_at  = now(),
      updated_at      = now()
  WHERE integration_id = $1::uuid
    AND workspace_id   = $2::uuid
    AND monitored      = true
  RETURNING id
)
SELECT COUNT(*) AS affected_count FROM updated;
