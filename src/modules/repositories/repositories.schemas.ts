/**
 * Zod schemas for the repositories module (PRD §1.5).
 *
 * Covers: repository response shape, list filters, PATCH body, bulk-monitor
 * body, and bot-account CRUD.  Used by both the controller (validation) and
 * the service (response projection).
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// Repository response
// ---------------------------------------------------------------------------

export const RepositoryHealthSchema = z.enum(['healthy', 'degraded', 'failed']);

/**
 * Full repository response shape.
 * `token_ref` is never present — repository rows contain no secrets.
 */
export const RepositoryResponseSchema = z.object({
  id:                      z.string().uuid(),
  workspace_id:            z.string().uuid(),
  integration_id:          z.string().uuid(),
  platform:                z.enum(['github', 'gitlab']),
  external_id:             z.string(),
  name:                    z.string(),
  description:             z.string().nullable(),
  default_branch:          z.string().nullable(),
  html_url:                z.string().url().nullable(),
  is_archived:             z.boolean(),
  is_fork:                 z.boolean(),
  is_private:              z.boolean(),
  monitored:               z.boolean(),
  unmonitored_at:          z.string().datetime().nullable(),
  last_sync_at:            z.string().datetime().nullable(),
  health:                  RepositoryHealthSchema,
  created_at:              z.string().datetime(),
  updated_at:              z.string().datetime(),
  /** Present on workspace-level list queries. */
  integration_account_name: z.string().optional(),
  integration_health:      z.string().optional(),
});

export type RepositoryResponse = z.infer<typeof RepositoryResponseSchema>;

// ---------------------------------------------------------------------------
// Sync response
// ---------------------------------------------------------------------------

export const SyncRepositoriesResponseSchema = z.object({
  synced:   z.number().int(),   // total repos received from platform API
  added:    z.number().int(),   // newly inserted rows
  updated:  z.number().int(),   // rows refreshed (platform metadata changed)
  monitored_unchanged: z.number().int(), // confirms admin selections were preserved
});

export type SyncRepositoriesResponse = z.infer<typeof SyncRepositoriesResponseSchema>;

// ---------------------------------------------------------------------------
// PATCH /repositories/:repositoryId
// ---------------------------------------------------------------------------

/**
 * @example enable monitoring
 * { "monitored": true }
 *
 * @example disable monitoring
 * { "monitored": false }
 */
export const UpdateRepositoryBodySchema = z.object({
  monitored: z.boolean(),
}).strict();

export type UpdateRepositoryBody = z.infer<typeof UpdateRepositoryBodySchema>;

// ---------------------------------------------------------------------------
// POST /workspaces/:wsId/repositories/bulk-monitor
// ---------------------------------------------------------------------------

/**
 * Bulk-sets the monitored flag for a list of repositories.
 * Plan limits are enforced when monitored = true.
 *
 * @example select a batch of repos to monitor
 * { "repository_ids": ["uuid1", "uuid2"], "monitored": true }
 *
 * @example unmonitor all
 * { "repository_ids": ["uuid1", "uuid2"], "monitored": false }
 */
export const BulkMonitorBodySchema = z.object({
  repository_ids: z.array(z.string().uuid()).min(1).max(100),
  monitored:      z.boolean(),
});

export type BulkMonitorBody = z.infer<typeof BulkMonitorBodySchema>;

/**
 * Per-row result for bulk-monitor operation.
 * Returns success/error per repo so the UI can show partial failures
 * without aborting the whole batch (e.g. plan limit hit mid-batch).
 */
export const BulkMonitorRowResultSchema = z.discriminatedUnion('ok', [
  z.object({
    ok:            z.literal(true),
    repository_id: z.string().uuid(),
    monitored:     z.boolean(),
  }),
  z.object({
    ok:            z.literal(false),
    repository_id: z.string().uuid(),
    code:          z.string(),
    message:       z.string(),
  }),
]);

export const BulkMonitorResponseSchema = z.object({
  results: z.array(BulkMonitorRowResultSchema),
});

export type BulkMonitorResponse = z.infer<typeof BulkMonitorResponseSchema>;

// ---------------------------------------------------------------------------
// List query params
// ---------------------------------------------------------------------------

export const ListRepositoriesQuerySchema = z.object({
  monitored:           z.enum(['true', 'false']).optional(),
  include_archived:    z.enum(['true', 'false']).optional().default('true'),
  platform:            z.enum(['github', 'gitlab']).optional(),
  search:              z.string().max(100).optional(),
  include_disconnected: z.enum(['true', 'false']).optional().default('false'),
  cursor:              z.string().optional(),
  page_size:           z.coerce.number().int().min(1).max(200).optional().default(50),
});

export type ListRepositoriesQuery = z.infer<typeof ListRepositoriesQuerySchema>;

// ---------------------------------------------------------------------------
// Bot accounts
// ---------------------------------------------------------------------------

/**
 * @example
 * { "identifier": "dependabot[bot]", "note": "GitHub Dependabot — auto PRs" }
 */
export const AddBotAccountBodySchema = z.object({
  identifier: z.string().min(1).max(255).trim(),
  note:       z.string().max(500).optional(),
});

export type AddBotAccountBody = z.infer<typeof AddBotAccountBodySchema>;

export const BotAccountResponseSchema = z.object({
  id:           z.string().uuid(),
  workspace_id: z.string().uuid(),
  identifier:   z.string(),
  note:         z.string().nullable(),
  created_by:   z.string().uuid(),
  created_at:   z.string().datetime(),
});

export type BotAccountResponse = z.infer<typeof BotAccountResponseSchema>;
