/**
 * team-aggregates.schemas.ts — Zod schemas for Module 3.5 Team Aggregates API.
 *
 * Team aggregates are workspace-level anonymous data (no developer names,
 * only totals, counts, and ratios). No ConsentGuard, no discriminated
 * visibility union — a single response shape, RBAC-gated only.
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// Query params
// ---------------------------------------------------------------------------

/**
 * Query for GET /workspaces/:workspaceId/team-aggregates
 *
 * @example
 * { period_type: "weekly", from: "2026-05-04", to: "2026-06-01", page_size: 12 }
 */
export const TeamAggregatesListQuerySchema = z.object({
  period_type: z.enum(['daily', 'weekly']),
  from:        z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD').optional(),
  to:          z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD').optional(),
  /** Opaque cursor — pass back the `nextCursor` value verbatim. */
  cursor:      z.string().optional(),
  page_size:   z.coerce.number().int().min(1).max(100).default(14),
}).refine(
  (q) => !q.from || !q.to || q.from <= q.to,
  { message: '`from` must be on or before `to`', path: ['to'] },
);
export type TeamAggregatesListQuery = z.infer<typeof TeamAggregatesListQuerySchema>;

// ---------------------------------------------------------------------------
// Response schemas
// ---------------------------------------------------------------------------

/**
 * Module 3.5 team aggregate record (one daily or weekly workspace rollup).
 *
 * All fields are anonymous workspace-level signals — no developer names.
 *
 * @example
 * {
 *   "periodType": "weekly",
 *   "periodStart": "2026-06-01",
 *   "periodEnd": "2026-06-07",
 *   "totalCommits": 312,
 *   "totalLinesChanged": 22400,
 *   "activeMembersCount": 8,
 *   "inactiveMembersCount": 2,
 *   "busFactor": 3,
 *   "collaborationDensity": 14,
 *   "prMergeRate": 0.82,
 *   "avgPrCycleTimeSeconds": 172800,
 *   "computedAt": "2026-06-08T00:05:00.000Z"
 * }
 */
export const TeamAggregateRecordSchema = z.object({
  periodType:               z.enum(['daily', 'weekly']),
  periodStart:              z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  periodEnd:                z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  totalCommits:             z.number().int(),
  totalLinesChanged:        z.number().int(),
  /** Members with ≥1 commit, PR, review, or comment in the period. */
  activeMembersCount:       z.number().int(),
  /** Active-status memberships minus activeMembersCount. */
  inactiveMembersCount:     z.number().int(),
  /**
   * Minimum number of members whose commits account for ≥80% of total
   * commits in the period. Null when totalCommits is 0.
   */
  busFactor:                z.number().int().nullable(),
  /**
   * Count of distinct (reviewer, author) cross-member review pairs in the
   * period where reviewer ≠ author and both identities are resolved.
   * Null when no cross-member reviews occurred.
   */
  collaborationDensity:     z.number().int().nullable(),
  /** prs_merged / prs_opened for the period. Null when prs_opened is 0. */
  prMergeRate:              z.number().nullable(),
  /** Mean opened_at→merged_at seconds over PRs merged in the period. Null if none. */
  avgPrCycleTimeSeconds:    z.number().int().nullable(),
  computedAt:               z.string().datetime(),
});
export type TeamAggregateRecord = z.infer<typeof TeamAggregateRecordSchema>;

/**
 * @example
 * {
 *   "workspaceId": "ws-uuid",
 *   "periodType": "weekly",
 *   "items": [ { "...": "TeamAggregateRecord" } ],
 *   "nextCursor": "eyJwZXJpb2RTdGFydCI6IjIwMjYtMDUtMjUifQ"
 * }
 */
export const TeamAggregatesListResponseSchema = z.object({
  workspaceId: z.string().uuid(),
  periodType:  z.enum(['daily', 'weekly']),
  items:       z.array(TeamAggregateRecordSchema),
  nextCursor:  z.string().nullable(),
});
export type TeamAggregatesListResponse = z.infer<typeof TeamAggregatesListResponseSchema>;
