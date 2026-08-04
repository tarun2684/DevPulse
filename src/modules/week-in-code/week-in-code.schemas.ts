/**
 * week-in-code.schemas.ts — Module 9.2 My Week in Code (PRD §9.2).
 *
 * All Zod schemas for request validation and response projection.
 * Rules §8.3.1 — all input validated at the controller boundary.
 * Rules §8.1.5 — responses projected through these schemas before returning.
 *
 * @example
 * // GET /api/v1/workspaces/:workspaceId/me/week-in-code
 * // → WeekInCodeResponseSchema
 *
 * @example
 * // POST /api/v1/workspaces/:workspaceId/me/week-in-code/share
 * // → ShareImageResponseSchema
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// Sub-objects
// ---------------------------------------------------------------------------

/**
 * The developer's metrics for the most recent tracked week.
 * Total commits IS surfaced here — the no-raw-counts rule (PRD §6.3) applies
 * only to AI narrative prose, not to the developer's own personal metrics.
 */
export const WeekMetricsSchema = z.object({
  weekStart:             z.string().describe('ISO date of the Monday that opens this week.'),
  commits:               z.number().int().nonnegative(),
  busiestDay:            z.string().nullable().describe('Day of week, e.g. "Tuesday"'),
  mostActiveProjectId:   z.string().uuid().nullable(),
  mostActiveProjectName: z.string().nullable(),
});

export type WeekMetrics = z.infer<typeof WeekMetricsSchema>;

/**
 * Present when the developer has ≥5 consecutive active days in their current
 * streak (streak_count from dev_weekly_aggregates).
 */
export const StreakBadgeSchema = z.object({
  earned:        z.boolean(),
  currentStreak: z.number().int().nonnegative().describe('Current consecutive active-day streak.'),
});

export type StreakBadge = z.infer<typeof StreakBadgeSchema>;

/**
 * A gentle nudge surfaced when Module 4.3 has detected a health-relevant
 * pattern targeting this developer (late-night or weekend).
 * Tone is guaranteed non-punitive by the Module 4.3 insight generation rules.
 */
export const HealthSignalNudgeSchema = z.object({
  type:    z.enum(['late_night_pattern', 'weekend_pattern']),
  message: z.string().describe('Insight body from Module 4.3.  Already tone-guarded.'),
});

export type HealthSignalNudge = z.infer<typeof HealthSignalNudgeSchema>;

// ---------------------------------------------------------------------------
// Response schemas
// ---------------------------------------------------------------------------

/**
 * Full response for GET /me/week-in-code.
 *
 * @example
 * {
 *   "latestNarrative": "This week you deepened your engagement with the auth...",
 *   "weekMetrics": {
 *     "weekStart": "2026-06-29",
 *     "commits": 18,
 *     "busiestDay": "Wednesday",
 *     "mostActiveProjectId": "9b1...",
 *     "mostActiveProjectName": "devpulse-api"
 *   },
 *   "streakBadge": { "earned": true, "currentStreak": 7 },
 *   "healthSignalNudges": [
 *     { "type": "late_night_pattern", "message": "We noticed a cluster of late-night commits..." }
 *   ],
 *   "shareImageUrl": null
 * }
 */
export const WeekInCodeResponseSchema = z.object({
  /** AI-generated narrative paragraph for this week.  Null if worker hasn't run yet. */
  latestNarrative:    z.string().nullable(),
  weekMetrics:        WeekMetricsSchema.nullable(),
  streakBadge:        StreakBadgeSchema.nullable(),
  /** Up to 2 nudges surfaced (late-night or weekend pattern). */
  healthSignalNudges: z.array(HealthSignalNudgeSchema),
  /** Signed URL of the most recent share image for this week.  Null if not yet shared. */
  shareImageUrl:      z.string().url().nullable(),
});

export type WeekInCodeResponse = z.infer<typeof WeekInCodeResponseSchema>;

/**
 * Response for POST /me/week-in-code/share.
 *
 * @example
 * {
 *   "shareId": "uuid",
 *   "signedUrl": "https://storage.example.com/shares/...",
 *   "expiresAt": "2026-08-02T10:00:00Z"
 * }
 */
export const ShareImageResponseSchema = z.object({
  shareId:   z.string().uuid(),
  signedUrl: z.string().url(),
  expiresAt: z.string().datetime(),
});

export type ShareImageResponse = z.infer<typeof ShareImageResponseSchema>;

// ---------------------------------------------------------------------------
// Repository row types (not Zod — internal use only)
// ---------------------------------------------------------------------------

export interface NarrativeRow {
  id:             string;
  membership_id:  string;
  workspace_id:   string;
  week_start:     string;
  narrative_text: string;
  tone_passed:    boolean;
  confidence:     string;
  created_at:     Date;
  updated_at:     Date;
}

export interface WeekAggregatesRow {
  week_start:            string;
  commits:               number;
  busiest_day:           string | null;
  busiest_project_id:    string | null;
  busiest_project_name:  string | null;
  streak_count:          number;
}

export interface HealthNudgeRow {
  id:   string;
  type: string;
  body: string;
}

export interface ShareRow {
  id:                   string;
  membership_id:        string;
  week_start:           string;
  object_key:           string;
  signed_url:           string;
  signed_url_expires_at: Date;
  created_at:           Date;
}
