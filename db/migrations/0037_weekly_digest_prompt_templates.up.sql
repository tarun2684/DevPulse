-- =============================================================================
-- 0037_weekly_digest_prompt_templates.up.sql
-- PRD Module 6 — Seed prompt_templates rows for the weekly digest pipeline.
--
-- Three prompt templates are seeded here so the application can load them
-- by (key, version) at runtime without inline string literals (Rules §9.5):
--
--   weekly_narrative_developer  — generates the developer's personal weekly
--                                  narrative (PRD §6.3, §9.2 "My Week in Code").
--   weekly_team_summary         — generates the team heartbeat summary text
--                                  portion of the manager weekly digest (PRD §6.2).
--   weekly_narrative_basic      — Starter-plan fallback: generates a compact
--                                  metric summary paragraph without deep AI
--                                  insight (plan-gating per PRD §12.1).
--
-- Rules §9.5: Activating a new prompt version requires two reviewers.
-- The initial version is 1 for all three.
--
-- Depends on: prompt_templates table (migration 0017_commit_classification.up.sql)
-- Down: 0037_weekly_digest_prompt_templates.down.sql
-- =============================================================================

-- NOTE: prompt_templates has a single `body` TEXT column (migration 0017),
-- not separate system_prompt/user_prompt_template columns — this migration
-- originally targeted a schema that was never created. Fixed by
-- concatenating the system instructions and user template into one `body`
-- string, matching the convention every other prompt-seeding migration uses
-- (e.g. 0025_daily_insights) and matching how WeeklyDigestService actually
-- consumes `template.body` as a single rendered string.
INSERT INTO prompt_templates (key, version, body, active)
VALUES
  (
    'weekly_narrative_developer',
    1,
    'You are a coaching assistant embedded in a developer productivity tool called DevPulse. '
    'Your role is to help developers reflect on their week with honesty and encouragement. '
    'You write in second person ("You", "Your"). Your tone is warm, supportive, and professional. '
    'You never mention raw line counts. You focus on patterns, impact, and growth. '
    'You never make personality judgements. You never rank the developer against others. '
    'Each response must end with exactly one actionable suggestion.

'
    -- Template variables substituted by WeeklyDigestService before the LLM call:
    -- {{developer_label}}, {{week_start}}, {{week_end}},
    -- {{commits}}, {{active_days}}, {{streak_days}}, {{busiest_day}},
    -- {{most_active_project}}, {{prs_opened}}, {{prs_merged}}, {{prs_reviewed}},
    -- {{intent_distribution}}, {{detected_patterns}},
    -- {{prev_commits}}, {{prev_active_days}} (optional, empty string when null)
    'Developer: {{developer_label}}\n'
    'Week: {{week_start}} to {{week_end}}\n'
    '\n'
    'Activity this week:\n'
    '- Commits: {{commits}} ({{active_days}} active days, current streak {{streak_days}} days)\n'
    '- Busiest day: {{busiest_day}}\n'
    '- Most active project: {{most_active_project}}\n'
    '- PRs opened: {{prs_opened}}, merged: {{prs_merged}}, reviewed: {{prs_reviewed}}\n'
    '- Commit intent distribution: {{intent_distribution}}\n'
    '{{detected_patterns}}'
    '{{prev_week_context}}'
    '\n'
    'Write a 2–4 sentence weekly narrative in second person, constructive tone, no raw line counts. '
    'Then write exactly one actionable suggestion on a new line starting with "Suggestion: ".',
    true
  ),
  (
    'weekly_narrative_basic',
    1,
    'You are a productivity assistant. Write a brief, factual, second-person summary of a developer''s week. '
    'Be concise (1–2 sentences). Do not include raw line counts. Do not make judgements.

'
    'Developer: {{developer_label}}\n'
    'Week: {{week_start}} to {{week_end}}\n'
    'Commits: {{commits}} over {{active_days}} active days. '
    'PRs opened: {{prs_opened}}, reviewed: {{prs_reviewed}}. '
    'Main focus: {{intent_distribution}}.\n'
    'Write a 1–2 sentence summary of this developer''s week.',
    true
  ),
  (
    'weekly_team_summary',
    1,
    'You are an engineering insights assistant. Write a concise team heartbeat summary for an engineering manager. '
    'Be factual, constructive, and team-focused. Never name individuals without explicit consent flags in the data. '
    'Tone is professional and informative.

'
    'Workspace: {{workspace_name}}\n'
    'Week: {{week_start}} to {{week_end}}\n'
    '\n'
    'Team metrics:\n'
    '- Total commits: {{total_commits}} (this week) vs {{prev_total_commits}} (last week)\n'
    '- Active members: {{active_members}} / {{total_members}}\n'
    '- Bus factor: {{bus_factor}}\n'
    '- Collaboration density: {{collaboration_density}}\n'
    '- PR merge rate: {{pr_merge_rate}}\n'
    '- Avg PR cycle time: {{avg_pr_cycle_time}}\n'
    '- Team worked: {{team_sync_mode}}\n'
    '{{inactivity_flags}}'
    '{{kudos_summary}}'
    '\n'
    'Write 2–4 sentences summarising the team''s week and any notable patterns. '
    'Be constructive; flag concerns as observations, not judgements.',
    true
  )
ON CONFLICT (key, version) DO NOTHING;
