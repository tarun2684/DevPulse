/* @name SetDefaultLayout */
/*
 * set_default_layout.sql
 * Sets is_default = true on a specific layout. MUST be run after
 * unset_default_layout.sql in the same transaction to maintain the
 * at-most-one-default invariant (partial unique index on saved_layouts).
 *
 * @param $1::uuid  id
 * @param $2::uuid  workspace_id
 * @param $3::uuid  user_id       (ownership check)
 */
UPDATE saved_layouts
SET
  is_default = true,
  updated_at = now()
WHERE id           = $1::uuid
  AND workspace_id = $2::uuid
  AND user_id      = $3::uuid
RETURNING
  id,
  workspace_id,
  user_id,
  name,
  config,
  is_default,
  created_at,
  updated_at;
