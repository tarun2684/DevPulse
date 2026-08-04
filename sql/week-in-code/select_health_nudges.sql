-- Module 9.2: Return the body of any active health-pattern insights targeting
-- this developer (late-night or weekend pattern types).
--
-- The Module 4.3 worker already validated tone (Rules §9.6) before persisting
-- these insight rows, so we surface them as-is without re-checking.
--
-- $1 membership_id UUID  (subject_id on the insight)
-- $2 workspace_id  UUID
SELECT
  i.id,
  i.type,
  i.body
FROM insights i
WHERE i.subject_type  = 'developer'
  AND i.subject_id    = $1
  AND i.workspace_id  = $2
  AND i.type          IN ('late_night_pattern', 'weekend_pattern')
  AND i.resolved_at   IS NULL
ORDER BY i.detected_at DESC
LIMIT 5;
