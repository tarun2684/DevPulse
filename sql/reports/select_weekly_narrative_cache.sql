/* @name selectWeeklyNarrativeCache */
SELECT
  id,
  workspace_id,
  membership_id,
  week_start::text          AS week_start,
  digest_date::text         AS digest_date,
  narrative,
  suggestion,
  metric_summary,
  detected_patterns,
  confidence,
  plan_tier_at_generation,
  tone_guardrail_passed,
  generated_at,
  created_at,
  updated_at
FROM weekly_narrative_cache
WHERE workspace_id = $1::uuid
  AND membership_id = $2::uuid
  AND week_start = $3::date;
