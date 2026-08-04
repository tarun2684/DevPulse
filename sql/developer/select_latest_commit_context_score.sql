-- select_latest_commit_context_score.sql
--
-- Returns the most recent commit_context_scores row for a developer.
-- Used by GET /api/v1/me/dashboard to populate:
--   - current_commit_context_score (composite 0-100)
--   - full sub-score breakdown (Transparency Mode default for personal view
--     — PRD §9.1 / §9.3: developer always sees full breakdown)
--   - active_days_in_window (surface "not enough data" context)
--   - trend_7d, trend_30d for sparkline data
--
-- No ConsentGuard needed: this query is called only from the personal
-- dashboard service which has already verified req.user === membership.user_id.
-- Developer viewing their own data is inherently authorised (PRD §9, Rules §4).
--
-- Parameters:
--   $1 :: uuid — membership_id
--   $2 :: date — upper bound: return the latest score on or before this date
--                (pass workspace-local today to get the current score)
--
-- Rules §5.2.1 — positional bindings only.
-- Rules §5.2.6 — explicit column list.

SELECT
  score,
  consistency,
  depth,
  message_quality,
  review_participation,
  spread,
  active_days_in_window,
  weights_used,
  trend_7d,
  trend_30d,
  message_quality_is_heuristic,
  date           AS score_date,
  computed_at
FROM commit_context_scores
WHERE membership_id = $1::uuid
  AND date         <= $2::date
ORDER BY date DESC
LIMIT 1
