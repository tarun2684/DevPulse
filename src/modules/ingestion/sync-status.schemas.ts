/**
 * sync-status.schemas.ts — Zod schemas for Module 2.4 Sync Status API.
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// Request schemas
// ---------------------------------------------------------------------------

/**
 * Body for PATCH /workspaces/:id/polling-config
 *
 * @example
 * { "intervalMinutes": 15, "enabled": true }
 */
export const UpdatePollingConfigBodySchema = z.object({
  intervalMinutes: z.number().int().min(15).max(60),
  enabled:         z.boolean().optional(),
});
export type UpdatePollingConfigBody = z.infer<typeof UpdatePollingConfigBodySchema>;

/**
 * Query params for GET /workspaces/:id/sync-errors
 *
 * @example ?repositoryId=uuid&errorType=poll_failed&limit=50&offset=0
 */
export const ListSyncErrorsQuerySchema = z.object({
  repositoryId: z.string().uuid().optional(),
  errorType: z.enum([
    'poll_failed', 'api_rate_limited', 'api_auth_failed',
    'api_unavailable', 'resync_failed', 'normalization_error',
  ]).optional(),
  limit:  z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
export type ListSyncErrorsQuery = z.infer<typeof ListSyncErrorsQuerySchema>;

// ---------------------------------------------------------------------------
// Response schemas
// ---------------------------------------------------------------------------

export const RepoSyncStatusResponseSchema = z.object({
  repositoryId:    z.string().uuid(),
  workspaceId:     z.string().uuid(),
  name:            z.string(),
  platform:        z.enum(['github', 'gitlab']),
  /** Computed health badge */
  health:          z.enum(['healthy', 'degraded', 'failed']),
  lastSyncAt:      z.string().datetime().nullable(),
  webhookHealth:   z.enum(['healthy', 'degraded', 'failed']).nullable(),
  webhookFailures: z.number(),
  lastDeliveryAt:  z.string().datetime().nullable(),
});
export type RepoSyncStatusResponse = z.infer<typeof RepoSyncStatusResponseSchema>;

export const SyncErrorResponseSchema = z.object({
  id:             z.string(),
  workspaceId:    z.string().uuid(),
  repositoryId:   z.string().uuid().nullable(),
  errorType:      z.enum([
    'poll_failed', 'api_rate_limited', 'api_auth_failed',
    'api_unavailable', 'resync_failed', 'normalization_error',
  ]),
  eventType:      z.string().nullable(),
  failureReason:  z.string(),
  retryCount:     z.number(),
  platformStatus: z.number().nullable(),
  correlationId:  z.string().nullable(),
  createdAt:      z.string().datetime(),
});
export type SyncErrorResponse = z.infer<typeof SyncErrorResponseSchema>;

export const SyncErrorListResponseSchema = z.object({
  data:   z.array(SyncErrorResponseSchema),
  limit:  z.number(),
  offset: z.number(),
});

export const PollingConfigResponseSchema = z.object({
  workspaceId:          z.string().uuid(),
  intervalMinutes:      z.number(),
  enabled:              z.boolean(),
  lastPolledAt:         z.string().datetime().nullable(),
  lastDataReceivedAt:   z.string().datetime().nullable(),
  updatedAt:            z.string().datetime(),
});
export type PollingConfigResponse = z.infer<typeof PollingConfigResponseSchema>;
