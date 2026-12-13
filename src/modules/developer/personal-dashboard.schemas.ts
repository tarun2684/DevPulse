/**
 * personal-dashboard.schemas.ts — Zod schemas for GET /api/v1/me/dashboard
 * (PRD §9.1 — Developer Personal Dashboard).
 *
 * All /me/* endpoints derive membership_id from the authenticated session.
 * The endpoint NEVER accepts a membershipId parameter (PRD §9, task spec).
 *
 * Rules §8.3.1  — every request validated with Zod at the controller boundary.
 * Rules §3.4    — closed sets as string literal unions.
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// Query parameters
// ---------------------------------------------------------------------------

/**
 * Closed set of allowed range values (task spec).
 * Default: 'last_7_days'.
 *
 * @example
 * GET /api/v1/me/dashboard?range=last_30_days
 */
export const DashboardRangeSchema = z.enum([
  'today',
  'last_7_days',
  'last_30_days',
  'last_90_days',
]);

export type DashboardRange = z.infer<typeof DashboardRangeSchema>;

export const GetPersonalDashboardQuerySchema = z.object({
  /**
   * Date range for chart and summary data.
   * - today        → single day
   * - last_7_days  → trailing 7 calendar days (default)
   * - last_30_days → trailing 30 calendar days
   * - last_90_days → trailing 90 calendar days
   * The activity heatmap is ALWAYS 90 days regardless of this value.
   *
   * @example "last_7_days"
   */
  range: DashboardRangeSchema.default('last_7_days'),
});

export type GetPersonalDashboardQuery = z.infer<typeof GetPersonalDashboardQuerySchema>;

// ---------------------------------------------------------------------------
// Response sub-schemas
// ---------------------------------------------------------------------------

/** One data point in the activity heatmap or daily chart (always 90 entries in heatmap). */
export const DayActivitySchema = z.object({
  /** ISO date string YYYY-MM-DD. */
  date:         z.string(),
  commit_count: z.number().int().min(0),
});

export type DayActivity = z.infer<typeof DayActivitySchema>;

/** Full Commit Context Score including sub-score breakdown (Transparency Mode). */
export const CommitContextScoreDetailSchema = z.object({
  /**
   * Composite score 0–100. null when active_days_in_window < 3
   * (not enough signal for a meaningful score — PRD §4.2).
   */
  score:                       z.number().min(0).max(100).nullable(),
  consistency:                 z.number().min(0).max(100).nullable(),
  depth:                       z.number().min(0).max(100).nullable(),
  message_quality:             z.number().min(0).max(100).nullable(),
  review_participation:        z.number().min(0).max(100).nullable(),
  spread:                      z.number().min(0).max(100).nullable(),
  active_days_in_window:       z.number().int().min(0),
  /** Snapshot of weights used at compute time. */
  weights_used:                z.record(z.string(), z.number()),
  /** Score delta vs 7 days ago. null when no prior row. */
  trend_7d:                    z.number().nullable(),
  /** Score delta vs 30 days ago. null when no prior row. */
  trend_30d:                   z.number().nullable(),
  /** True when message_quality was produced by the heuristic fallback (AI unavailable). */
  message_quality_is_heuristic: z.boolean(),
  /** The calendar date this score was computed for (trailing 14-day window). */
  score_date:                  z.string().nullable(),
  computed_at:                 z.string().datetime().nullable(),
});

export type CommitContextScoreDetail = z.infer<typeof CommitContextScoreDetailSchema>;

/** Summary cards at the top of the personal dashboard (PRD §9.1). */
export const SummaryCardsSchema = z.object({
  /** Commits in the current ISO week (Monday → today), always the current-week count. */
  commits_this_week:     z.number().int().min(0),
  /** Total lines added + removed over the requested range. */
  lines_changed:         z.number().int().min(0),
  lines_added:           z.number().int().min(0),
  lines_removed:         z.number().int().min(0),
  /** Total commits over the requested range (distinct from commits_this_week). */
  commits_in_range:      z.number().int().min(0),
  /** Consecutive active-day streak as of the most recent week aggregate. */
  current_streak:        z.number().int().min(0),
  /**
   * Full Commit Context Score breakdown — always visible to the developer
   * in their personal view (Transparency Mode default, PRD §9.1 / §9.3).
   * null when fewer than 3 active days exist in the trailing 14-day window.
   */
  current_commit_context_score: CommitContextScoreDetailSchema.nullable(),
});

export type SummaryCards = z.infer<typeof SummaryCardsSchema>;

/** PR and review activity counts over the requested range (PRD §9.1). */
export const PrActivitySummarySchema = z.object({
  prs_opened:   z.number().int().min(0),
  prs_merged:   z.number().int().min(0),
  prs_reviewed: z.number().int().min(0),
  comments_made: z.number().int().min(0),
});

export type PrActivitySummary = z.infer<typeof PrActivitySummarySchema>;

/**
 * Commit intent breakdown as percentages (0–100) and raw counts
 * for the requested range (PRD §9.1).
 *
 * When total_commits = 0 all percentages are 0.
 */
export const CommitIntentBreakdownSchema = z.object({
  feature:       z.number().int().min(0),
  bugfix:        z.number().int().min(0),
  refactor:      z.number().int().min(0),
  test:          z.number().int().min(0),
  docs:          z.number().int().min(0),
  chore:         z.number().int().min(0),
  unclassified:  z.number().int().min(0),
  total_commits: z.number().int().min(0),
  /** Percentage breakdown (0–100 each, sums to 100 when total_commits > 0). */
  percentages: z.object({
    feature:      z.number().min(0).max(100),
    bugfix:       z.number().min(0).max(100),
    refactor:     z.number().min(0).max(100),
    test:         z.number().min(0).max(100),
    docs:         z.number().min(0).max(100),
    chore:        z.number().min(0).max(100),
    unclassified: z.number().min(0).max(100),
  }),
});

export type CommitIntentBreakdown = z.infer<typeof CommitIntentBreakdownSchema>;

/** Full personal dashboard response body (PRD §9.1). */
export const PersonalDashboardResponseSchema = z.object({
  /**
   * The resolved date range boundaries (workspace-local dates).
   * Useful for the client to render axis labels on charts.
   */
  range:       DashboardRangeSchema,
  range_from:  z.string().describe('YYYY-MM-DD, workspace-local'),
  range_to:    z.string().describe('YYYY-MM-DD, workspace-local'),

  /** Four summary cards at the top of the dashboard. */
  summary_cards: SummaryCardsSchema,

  /**
   * GitHub-style 90-day contribution heatmap.
   * Always 90 entries (one per calendar day), ordered date ASC.
   * commit_count = 0 for inactive days.
   */
  activity_heatmap: z.array(DayActivitySchema).length(90),

  /**
   * Daily commit-count bar chart over the requested range.
   * Entry count = number of calendar days in the range (1, 7, 30, or 90).
   * commit_count = 0 for inactive days.
   */
  daily_activity_chart: z.array(DayActivitySchema),

  /** Aggregated PR, review, and comment counts over the requested range. */
  pr_activity_summary: PrActivitySummarySchema,

  /** Commit intent distribution over the requested range. */
  commit_intent_breakdown: CommitIntentBreakdownSchema,

  /**
   * UUID of the project with the most weekly activity entries in the range.
   * null when no project data is available for the range.
   */
  most_active_project_id: z.string().uuid().nullable(),

  /**
   * The calendar date (YYYY-MM-DD) with the highest commit count in the range.
   * null when the developer had zero commits in the range.
   */
  busiest_day: z.string().nullable(),
});

export type PersonalDashboardResponse = z.infer<typeof PersonalDashboardResponseSchema>;
