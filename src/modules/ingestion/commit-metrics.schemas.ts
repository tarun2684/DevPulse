/**
 * commit-metrics.schemas.ts — Zod schemas for Module 3.1 Commit-Level Metrics API.
 *
 * Individual commit data is gated by ConsentGuard (Rules §4.2). The response
 * schema therefore models two shapes via a discriminated `visibility` field:
 * 'full' (named, full metric set) and 'aggregate_only' (no per-commit rows —
 * Rules §4.3 forbids exposing individual commit-level detail without consent).
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// Query params
// ---------------------------------------------------------------------------

/**
 * Query for GET /workspaces/:workspaceId/memberships/:membershipId/commits
 *
 * @example
 * { repository_id: "8f14e...", from: "2026-06-01", to: "2026-06-07", page_size: 20 }
 */
export const CommitMetricsListQuerySchema = z.object({
  repository_id: z.string().uuid().optional(),
  from:          z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD').optional(),
  to:            z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD').optional(),
  /** Opaque cursor — pass back the `nextCursor` value verbatim. */
  cursor:        z.string().optional(),
  page_size:     z.coerce.number().int().min(1).max(100).default(50),
}).refine(
  (q) => !q.from || !q.to || q.from <= q.to,
  { message: '`from` must be on or before `to`', path: ['to'] },
);
export type CommitMetricsListQuery = z.infer<typeof CommitMetricsListQuerySchema>;

// ---------------------------------------------------------------------------
// Response schemas
// ---------------------------------------------------------------------------

/**
 * Module 3.1 commit-level metric record — full visibility shape.
 *
 * @example
 * {
 *   "id": "3f2c1a90-...",
 *   "repositoryId": "8f14e...",
 *   "sha": "a1b2c3d4e5f6",
 *   "linesAdded": 42,
 *   "linesRemoved": 11,
 *   "netLinesChanged": 31,
 *   "filesAdded": 1,
 *   "filesModified": 3,
 *   "filesDeleted": 0,
 *   "filesRenamed": 0,
 *   "messageLength": 58,
 *   "commitHour": 14,
 *   "commitDow": 3,
 *   "branchTarget": "feature",
 *   "intentTag": "feature",
 *   "intentConfidence": 0.91,
 *   "intentLowConfidence": false,
 *   "hasIssueRef": true,
 *   "isForcePush": false,
 *   "isRevert": false,
 *   "committedAt": "2026-06-03T14:22:09.000Z"
 * }
 */
export const CommitMetricRecordSchema = z.object({
  id:                  z.string().uuid(),
  repositoryId:        z.string().uuid(),
  sha:                 z.string(),
  linesAdded:          z.number().int(),
  linesRemoved:        z.number().int(),
  netLinesChanged:     z.number().int(),
  filesAdded:          z.number().int(),
  filesModified:       z.number().int(),
  filesDeleted:        z.number().int(),
  filesRenamed:        z.number().int(),
  messageLength:       z.number().int(),
  commitHour:          z.number().int().min(0).max(23),
  commitDow:           z.number().int().min(1).max(7),
  branchTarget:        z.enum(['main', 'release', 'feature', 'hotfix', 'other']),
  intentTag:           z.enum(['feature', 'bugfix', 'refactor', 'test', 'docs', 'chore']).nullable(),
  intentConfidence:    z.number().min(0).max(1).nullable(),
  intentLowConfidence: z.boolean(),
  hasIssueRef:         z.boolean(),
  isForcePush:         z.boolean(),
  isRevert:            z.boolean(),
  committedAt:         z.string().datetime(),
});
export type CommitMetricRecord = z.infer<typeof CommitMetricRecordSchema>;

/**
 * Full-visibility response — returned when the viewer is the developer
 * themself, or a manager/admin with `metrics_consent` granted.
 *
 * @example
 * {
 *   "visibility": "full",
 *   "membershipId": "9c5e2b41-...",
 *   "items": [ { "...": "CommitMetricRecord" } ],
 *   "nextCursor": "eyJjb21taXR0ZWRfYXQiOiIyMDI2LTA2LTAzVDE0OjIyOjA5WiIsImlkIjoiM2YyYy4uLiJ9"
 * }
 */
export const CommitMetricsFullResponseSchema = z.object({
  visibility:   z.literal('full'),
  membershipId: z.string().uuid(),
  items:        z.array(CommitMetricRecordSchema),
  nextCursor:   z.string().nullable(),
});

/**
 * Aggregate-only response — returned when the viewer is a manager/admin
 * and the subject has not granted `metrics_consent` (Rules §4.3: never
 * leak per-commit detail, only a neutral combined count).
 *
 * @example
 * {
 *   "visibility": "aggregate_only",
 *   "message": "This developer has not granted individual metrics consent.",
 *   "aggregate": { "commitCount": 14, "netLinesChanged": 612 }
 * }
 */
export const CommitMetricsAggregateResponseSchema = z.object({
  visibility: z.literal('aggregate_only'),
  message:    z.string(),
  aggregate:  z.object({
    commitCount:     z.number().int(),
    netLinesChanged: z.number().int(),
  }),
});

export const CommitMetricsListResponseSchema = z.discriminatedUnion('visibility', [
  CommitMetricsFullResponseSchema,
  CommitMetricsAggregateResponseSchema,
]);
export type CommitMetricsListResponse = z.infer<typeof CommitMetricsListResponseSchema>;
