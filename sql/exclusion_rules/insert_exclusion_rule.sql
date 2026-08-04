/* @name InsertExclusionRule */
-- Creates a new exclusion rule (global or per-repository).
-- The uniqueness constraints on min_lines rules are enforced by the DB;
-- a Postgres 23505 error is caught and mapped to EXCLUSION_RULE_CONFLICT.
-- Called inside a transaction alongside the audit_log write.
--
-- Parameters:
--   $1  workspace_id   UUID
--   $2  repository_id  UUID | NULL  (NULL = global scope)
--   $3  type           TEXT  ('path' | 'extension' | 'min_lines')
--   $4  value          TEXT
--   $5  description    TEXT | NULL
--   $6  created_by     UUID
INSERT INTO exclusion_rules (workspace_id, repository_id, type, value, description, created_by)
VALUES ($1::uuid, $2::uuid, $3::text, $4::text, $5::text, $6::uuid)
RETURNING id, workspace_id, repository_id, type, value, description, created_by, created_at;
