/**
 * weekly-aggregates.schemas.ts — Zod schemas for Module 3.3 Developer Weekly Aggregates API.
 *
 * Individual per-week rollups are gated by ConsentGuard (Rules §4.2): the
 * response models two shapes via a discriminated `visibility` field —
 * 'full' (named, per-week breakdown) and 'aggregate_only' (no per-week rows,
 * only a neutral range summary — Rules §4.3), mirroring daily-aggregates.schemas.ts.
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// Query params
// ---------------------------------------------------------------------------

/**
 * Query for GET /workspaces/:workspaceId/memberships/:membershipId/weekly-aggregates
 *
 * `from`/`to` are Monday `week_start` dates (Monday-start ISO weeks, workspace-local).
 *
 * @example
 * { from: "2026-05-04", to: "2026-06-01", page_size: 8 }
 */
export const WeeklyAggregatesListQuerySchema = z.object({
  from:      z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD (a Monday week_start)').optional(),
  to:        z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD (a Monday week_start)').optional(),
  /** Opaque cursor — pass back the `nextCursor` value verbatim. */
  cursor:    z.string().optional(),
  page_size: z.coerce.number().int().min(1).max(100).default(12),
}).refine(
  (q) => !q.from || !q.to || q.from <= q.to,
  { message: '`from` must be on or before `to`', path: ['to'] },
);
export type WeeklyAggregatesListQuery = z.infer<typeof WeeklyAggregatesListQuerySchema>;

// ---------------------------------------------------------------------------
// Response schemas
// ---------------------------------------------------------------------------

/**
 * Module 3.3 developer weekly aggregate record — full visibility shape.
 *
 * @example
 * {
 *   "membershipId": "9c5e2b41-...",
 *   "weekStart": "2026-06-01",
 *   "totalCommits": 34,
 *   "linesAdded": 1180,
 *   "linesRemoved": 402,
 *   "filesTouched": 71,
 *   "reposTouched": 3,
 *   "projectsTouched": 2,
 *   "activeDays": 5,
 *   "prsOpened": 4,
 *   "prsMerged": 3,
 *   "reviewsSubmitted": 9,
 *   "commentsMade": 17,
 *   "avgCommitMessageLength": 56.8,
 *   "avgDailyCommits": 4.86,
 *   "consistencyScore": 78.4,
 *   "busiestDay": "2026-06-03",
 *   "mostActiveRepositoryId": "9b1e4f3a-...",
 *   "mostActiveProjectId": "2f6c8a90-...",
 *   "streakCount": 12,
 *   "intentDistribution": { "feature": 18, "bugfix": 9, "unclassified": 7 },
 *   "computedAt": "2026-06-08T00:05:00.000Z"
 * }
 */
export const WeeklyAggregateRecordSchema = z.object({
  membershipId:           z.string().uuid(),
  weekStart:              z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  totalCommits:           z.number().int(),
  linesAdded:             z.number().int(),
  linesRemoved:           z.number().int(),
  filesTouched:           z.number().int(),
  reposTouched:           z.number().int(),
  projectsTouched:        z.number().int(),
  activeDays:             z.number().int(),
  prsOpened:              z.number().int(),
  prsMerged:              z.number().int(),
  reviewsSubmitted:       z.number().int(),
  commentsMade:           z.number().int(),
  avgCommitMessageLength: z.number().nullable(),
  avgDailyCommits:        z.number(),
  consistencyScore:       z.number().nullable(),
  busiestDay:             z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  mostActiveRepositoryId: z.string().uuid().nullable(),
  mostActiveProjectId:    z.string().uuid().nullable(),
  streakCount:            z.number().int(),
  intentDistribution:     z.record(z.string(), z.number().int()),
  computedAt:             z.string().datetime(),
});
export type WeeklyAggregateRecord = z.infer<typeof WeeklyAggregateRecordSchema>;

/**
 * Full-visibility response — returned when the viewer is the developer
 * themself, or a manager/admin with `metrics_consent` granted.
 *
 * @example
 * {
 *   "visibility": "full",
 *   "membershipId": "9c5e2b41-...",
 *   "items": [ { "...": "WeeklyAggregateRecord" } ],
 *   "nextCursor": "eyJ3ZWVrU3RhcnQiOiIyMDI2LTA1LTI1In0"
 * }
 */
export const WeeklyAggregatesFullResponseSchema = z.object({
  visibility:   z.literal('full'),
  membershipId: z.string().uuid(),
  items:        z.array(WeeklyAggregateRecordSchema),
  nextCursor:   z.string().nullable(),
});

/**
 * Aggregate-only response — returned when the viewer is a manager/admin
 * and the subject has not granted `metrics_consent` (Rules §4.3: never
 * leak per-week detail, only a neutral combined range summary).
 *
 * @example
 * {
 *   "visibility": "aggregate_only",
 *   "message": "This developer has not granted individual metrics consent.",
 *   "aggregate": { "activeWeeks": 4, "totalCommits": 122, "linesAdded": 4310, "linesRemoved": 1502 }
 * }
 */
export const WeeklyAggregatesAggregateResponseSchema = z.object({
  visibility: z.literal('aggregate_only'),
  message:    z.string(),
  aggregate:  z.object({
    activeWeeks:  z.number().int(),
    totalCommits: z.number().int(),
    linesAdded:   z.number().int(),
    linesRemoved: z.number().int(),
  }),
});

export const WeeklyAggregatesListResponseSchema = z.discriminatedUnion('visibility', [
  WeeklyAggregatesFullResponseSchema,
  WeeklyAggregatesAggregateResponseSchema,
]);
export type WeeklyAggregatesListResponse = z.infer<typeof WeeklyAggregatesListResponseSchema>;
