/**
 * project-aggregates.schemas.ts — Zod schemas for Module 3.4 Project Aggregates API.
 *
 * Project-level data — NOT individual developer data, so (per the user's
 * confirmed decision, see project-aggregates.repository.ts header comment)
 * there is no ConsentGuard branching and no discriminated `visibility`
 * union: a single response shape, RBAC-gated only.
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// Query params
// ---------------------------------------------------------------------------

/**
 * Query for GET /workspaces/:workspaceId/projects/:projectId/aggregates
 *
 * `period_type` selects the cadence; `from`/`to` filter on `period_start`
 * (a calendar date for 'daily', a Monday for 'weekly').
 *
 * @example
 * { period_type: "weekly", from: "2026-05-04", to: "2026-06-01", page_size: 8 }
 */
export const ProjectAggregatesListQuerySchema = z.object({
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
export type ProjectAggregatesListQuery = z.infer<typeof ProjectAggregatesListQuerySchema>;

// ---------------------------------------------------------------------------
// Response schemas
// ---------------------------------------------------------------------------

/**
 * Module 3.4 project aggregate record (one daily or weekly rollup).
 *
 * @example
 * {
 *   "projectId": "2f6c8a90-...",
 *   "periodType": "weekly",
 *   "periodStart": "2026-06-01",
 *   "periodEnd": "2026-06-07",
 *   "totalCommits": 142,
 *   "totalLinesChanged": 9830,
 *   "activeContributors": 6,
 *   "prsOpened": 11,
 *   "prsMerged": 9,
 *   "prsClosed": 1,
 *   "avgPrCycleTimeSeconds": 187200,
 *   "oldestOpenPrAgeDays": 4.2,
 *   "intentDistribution": { "feature": 61, "bugfix": 38, "refactor": 22, "unclassified": 21 },
 *   "concentrationIndex": 34.5,
 *   "computedAt": "2026-06-08T00:05:00.000Z"
 * }
 */
export const ProjectAggregateRecordSchema = z.object({
  projectId:             z.string().uuid(),
  periodType:            z.enum(['daily', 'weekly']),
  periodStart:           z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  periodEnd:             z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  totalCommits:          z.number().int(),
  totalLinesChanged:     z.number().int(),
  activeContributors:    z.number().int(),
  prsOpened:             z.number().int(),
  prsMerged:             z.number().int(),
  prsClosed:             z.number().int(),
  avgPrCycleTimeSeconds: z.number().int().nullable(),
  oldestOpenPrAgeDays:   z.number().nullable(),
  intentDistribution:    z.record(z.string(), z.number().int()),
  concentrationIndex:    z.number().nullable(),
  computedAt:            z.string().datetime(),
});
export type ProjectAggregateRecord = z.infer<typeof ProjectAggregateRecordSchema>;

/**
 * @example
 * {
 *   "projectId": "2f6c8a90-...",
 *   "periodType": "weekly",
 *   "items": [ { "...": "ProjectAggregateRecord" } ],
 *   "nextCursor": "eyJwZXJpb2RTdGFydCI6IjIwMjYtMDUtMjUifQ"
 * }
 */
export const ProjectAggregatesListResponseSchema = z.object({
  projectId:  z.string().uuid(),
  periodType: z.enum(['daily', 'weekly']),
  items:      z.array(ProjectAggregateRecordSchema),
  nextCursor: z.string().nullable(),
});
export type ProjectAggregatesListResponse = z.infer<typeof ProjectAggregatesListResponseSchema>;
