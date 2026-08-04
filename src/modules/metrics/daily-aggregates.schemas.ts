/**
 * daily-aggregates.schemas.ts — Zod schemas for Module 3.2 Developer Daily Aggregates API.
 *
 * Individual per-day rollups are gated by ConsentGuard (Rules §4.2): the
 * response models two shapes via a discriminated `visibility` field —
 * 'full' (named, per-day breakdown) and 'aggregate_only' (no per-day rows,
 * only a neutral range summary — Rules §4.3).
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// Query params
// ---------------------------------------------------------------------------

/**
 * Query for GET /workspaces/:workspaceId/memberships/:membershipId/daily-aggregates
 *
 * @example
 * { from: "2026-06-01", to: "2026-06-07", page_size: 14 }
 */
export const DailyAggregatesListQuerySchema = z.object({
  from:      z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD').optional(),
  to:        z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD').optional(),
  /** Opaque cursor — pass back the `nextCursor` value verbatim. */
  cursor:    z.string().optional(),
  page_size: z.coerce.number().int().min(1).max(100).default(30),
}).refine(
  (q) => !q.from || !q.to || q.from <= q.to,
  { message: '`from` must be on or before `to`', path: ['to'] },
);
export type DailyAggregatesListQuery = z.infer<typeof DailyAggregatesListQuerySchema>;

// ---------------------------------------------------------------------------
// Response schemas
// ---------------------------------------------------------------------------

/**
 * Module 3.2 developer daily aggregate record — full visibility shape.
 *
 * @example
 * {
 *   "membershipId": "9c5e2b41-...",
 *   "date": "2026-06-03",
 *   "totalCommits": 7,
 *   "linesAdded": 248,
 *   "linesRemoved": 63,
 *   "filesTouched": 19,
 *   "reposTouched": 2,
 *   "projectsTouched": 1,
 *   "activeWorkingWindow": { "firstCommitAt": "2026-06-03T13:02:11.000Z", "lastCommitAt": "2026-06-03T21:47:55.000Z" },
 *   "prsOpened": 1,
 *   "prsMerged": 1,
 *   "reviewsSubmitted": 3,
 *   "commentsMade": 5,
 *   "avgCommitMessageLength": 54.3,
 *   "intentDistribution": { "feature": 4, "bugfix": 2, "unclassified": 1 },
 *   "computedAt": "2026-06-04T02:05:00.000Z"
 * }
 */
export const DailyAggregateRecordSchema = z.object({
  membershipId:           z.string().uuid(),
  date:                   z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  totalCommits:           z.number().int(),
  linesAdded:             z.number().int(),
  linesRemoved:           z.number().int(),
  filesTouched:           z.number().int(),
  reposTouched:           z.number().int(),
  projectsTouched:        z.number().int(),
  activeWorkingWindow:    z.object({
    firstCommitAt: z.string().datetime().nullable(),
    lastCommitAt:  z.string().datetime().nullable(),
  }),
  prsOpened:              z.number().int(),
  prsMerged:              z.number().int(),
  reviewsSubmitted:       z.number().int(),
  commentsMade:           z.number().int(),
  avgCommitMessageLength: z.number().nullable(),
  intentDistribution:     z.record(z.string(), z.number().int()),
  computedAt:             z.string().datetime(),
});
export type DailyAggregateRecord = z.infer<typeof DailyAggregateRecordSchema>;

/**
 * Full-visibility response — returned when the viewer is the developer
 * themself, or a manager/admin with `metrics_consent` granted.
 *
 * @example
 * {
 *   "visibility": "full",
 *   "membershipId": "9c5e2b41-...",
 *   "items": [ { "...": "DailyAggregateRecord" } ],
 *   "nextCursor": "eyJkYXRlIjoiMjAyNi0wNi0wMSJ9"
 * }
 */
export const DailyAggregatesFullResponseSchema = z.object({
  visibility:   z.literal('full'),
  membershipId: z.string().uuid(),
  items:        z.array(DailyAggregateRecordSchema),
  nextCursor:   z.string().nullable(),
});

/**
 * Aggregate-only response — returned when the viewer is a manager/admin
 * and the subject has not granted `metrics_consent` (Rules §4.3: never
 * leak per-day detail, only a neutral combined range summary).
 *
 * @example
 * {
 *   "visibility": "aggregate_only",
 *   "message": "This developer has not granted individual metrics consent.",
 *   "aggregate": { "activeDays": 5, "totalCommits": 31, "linesAdded": 1180, "linesRemoved": 402 }
 * }
 */
export const DailyAggregatesAggregateResponseSchema = z.object({
  visibility: z.literal('aggregate_only'),
  message:    z.string(),
  aggregate:  z.object({
    activeDays:   z.number().int(),
    totalCommits: z.number().int(),
    linesAdded:   z.number().int(),
    linesRemoved: z.number().int(),
  }),
});

export const DailyAggregatesListResponseSchema = z.discriminatedUnion('visibility', [
  DailyAggregatesFullResponseSchema,
  DailyAggregatesAggregateResponseSchema,
]);
export type DailyAggregatesListResponse = z.infer<typeof DailyAggregatesListResponseSchema>;
