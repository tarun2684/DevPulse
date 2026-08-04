/**
 * Repositories controller — route handlers for PRD Module 1.5.
 *
 * Route map (all under /api/v1):
 *   POST   /integrations/:integrationId/repositories/sync        syncRepositories
 *   GET    /integrations/:integrationId/repositories             listForIntegration
 *   GET    /workspaces/:workspaceId/repositories                 listForWorkspace
 *   PATCH  /repositories/:repositoryId                          updateRepository
 *   POST   /workspaces/:workspaceId/repositories/bulk-monitor    bulkMonitor
 *   GET    /workspaces/:workspaceId/bot-accounts                 listBotAccounts
 *   POST   /workspaces/:workspaceId/bot-accounts                 addBotAccount
 *   DELETE /bot-accounts/:botAccountId                           removeBotAccount
 *
 * Access control:
 *   sync, PATCH, bulk-monitor, bot-accounts mutate: admin only
 *   list endpoints:                                 admin + manager
 *
 * No ConsentGuard — repositories are workspace-level configuration, not
 * individual developer data.
 *
 * Plan limit handling: PLAN_LIMIT_REPOS is caught and returned as a graceful
 * error response — never crashes (Rules §8.4.8).
 */

import { z }                             from 'zod';
import { AppError, buildErrorEnvelope }  from '../../shared/errors/codes.js';
import type { Request, Response }        from '../http/types.js';
import type { RepositoriesService }      from './repositories.service.js';
import type { RepositoryId }             from './repositories.repository.js';
import type { BotAccountId }             from './bot-accounts.repository.js';
import type { IntegrationId }            from '../integrations/integrations.repository.js';
import type { WorkspaceId, UserId }      from '../../shared/types/branded.js';
import {
  UpdateRepositoryBodySchema,
  BulkMonitorBodySchema,
  AddBotAccountBodySchema,
  ListRepositoriesQuerySchema,
} from './repositories.schemas.js';

// ---------------------------------------------------------------------------
// Path param schemas
// ---------------------------------------------------------------------------

const IntegrationIdParam  = z.object({ integrationId:  z.string().uuid() });
const WorkspaceIdParam    = z.object({ workspaceId:     z.string().uuid() });
const RepositoryIdParam   = z.object({ repositoryId:    z.string().uuid() });
const BotAccountIdParam   = z.object({ botAccountId:    z.string().uuid() });

// ---------------------------------------------------------------------------
// POST /integrations/:integrationId/repositories/sync
// Auth: admin
// ---------------------------------------------------------------------------

/**
 * @openapi POST /api/v1/integrations/{integrationId}/repositories/sync
 * Fetches the current repository list from the platform API and bulk-upserts
 * it.  The admin's `monitored` selections are always preserved (never
 * overwritten).  Returns a summary of how many repos were added/updated.
 *
 * @example
 * POST /api/v1/integrations/int-uuid/repositories/sync
 * → 200 { synced: 47, added: 3, updated: 44, monitored_unchanged: 5 }
 */
export async function syncRepositories(
  req: Request,
  res: Response,
  service: RepositoriesService,
): Promise<void> {
  const { integrationId } = IntegrationIdParam.parse(req.params);
  const workspaceId       = req.activeMembership.workspaceId as WorkspaceId;
  const actorUserId       = req.user.userId as UserId;

  const result = await service.sync(integrationId as IntegrationId, workspaceId, actorUserId);
  res.status(200).json(result);
}

// ---------------------------------------------------------------------------
// GET /integrations/:integrationId/repositories
// Auth: admin, manager
// ---------------------------------------------------------------------------

/**
 * @openapi GET /api/v1/integrations/{integrationId}/repositories
 * Lists repositories for a specific integration with optional filters.
 * Cursor-paginated (max 200 per page).
 *
 * @example filter to monitored only
 * GET /api/v1/integrations/int-uuid/repositories?monitored=true
 *
 * @example exclude archived
 * GET /api/v1/integrations/int-uuid/repositories?include_archived=false
 *
 * @example search by name
 * GET /api/v1/integrations/int-uuid/repositories?search=acme
 */
export async function listForIntegration(
  req: Request,
  res: Response,
  service: RepositoriesService,
): Promise<void> {
  const { integrationId } = IntegrationIdParam.parse(req.params);
  const workspaceId       = req.activeMembership.workspaceId as WorkspaceId;
  const query             = ListRepositoriesQuerySchema.parse(req.query);

  const result = await service.listForIntegration(
    integrationId as IntegrationId,
    workspaceId,
    query,
  );
  res.status(200).json(result);
}

// ---------------------------------------------------------------------------
// GET /workspaces/:workspaceId/repositories
// Auth: admin, manager
// ---------------------------------------------------------------------------

/**
 * @openapi GET /api/v1/workspaces/{workspaceId}/repositories
 * Lists all repositories across all integrations in the workspace.
 * Useful for the unified repository management view.
 *
 * @example all monitored, GitHub only
 * GET /api/v1/workspaces/ws-uuid/repositories?monitored=true&platform=github
 */
export async function listForWorkspace(
  req: Request,
  res: Response,
  service: RepositoriesService,
): Promise<void> {
  const { workspaceId } = WorkspaceIdParam.parse(req.params);
  const query           = ListRepositoriesQuerySchema.parse(req.query);

  const result = await service.listForWorkspace(workspaceId as WorkspaceId, query);
  res.status(200).json(result);
}

// ---------------------------------------------------------------------------
// PATCH /repositories/:repositoryId
// Auth: admin
// ---------------------------------------------------------------------------

/**
 * @openapi PATCH /api/v1/repositories/{repositoryId}
 * Toggles monitoring for a single repository.
 * Returns 403 PLAN_LIMIT_REPOS when the workspace is on the Free plan and
 * already has 1 monitored repo.
 *
 * @example enable monitoring
 * PATCH /api/v1/repositories/repo-uuid
 * { "monitored": true }
 *
 * @example disable monitoring (historical data retained)
 * PATCH /api/v1/repositories/repo-uuid
 * { "monitored": false }
 */
export async function updateRepository(
  req: Request,
  res: Response,
  service: RepositoriesService,
): Promise<void> {
  const { repositoryId } = RepositoryIdParam.parse(req.params);
  const workspaceId      = req.activeMembership.workspaceId as WorkspaceId;
  const actorUserId      = req.user.userId as UserId;
  const body             = UpdateRepositoryBodySchema.parse(req.body);

  const result = await service.updateRepository(
    repositoryId as RepositoryId,
    workspaceId,
    actorUserId,
    body,
  );
  res.status(200).json(result);
}

// ---------------------------------------------------------------------------
// POST /workspaces/:workspaceId/repositories/bulk-monitor
// Auth: admin
// ---------------------------------------------------------------------------

/**
 * @openapi POST /api/v1/workspaces/{workspaceId}/repositories/bulk-monitor
 * Bulk-sets the monitored flag for up to 100 repositories.
 * Plan limit is checked once for the whole batch before processing.
 * Returns per-row results; HTTP 201 when all succeed, 207 for mixed results.
 *
 * @example select initial repositories to monitor
 * POST /api/v1/workspaces/ws-uuid/repositories/bulk-monitor
 * { "repository_ids": ["uuid1", "uuid2", "uuid3"], "monitored": true }
 */
export async function bulkMonitor(
  req: Request,
  res: Response,
  service: RepositoriesService,
): Promise<void> {
  const { workspaceId } = WorkspaceIdParam.parse(req.params);
  const actorUserId     = req.user.userId as UserId;
  const body            = BulkMonitorBodySchema.parse(req.body);

  const result  = await service.bulkMonitor(workspaceId as WorkspaceId, actorUserId, body);
  const allOk   = result.results.every(r => r.ok);
  const anyOk   = result.results.some(r => r.ok);
  const status  = allOk ? 200 : anyOk ? 207 : 400;
  res.status(status).json(result);
}

// ---------------------------------------------------------------------------
// GET /workspaces/:workspaceId/bot-accounts
// Auth: admin
// ---------------------------------------------------------------------------

/**
 * @openapi GET /api/v1/workspaces/{workspaceId}/bot-accounts
 * Lists all bot-account flags for the workspace.
 *
 * @example
 * GET /api/v1/workspaces/ws-uuid/bot-accounts
 * → 200 { items: [{ id, identifier: "dependabot[bot]", note: "...", ... }] }
 */
export async function listBotAccounts(
  req: Request,
  res: Response,
  service: RepositoriesService,
): Promise<void> {
  const { workspaceId } = WorkspaceIdParam.parse(req.params);
  const items           = await service.listBotAccounts(workspaceId as WorkspaceId);
  res.status(200).json({ items });
}

// ---------------------------------------------------------------------------
// POST /workspaces/:workspaceId/bot-accounts
// Auth: admin
// ---------------------------------------------------------------------------

/**
 * @openapi POST /api/v1/workspaces/{workspaceId}/bot-accounts
 * Flags a git username or email as an automated account.
 * Commits from this identifier are excluded from developer metrics.
 * Returns 409 BOT_ACCOUNT_ALREADY_EXISTS if the identifier is already flagged.
 *
 * @example
 * POST /api/v1/workspaces/ws-uuid/bot-accounts
 * { "identifier": "dependabot[bot]", "note": "GitHub Dependabot" }
 */
export async function addBotAccount(
  req: Request,
  res: Response,
  service: RepositoriesService,
): Promise<void> {
  const { workspaceId } = WorkspaceIdParam.parse(req.params);
  const actorUserId     = req.user.userId as UserId;
  const body            = AddBotAccountBodySchema.parse(req.body);

  const result = await service.addBotAccount(workspaceId as WorkspaceId, actorUserId, body);
  res.status(201).json(result);
}

// ---------------------------------------------------------------------------
// DELETE /bot-accounts/:botAccountId
// Auth: admin
// ---------------------------------------------------------------------------

/**
 * @openapi DELETE /api/v1/bot-accounts/{botAccountId}
 * Removes a bot-account flag.  Returns 204 on success.
 */
export async function removeBotAccount(
  req: Request,
  res: Response,
  service: RepositoriesService,
): Promise<void> {
  const { botAccountId } = BotAccountIdParam.parse(req.params);
  const workspaceId      = req.activeMembership.workspaceId as WorkspaceId;
  const actorUserId      = req.user.userId as UserId;

  await service.removeBotAccount(botAccountId as BotAccountId, workspaceId, actorUserId);
  res.status(204).end();
}

// ---------------------------------------------------------------------------
// Error handler
// ---------------------------------------------------------------------------

export function repositoriesErrorHandler(err: unknown, req: Request, res: Response): void {
  const correlationId = (req.headers?.['x-correlation-id'] as string) ?? 'unknown';
  if (err instanceof AppError) {
    res.status(err.status).json(buildErrorEnvelope(err, correlationId));
    return;
  }
  if (err instanceof z.ZodError) {
    const appErr = new AppError('VALIDATION_ERROR', { issues: err.issues });
    res.status(400).json(buildErrorEnvelope(appErr, correlationId));
    return;
  }
  res.status(500).json(buildErrorEnvelope(new AppError('INTERNAL_ERROR'), correlationId));
}
