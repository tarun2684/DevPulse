/* @name UpdateLayout */
/*
 * update_layout.sql
 * Updates mutable fields of a saved layout. Returns the updated row.
 * Caller passes NULL for fields that should not change (COALESCE pattern).
 *
 * @param $1::uuid        id
 * @param $2::uuid        workspace_id
 * @param $3::text        name       (NULL = no change)
 * @param $4::jsonb       config     (NULL = no change)
 */
UPDATE saved_layouts
SET
  name       = COALESCE($3::text,  name),
  config     = COALESCE($4::jsonb, config),
  updated_at = now()
WHERE id           = $1::uuid
  AND workspace_id = $2::uuid
RETURNING
  id,
  workspace_id,
  user_id,
  name,
  config,
  is_default,
  created_at,
  updated_at;
