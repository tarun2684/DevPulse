/**
 * backfill.schemas.ts — Zod schemas for Module 2.3 backfill admin API.
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// Request schemas
// ---------------------------------------------------------------------------

/**
 * Body for POST /workspaces/:id/backfill/trigger
 *
 * @example
 * {
 *   "repositoryId": "550e8400-e29b-41d4-a716-446655440000",
 *   "depthDays": 90
 * }
 */
export const TriggerBackfillBodySchema = z.object({
  repositoryId: z.string().uuid(),
  depthDays:    z.union([z.literal(30), z.literal(60), z.literal(90)]).default(90),
});
export type TriggerBackfillBody = z.infer<typeof TriggerBackfillBodySchema>;

/**
 * Query params for GET /workspaces/:id/backfill/jobs
 *
 * @example ?repositoryId=550e8400-...&status=running&limit=25&offset=0
 */
export const ListBackfillJobsQuerySchema = z.object({
  repositoryId: z.string().uuid().optional(),
  status:       z.enum(['pending', 'running', 'completed', 'failed', 'cancelled']).optional(),
  limit:        z.coerce.number().int().min(1).max(100).default(25),
  offset:       z.coerce.number().int().min(0).default(0),
});
export type ListBackfillJobsQuery = z.infer<typeof ListBackfillJobsQuerySchema>;

/**
 * Body for POST /workspaces/:id/backfill/jobs/:jobId/cancel
 * (no body needed — kept as empty schema for consistency)
 */
export const CancelBackfillBodySchema = z.object({});

// ---------------------------------------------------------------------------
// Response schemas
// ---------------------------------------------------------------------------

export const BackfillJobResponseSchema = z.object({
  id:             z.string().uuid(),
  workspaceId:    z.string().uuid(),
  repositoryId:   z.string().uuid(),
  integrationId:  z.string().uuid(),
  platform:       z.enum(['github', 'gitlab']),
  depthDays:      z.number(),
  cutoffDate:     z.string().datetime(),
  status:         z.enum(['pending', 'running', 'completed', 'failed', 'cancelled']),
  triggerType:    z.enum(['auto', 'manual']),
  triggeredBy:    z.string().uuid().nullable(),
  progress: z.object({
    pagesFetched:     z.number(),
    eventsFetched:    z.number(),
    eventsIngested:   z.number(),
    eventsSkipped:    z.number(),
    commitsIngested:  z.number(),
    prsIngested:      z.number(),
    commitsDone:      z.boolean(),
    prsDone:          z.boolean(),
  }),
  rateLimitRequestsUsed:   z.number(),
  rateLimitWindowResetAt:  z.string().datetime().nullable(),
  errorMessage:   z.string().nullable(),
  retryCount:     z.number(),
  startedAt:      z.string().datetime().nullable(),
  completedAt:    z.string().datetime().nullable(),
  lastProgressAt: z.string().datetime().nullable(),
  createdAt:      z.string().datetime(),
  updatedAt:      z.string().datetime(),
});
export type BackfillJobResponse = z.infer<typeof BackfillJobResponseSchema>;

export const BackfillJobListResponseSchema = z.object({
  data:   z.array(BackfillJobResponseSchema),
  limit:  z.number(),
  offset: z.number(),
});
