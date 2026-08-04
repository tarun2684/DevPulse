/* @name SelectPrCycleTimePercentiles */
/*
 * Computes p50 and p90 of pull_requests.cycle_time_seconds for PRs that
 * were merged within the target ISO week.
 *
 * percentile_cont() is a standard SQL ordered-set aggregate — it operates
 * over the filtered set without materialising the full table (Rules §10.2).
 *
 * Returns a single row with nullable INT columns; both are NULL when no PRs
 * were merged in the period (no rows to aggregate → NULL from percentile_cont).
 *
 * $1 workspace_id  UUID
 * $2 period_start  DATE  — Monday of the ISO week (workspace-local)
 * $3 period_end    DATE  — Sunday of the ISO week (= period_start + 6)
 *
 * Timezone note: merged_at is TIMESTAMPTZ.  The worker converts it to the
 * workspace timezone at the application layer by passing period_start and
 * period_end as workspace-local DATEs and casting them to TIMESTAMPTZ with
 * AT TIME ZONE to get UTC boundaries.  We use DATE_TRUNC-free arithmetic
 * here and let the caller handle timezone conversion by passing the correct
 * period boundaries (Rules §12.9 — no hardcoded UTC offsets in SQL).
 *
 * cycle_time_seconds is never NULL for merged PRs (set when merged_at is
 * recorded by the normalization worker), so the WHERE clause is sufficient.
 */
SELECT
  percentile_cont(0.5) WITHIN GROUP (ORDER BY cycle_time_seconds)::INTEGER
    AS p50_seconds,
  percentile_cont(0.9) WITHIN GROUP (ORDER BY cycle_time_seconds)::INTEGER
    AS p90_seconds
FROM pull_requests
WHERE workspace_id        = $1::uuid
  AND state               = 'merged'
  AND merged_at           >= $2::timestamptz
  AND merged_at           <  $3::timestamptz
  AND cycle_time_seconds  IS NOT NULL;
