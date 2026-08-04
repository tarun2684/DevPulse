-- find_commit_in_workspace.sql
-- Validates that a commit exists within the given workspace before allowing
-- a kudos to be sent for it.  Returns the commit id if found.
--
-- $1  commit_id     UUID  (target_ref)
-- $2  workspace_id  UUID

SELECT id
FROM   commits
WHERE  id           = $1::uuid
  AND  workspace_id = $2::uuid
LIMIT 1;
