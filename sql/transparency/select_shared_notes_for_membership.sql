-- Returns all notes the developer has shared with the manager.
-- Used by Module 5.2 manager digest to render "developer notes" in the
-- per-member section.
-- $1 membership_id   uuid
SELECT
  fn.id,
  fn.membership_id,
  fn.insight_id,
  fn.anomaly_id,
  fn.body,
  fn.shared_with_manager,
  fn.created_at,
  fn.updated_at
FROM   flag_notes fn
WHERE  fn.membership_id     = $1::uuid
  AND  fn.shared_with_manager = TRUE
  AND  fn.deleted_at          IS NULL
ORDER  BY fn.updated_at DESC
