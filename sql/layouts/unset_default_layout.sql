/* @name UnsetDefaultLayout */
/*
 * unset_default_layout.sql
 * Clears is_default for ALL layouts owned by a user in a workspace.
 * Run inside the same transaction as set_default_layout.sql to maintain
 * the at-most-one-default invariant enforced by the partial unique index.
 *
 * @param $1::uuid  workspace_id
 * @param $2::uuid  user_id
 */
UPDATE saved_layouts
SET
  is_default = false,
  updated_at = now()
WHERE workspace_id = $1::uuid
  AND user_id      = $2::uuid
  AND is_default   = true;
