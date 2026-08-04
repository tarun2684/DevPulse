/* @name SelectWipOpenPrs */
/*
 * Counts open pull requests for a workspace as of a given instant.
 * Called twice per week computation:
 *   - once for period_start (Monday 00:00 workspace-tz) → wip_start
 *   - once for period_end   (Sunday 23:59:59 workspace-tz) → wip_end
 * The difference determines wip_growth_direction.
 *
 * "Open as of $2" means: opened_at <= $2 AND (merged_at IS NULL OR merged_at > $2)
 *                                         AND (closed_at IS NULL OR closed_at > $2)
 * This reconstructs the open set at any historical timestamp without
 * requiring a separate state-change log table (the pull_requests table stores
 * current state but opened_at / merged_at / closed_at let us reconstruct
 * point-in-time open sets accurately).
 *
 * $1 workspace_id   UUID
 * $2 as_of          TIMESTAMPTZ  — point-in-time boundary (UTC)
 */
SELECT COUNT(*)::INTEGER AS open_pr_count
FROM pull_requests
WHERE workspace_id  = $1::uuid
  AND opened_at    <= $2::timestamptz
  AND (merged_at    IS NULL OR merged_at > $2::timestamptz)
  AND (closed_at    IS NULL OR closed_at > $2::timestamptz);
