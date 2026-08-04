/* @name DeleteLayout */
/*
 * delete_layout.sql
 * Deletes a layout by id within a workspace. Returns the deleted row's id
 * so the caller can confirm deletion occurred (0 rows = not found).
 *
 * @param $1::uuid  id
 * @param $2::uuid  workspace_id
 */
DELETE FROM saved_layouts
WHERE id           = $1::uuid
  AND workspace_id = $2::uuid
RETURNING id;
