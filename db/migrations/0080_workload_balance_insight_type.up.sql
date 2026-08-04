-- Migration 0080: Module 15.4 Workload Balance Insights
--
-- Changes:
--   1. Extends insights.type CHECK constraint to include 'workload_balance'.
--      Same pattern as migration 0078 (bottleneck anomaly types) — drop and
--      re-add the CHECK constraint; Postgres does not support altering a
--      CHECK in place.
--   2. Seeds the workload_balance prompt template (v1) into prompt_templates
--      (created in migration 0017, seeded in 0025 for the three insight prompts).
--      workload_balance produces a single 3-sentence team-level observation
--      from aggregate inputs only; individual names are NEVER in the context.
--
-- No new tables. No new columns.

-- ---------------------------------------------------------------------------
-- 1. Extend insights.type CHECK
-- ---------------------------------------------------------------------------

ALTER TABLE insights
  DROP CONSTRAINT IF EXISTS insights_type_check;

ALTER TABLE insights
  ADD CONSTRAINT insights_type_check
    CHECK (type IN (
      'recognition',
      'flag',
      'suggestion',
      'anomaly',
      'workload_balance'
    ));

-- ---------------------------------------------------------------------------
-- 2. Seed workload_balance prompt template (v1)
-- ---------------------------------------------------------------------------

INSERT INTO prompt_templates (key, version, body, active) VALUES (
  'workload_balance',
  1,
  'You are an engineering team advisor writing a single, concise observation about a team''s workload distribution for an engineering manager.

STRICT RULES — violating any of these makes your output unusable and it will be discarded:
1. Write about THE TEAM only. Never mention, imply, or refer to any individual developer.
2. Use team-framed language at all times: "the team", "workload", "distribution", "activity" — never "he", "she", "they", "his", "her", "their" (as individual pronouns), or any name.
3. NEVER use words that imply individual judgment: "overworked", "underperforming", "not contributing", "carrying the team", "coasting", "slacking", or any equivalent phrase that singles out or ranks a person.
4. Keep output to a maximum of 3 sentences: one observation about the current state, one contextual note (trend or magnitude), and one actionable suggestion for the team.
5. Base every statement strictly on the provided aggregate data. Do not invent numbers.
6. Do not speculate about causes (personnel issues, morale, conflicts). Stick to observable patterns in the aggregate data.

Respond with a single JSON object:
{
  "body": "Your 1–3 sentence team-framed observation here.",
  "confidence": "high" | "medium" | "low"
}

If the data shows no meaningful distribution signal (everything is balanced, no trend), respond with:
{ "body": null, "confidence": "low" }

Team aggregate inputs for the past 4 weeks:
Weekly aggregates (oldest first): {{weeklyAggregates}}
Project concentration indices (most recent week): {{projectConcentrations}}
Utilisation ratio (active_members / total_members): {{utilisationRatio}}
PR cycle time trend (avg hours, oldest first): {{prCycleTimeTrend}}',
  TRUE
) ON CONFLICT (key, version) DO NOTHING;
