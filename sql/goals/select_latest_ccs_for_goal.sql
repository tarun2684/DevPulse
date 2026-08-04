-- select_latest_ccs_for_goal.sql
-- Fetches the most recent commit_context_score within the goal's period window.
-- Used by the goal_progress worker for commit_context_score kind goals.
--
-- $1  membership_id  UUID
-- $2  period_start   DATE
-- $3  period_end     DATE

SELECT score
FROM   commit_context_scores
WHERE  membership_id = $1::uuid
  AND  date         >= $2::date
  AND  date         <= $3::date
ORDER  BY date DESC
LIMIT  1;
