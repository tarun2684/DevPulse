/* @name InsertProjectMember */
-- Assigns a workspace member to a project.
-- The PK (project_id, membership_id) prevents duplicate assignments;
-- a Postgres 23505 error is caught and mapped to PROJECT_MEMBER_ALREADY_EXISTS.
-- Called inside a transaction alongside audit_log.
--
-- Parameters:
--   $1  project_id    UUID
--   $2  membership_id UUID
--   $3  added_by      UUID  (acting user's ID)
INSERT INTO project_members (project_id, membership_id, added_by)
VALUES ($1::uuid, $2::uuid, $3::uuid)
RETURNING project_id, membership_id, added_by, added_at;
