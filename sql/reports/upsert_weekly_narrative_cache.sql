/* @name upsertWeeklyNarrativeCache */
INSERT INTO weekly_narrative_cache (
  workspace_id,
  membership_id,
  week_start,
  digest_date,
  narrative,
  suggestion,
  metric_summary,
  detected_patterns,
  confidence,
  plan_tier_at_generation,
  tone_guardrail_passed,
  generated_at
)
VALUES (
  $1::uuid,
  $2::uuid,
  $3::date,
  $4::date,
  $5::text,
  $6::text,
  $7::jsonb,
  $8::text[],
  $9::text,
  $10::text,
  $11::boolean,
  now()
)
ON CONFLICT (workspace_id, membership_id, week_start)
DO UPDATE SET
  digest_date             = EXCLUDED.digest_date,
  narrative               = EXCLUDED.narrative,
  suggestion              = EXCLUDED.suggestion,
  metric_summary          = EXCLUDED.metric_summary,
  detected_patterns       = EXCLUDED.detected_patterns,
  confidence              = EXCLUDED.confidence,
  plan_tier_at_generation = EXCLUDED.plan_tier_at_generation,
  tone_guardrail_passed   = EXCLUDED.tone_guardrail_passed,
  generated_at            = now(),
  updated_at              = now()
RETURNING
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
  updated_at;
