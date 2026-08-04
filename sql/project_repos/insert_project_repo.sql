/* @name InsertProjectRepo */
-- Assigns a repository to a project.
-- The PK (project_id, repository_id) prevents duplicate assignments;
-- a Postgres 23505 error is caught and mapped to PROJECT_REPO_ALREADY_EXISTS.
-- Called inside a transaction alongside audit_log.
--
-- Parameters:
--   $1  project_id     UUID
--   $2  repository_id  UUID
--   $3  added_by       UUID
INSERT INTO project_repos (project_id, repository_id, added_by)
VALUES ($1::uuid, $2::uuid, $3::uuid)
RETURNING project_id, repository_id, added_by, added_at;
