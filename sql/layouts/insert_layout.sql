/* @name InsertLayout */
/*
 * insert_layout.sql
 * Inserts a new saved_layouts row. Returns the created row.
 *
 * @param $1::uuid   id            (caller generates via crypto.randomUUID())
 * @param $2::uuid   workspace_id
 * @param $3::uuid   user_id
 * @param $4::text   name
 * @param $5::jsonb  config
 * @param $6::bool   is_default
 */
INSERT INTO saved_layouts (id, workspace_id, user_id, name, config, is_default)
VALUES ($1::uuid, $2::uuid, $3::uuid, $4::text, $5::jsonb, $6::bool)
RETURNING
  id,
  workspace_id,
  user_id,
  name,
  config,
  is_default,
  created_at,
  updated_at;
