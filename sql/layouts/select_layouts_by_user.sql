/* @name SelectLayoutsByUser */
/*
 * select_layouts_by_user.sql
 * Returns all saved layouts for a user in a workspace, ordered by
 * default-first then created_at DESC.
 *
 * @param $1::uuid  workspace_id
 * @param $2::uuid  user_id
 */
SELECT
  id,
  workspace_id,
  user_id,
  name,
  config,
  is_default,
  created_at,
  updated_at
FROM saved_layouts
WHERE workspace_id = $1::uuid
  AND user_id      = $2::uuid
ORDER BY is_default DESC, created_at DESC;
