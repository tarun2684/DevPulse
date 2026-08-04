/**
 * Zod schemas for the storage/retention admin API (PRD §2.7).
 * No consent guard — these are aggregate system-level statistics.
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// Storage statistics response
// ---------------------------------------------------------------------------

export const PartitionInfoSchema = z.object({
  partition_name:      z.string(),
  partition_bound:     z.string(),
  size_pretty:         z.string().nullable(),
  estimated_row_count: z.number().int(),
});

export const StorageStatsResponseSchema = z.object({
  workspace_id:        z.string().uuid(),
  retention_months:    z.number().int(),
  cutoff_date:         z.string().datetime(),
  raw_event_count:     z.number().int(),
  oldest_event_at:     z.string().datetime().nullable(),
  partition_count:     z.number().int(),
  partitions:          z.array(PartitionInfoSchema),
  last_retention_run:  z.object({
    status:             z.string(),
    raw_events_deleted: z.number().int(),
    completed_at:       z.string().datetime().nullable(),
  }).nullable(),
});

export type StorageStatsResponse = z.infer<typeof StorageStatsResponseSchema>;

// ---------------------------------------------------------------------------
// Retention job history response
// ---------------------------------------------------------------------------

export const RetentionJobResponseSchema = z.object({
  id:                  z.string().uuid(),
  workspace_id:        z.string().uuid().nullable(),
  run_type:            z.enum(['scheduled', 'manual', 'partition_create', 'partition_drop']),
  status:              z.enum(['running', 'completed', 'failed']),
  cutoff_date:         z.string().datetime().nullable(),
  raw_events_deleted:  z.number().int(),
  partitions_created:  z.number().int(),
  partitions_dropped:  z.number().int(),
  error_message:       z.string().nullable(),
  started_at:          z.string().datetime(),
  completed_at:        z.string().datetime().nullable(),
});

export const RetentionJobListResponseSchema = z.object({
  items:      z.array(RetentionJobResponseSchema),
  nextCursor: z.string().nullable(),
});

export type RetentionJobResponse = z.infer<typeof RetentionJobResponseSchema>;

// ---------------------------------------------------------------------------
// Manual trigger request
// ---------------------------------------------------------------------------

/**
 * POST /workspaces/:wsId/retention/trigger body.
 * @example {} — no fields required; triggers immediately
 */
export const TriggerRetentionBodySchema = z.object({}).strict();

export const TriggerRetentionResponseSchema = z.object({
  job_id:     z.string().uuid(),
  status:     z.literal('queued'),
  message:    z.string(),
});

// ---------------------------------------------------------------------------
// Query params
// ---------------------------------------------------------------------------

export const ListRetentionJobsQuerySchema = z.object({
  include_partition_ops: z.enum(['true', 'false']).optional().default('false'),
  page_size:             z.coerce.number().int().min(1).max(50).optional().default(20),
});
