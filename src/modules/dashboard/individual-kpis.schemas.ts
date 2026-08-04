/**
 * individual-kpis.schemas.ts
 * PRD §7.3 — Individual KPI dashboard: Zod schemas and TypeScript interfaces.
 *
 * Two endpoints:
 *
 *   GET /workspaces/:workspaceId/dashboard/individual/:membershipId?from=&to=
 *     Full KPI drilldown — gated by individual_consent.
 *     Without consent returns score trend only (consent_status='score_trend_only').
 *     With individual_consent + metrics_consent returns all fields (consent_status='full').
 *
 *   GET /workspaces/:workspaceId/dashboard/individual/:membershipId/score-trend?days=
 *     Score trend only — allowed for accepted_no_consent (PRD §3.6: score trend
 *     always visible to manager). Throws CONSENT_NOT_GRANTED for not_invited /
 *     pending / paused.
 *
 * RBAC: manager + admin only. Developer viewing another developer → FORBIDDEN_ROLE.
 * Developer's own data uses Module 9 /me/* endpoints (Rules §7.3, PRD §9.1).
 *
 * Consent status values in response envelope:
 *   'full'             — individual_consent + metrics_consent=true
 *   'score_trend_only' — accepted_no_consent OR individual_consent + metrics_consent=false
 *   (no 'aggregate_only' at this endpoint — partial returns rather than blank)
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// Request schemas
// ---------------------------------------------------------------------------

const IsoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD format');

/**
 * Query params for GET /individual/:membershipId
 *
 * @example
 * { from: "2026-06-01", to: "2026-06-18" }
 */
export const IndividualKpiQuerySchema = z
  .object({
    from: IsoDate,
    to:   IsoDate,
  })
  .refine((d) => d.to >= d.from, {
    message: 'to must be on or after from',
    path:    ['to'],
  })
  .refine(
    (d) => {
      const days = (new Date(d.to).getTime() - new Date(d.from).getTime()) / 86_400_000;
      return days <= 365;
    },
    { message: 'Date range must not exceed 365 days', path: ['to'] },
  );

export type IndividualKpiQuery = z.infer<typeof IndividualKpiQuerySchema>;

/**
 * Query params for GET /individual/:membershipId/score-trend
 *
 * @example
 * { days: "30" }
 */
export const ScoreTrendQuerySchema = z.object({
  days: z.coerce
    .number()
    .int()
    .min(7,   'Minimum 7 days')
    .max(90,  'Maximum 90 days')
    .default(30),
});

export type ScoreTrendQuery = z.infer<typeof ScoreTrendQuerySchema>;

// ---------------------------------------------------------------------------
// Response types — score trend (shared between both endpoints)
// ---------------------------------------------------------------------------

/**
 * One point on the Commit Context Score trend line.
 * score is null when fewer than 3 active days in trailing 14-day window.
 */
export interface CcsPoint {
  date:  string;        // YYYY-MM-DD
  score: number | null;
}

/**
 * Full sub-score breakdown — only returned with individual_consent + metrics_consent.
 * Omitted entirely (not null) when consent_status = 'score_trend_only'.
 */
export interface CcsSubScores {
  consistency:          number | null;
  depth:                number | null;
  message_quality:      number | null;
  review_participation: number | null;
  spread:               number | null;
  weights_used: {
    consistency_w:          number;
    depth_w:                number;
    message_quality_w:      number;
    review_participation_w: number;
    spread_w:               number;
  };
}

export interface ScoreTrendResponse {
  membership_id:  string;
  from:           string;
  to:             string;
  /** Always 'score_trend_only' — this endpoint never returns full data. */
  consent_status: 'score_trend_only';
  trend:          CcsPoint[];
  /** Latest trend_7d value from commit_context_scores — null if no scores in range. */
  trend_7d:       number | null;
  /** Latest trend_30d value from commit_context_scores — null if no scores in range. */
  trend_30d:      number | null;
}

// ---------------------------------------------------------------------------
// Response types — full individual KPI (consent_status='full')
// ---------------------------------------------------------------------------

/** One day bar in the commit frequency chart. */
export interface CommitFrequencyPoint {
  date:    string;  // YYYY-MM-DD
  commits: number;
}

/** One day segment in the lines-changed stacked chart. */
export interface LinesChangedPoint {
  date:          string;
  lines_added:   number;
  lines_removed: number;
}

/**
 * Active hours heatmap cell.
 * day_of_week: 0=Sun … 6=Sat (ISO: 0=Mon would differ — we use JS getUTCDay convention)
 * hour_of_day: 0–23 (workspace-local hour derived from occurred_at)
 */
export interface HeatmapCell {
  day_of_week: number;  // 0–6 (0=Sunday)
  hour_of_day: number;  // 0–23
  commit_count: number;
}

/** Closed set of consistency ratings (PRD §7.3, Rules §3.4). */
export type ConsistencyRating = 'Steady' | 'Burst' | 'Irregular';

/** Intent distribution for the period — always all 7 keys present. */
export interface IntentBreakdown {
  feature:      number;
  bugfix:       number;
  refactor:     number;
  test:         number;
  docs:         number;
  chore:        number;
  unclassified: number;
}

/**
 * Full individual KPI response when consent_status='full'.
 *
 * All fields present and named.
 */
export interface IndividualKpiFullResponse {
  membership_id:   string;
  developer_name:  string;
  from:            string;
  to:              string;
  consent_status:  'full';

  /** Daily commit counts — from dev_daily_aggregates.commits */
  commit_frequency_chart: CommitFrequencyPoint[];

  /** Daily stacked add/remove — from dev_daily_aggregates.lines_added/removed */
  lines_changed_chart: LinesChangedPoint[];

  /** CCS trend points with sub-score breakdown (full only). */
  ccs_trend:       CcsPoint[];
  ccs_sub_scores:  CcsSubScores | null;  // null if no scores in range
  trend_7d:        number | null;
  trend_30d:       number | null;

  /** Commit heatmap — day × hour derived from normalized_events.occurred_at */
  active_hours_heatmap: HeatmapCell[];

  /** PRs authored vs reviewed in the period. */
  prs_authored:  number;
  prs_reviewed:  number;
  /** null when prs_authored = 0 (avoids divide-by-zero). */
  pr_ratio:      number | null;

  /** Current active streak (consecutive active days) from most recent week aggregate. */
  current_streak:  number;
  /** Maximum streak seen in the period (from dev_weekly_aggregates.streak_count). */
  streak_record:   number;

  /** UUID of the most frequently active project in the period. null if no data. */
  most_active_project_id: string | null;

  /** Derived from avg consistency_score across weeks in range. */
  consistency_rating: ConsistencyRating;
  /** Raw avg consistency score used to derive the rating. */
  consistency_score:  number | null;

  commit_intent_breakdown: IntentBreakdown;
}

/**
 * Score-trend-only response — returned when consent_status='score_trend_only'.
 * Non-consented path: manager sees score trend, no named breakdown.
 */
export interface IndividualKpiTrendOnlyResponse {
  membership_id:  string;
  from:           string;
  to:             string;
  consent_status: 'score_trend_only';

  /** CCS trend without sub-score breakdown. */
  ccs_trend:  CcsPoint[];
  trend_7d:   number | null;
  trend_30d:  number | null;
}

export type IndividualKpiResponse =
  | IndividualKpiFullResponse
  | IndividualKpiTrendOnlyResponse;

// ---------------------------------------------------------------------------
// Helpers (pure — exported for tests)
// ---------------------------------------------------------------------------

/**
 * Derive consistency rating from a score.
 * Mirrors dev_weekly_aggregates.consistency_score semantics (PRD §3.3, §7.3).
 *
 * @example
 * consistencyRatingFromScore(75)  // → 'Steady'
 * consistencyRatingFromScore(45)  // → 'Burst'
 * consistencyRatingFromScore(null)// → 'Irregular'
 */
export function consistencyRatingFromScore(score: number | null): ConsistencyRating {
  if (score === null || score < 40) return 'Irregular';
  if (score < 70)                   return 'Burst';
  return 'Steady';
}

/**
 * Normalise raw intent JSONB object from dev_daily_aggregates to a typed IntentBreakdown.
 * Missing keys default to 0.
 *
 * @example
 * normaliseIntent({ feature: '5', bugfix: '2' })
 * // → { feature: 5, bugfix: 2, refactor: 0, test: 0, docs: 0, chore: 0, unclassified: 0 }
 */
export function normaliseIntent(raw: Record<string, string> | null | undefined): IntentBreakdown {
  const s = raw ?? {};
  return {
    feature:      Number(s['feature']      ?? 0),
    bugfix:       Number(s['bugfix']       ?? 0),
    refactor:     Number(s['refactor']     ?? 0),
    test:         Number(s['test']         ?? 0),
    docs:         Number(s['docs']         ?? 0),
    chore:        Number(s['chore']        ?? 0),
    unclassified: Number(s['unclassified'] ?? 0),
  };
}
