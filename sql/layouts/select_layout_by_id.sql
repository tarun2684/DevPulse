/* @name SelectLayoutById */
/*
 * select_layout_by_id.sql
 * Fetches a single layout by primary key and workspace (ownership check).
 *
 * @param $1::uuid  id
 * @param $2::uuid  workspace_id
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
WHERE id           = $1::uuid
  AND workspace_id = $2::uuid;
