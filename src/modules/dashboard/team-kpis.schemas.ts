/**
 * team-kpis.schemas.ts
 * PRD §7.2 — Team KPI Dashboard: Zod validation + response types.
 *
 * GET /workspaces/:workspaceId/dashboard/team
 *   Query: from, to (ISO dates), project_id (optional UUID)
 *   - from/to are required and explicit (no preset shorthand on this endpoint).
 *   - Max range: 365 days. Min range: 1 day.
 *   - from <= to enforced.
 *   - Retention boundary checked by service.
 *
 * GET /workspaces/:workspaceId/dashboard/team/today-pulse
 *   No query params — always "today" in workspace timezone.
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// Shared date helpers
// ---------------------------------------------------------------------------

const IsoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD')
  .refine((s) => !isNaN(Date.parse(s)), { message: 'Invalid date' });

export const TEAM_KPI_MAX_RANGE_DAYS = 365;

// ---------------------------------------------------------------------------
// Query schema
// ---------------------------------------------------------------------------

/**
 * @example
 * TeamKpiQuerySchema.parse({ from: '2026-06-01', to: '2026-06-18' })
 * TeamKpiQuerySchema.parse({ from: '2026-05-01', to: '2026-06-01', project_id: 'uuid' })
 */
export const TeamKpiQuerySchema = z
  .object({
    from:       IsoDate,
    to:         IsoDate,
    project_id: z.string().uuid().optional(),
  })
  .refine((d) => d.to >= d.from, { message: 'to must be >= from' })
  .refine(
    (d) => {
      const days = (Date.parse(d.to) - Date.parse(d.from)) / 86_400_000;
      return days <= TEAM_KPI_MAX_RANGE_DAYS;
    },
    { message: `Date range cannot exceed ${TEAM_KPI_MAX_RANGE_DAYS} days` },
  );

export type TeamKpiQuery = z.infer<typeof TeamKpiQuerySchema>;

// ---------------------------------------------------------------------------
// Commit intent distribution
// ---------------------------------------------------------------------------

/** Closed set of intent keys (mirrors commits.intent_tag CHECK constraint). */
export const INTENT_KEYS = ['feature', 'bugfix', 'refactor', 'test', 'docs', 'chore', 'unclassified'] as const;
export type IntentKey = (typeof INTENT_KEYS)[number];

export interface CommitIntentDistribution {
  feature:      number;
  bugfix:       number;
  refactor:     number;
  test:         number;
  docs:         number;
  chore:        number;
  unclassified: number;
}

// ---------------------------------------------------------------------------
// Bus factor trend data point
// ---------------------------------------------------------------------------

export interface BusFactorTrendPoint {
  /** ISO date YYYY-MM-DD */
  date:       string;
  /** null when no commits that day (no bus factor signal) */
  bus_factor: number | null;
}

// ---------------------------------------------------------------------------
// Team KPI response
// ---------------------------------------------------------------------------

/**
 * Full response shape for GET /dashboard/team.
 *
 * active_days_percentage: (active_days_count / calendar_days_in_range) * 100,
 *   rounded to 1 decimal place. 0 when no active days data.
 *
 * team_commit_context_score_average: workspace-level anonymous average of
 *   developer scores. null when fewer than 1 eligible developer (score IS NOT
 *   NULL AND active_days_in_window >= 3 in range).
 *
 * eligible_ccs_developer_count: number of developers included in the average.
 *   Surfaced so the client can show "based on N developers" context.
 *
 * bus_factor_trend: one entry per calendar day in [from, to] with a data
 *   point for that day. Missing days (no aggregate computed yet) appear as
 *   null bus_factor entries.
 */
export interface TeamKpiResponse {
  from:                string;   // ISO date
  to:                  string;   // ISO date
  project_id:          string | null;

  // Volume
  total_commits:       number;
  total_lines_changed: number;

  // Coverage
  active_days_percentage: number;   // 0–100, 1 decimal place

  // Trend chart
  bus_factor_trend:    BusFactorTrendPoint[];

  // Collaboration
  collaboration_density_score: number | null;

  // PR health
  avg_pr_cycle_time_seconds: number | null;
  pr_merge_rate:             number | null;   // 0–1

  // Quality
  team_commit_context_score_average: number | null;
  eligible_ccs_developer_count:      number;

  // Intent breakdown
  commit_intent_distribution: CommitIntentDistribution;
}

// ---------------------------------------------------------------------------
// Today's Pulse response
// ---------------------------------------------------------------------------

export interface TodayPulseInsightItem {
  id:          string;
  type:        string;
  severity:    'info' | 'warning' | 'critical';
  body:        string;
  confidence:  'high' | 'medium' | 'low';
}

/**
 * Response shape for GET /dashboard/team/today-pulse.
 *
 * narrative: AI-generated one-line sentence summarising the team's activity
 *   for today. Tone-guardrail-checked. null when AI is disabled, no data yet,
 *   or all retries fail.
 *
 * narrative_confidence: 'ai' | 'unavailable'
 *   'ai'          — generated by LLM (prompt key: today_pulse_narrative v1)
 *   'unavailable' — AI gate blocked or no insights/metrics yet; narrative=null
 */
export interface TodayPulseResponse {
  date:                  string;   // ISO date (workspace-tz today)
  insights:              TodayPulseInsightItem[];
  narrative:             string | null;
  narrative_confidence:  'ai' | 'unavailable';
  generated_at:          string;   // ISO datetime
}
