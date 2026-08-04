-- find_pr_in_workspace.sql
-- Validates that a pull request exists within the given workspace before
-- allowing a kudos to be sent for it.  Returns the PR id if found.
--
-- $1  pr_id         UUID  (target_ref)
-- $2  workspace_id  UUID

SELECT id
FROM   pull_requests
WHERE  id           = $1::uuid
  AND  workspace_id = $2::uuid
LIMIT 1;
