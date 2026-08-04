/**
 * RepositoriesService — orchestrates repository selection and bot-account management.
 *
 * Rules enforced:
 * §4.7.1   Every mutating operation writes audit_log in the same transaction.
 * §8.4.8   PLAN_LIMIT_REPOS is a graceful error with upgrade_to — never crashes.
 * §5.4.3   Platform API calls (sync) happen OUTSIDE the DB transaction.
 * §10.2    Bulk upsert uses a single statement (no N+1 per repo).
 * §11.5.2  Vault retrieval for token; token never logged.
 *
 * No ConsentGuard — repository configuration is workspace-level data, not
 * individual developer data.
 */

import crypto                              from 'node:crypto';
import { AppError }                        from '../../shared/errors/codes.js';
import { getRepoLimit, nextTier }          from '../../shared/billing/plan-limits.js';
import type { DatabaseTransaction }        from '../../shared/db/types.js';
import type { SecretsVault }               from '../../shared/secrets/vault.js';
import type { WorkspaceId, UserId }        from '../../shared/types/branded.js';
import type { PlanResolver }               from '../../shared/billing/plan-limits.js';
import type { IntegrationsRepository, IntegrationId, IntegrationRow }  from '../integrations/integrations.repository.js';
import type { RepositoriesRepository, RepositoryRow, RepositoryId }    from './repositories.repository.js';
import type { BotAccountsRepository, BotAccountId }                    from './bot-accounts.repository.js';
import type { AuditRepository }            from '../audit/audit.repository.js';
import type { GitHubClient }               from '../integrations/github.client.js';
import type { GitLabClient }               from '../integrations/gitlab.client.js';
import type { WebhooksService }            from '../webhooks/webhooks.service.js';
import type { RegisterWebhookJobData }     from '../webhooks/webhook-registration.worker.js';
import type { BackfillJobData }            from '../ingestion/backfill.worker.js';
import type {
  RepositoryResponse,
  SyncRepositoriesResponse,
  UpdateRepositoryBody,
  BulkMonitorBody,
  BulkMonitorResponse,
  AddBotAccountBody,
  BotAccountResponse,
  ListRepositoriesQuery,
} from './repositories.schemas.js';

interface FetchedRepo {
  external_id:    string;
  name:           string;
  description:    string | null;
  default_branch: string | null;
  html_url:       string | null;
  is_archived:    boolean;
  is_fork:        boolean;
  is_private:     boolean;
}

export class RepositoriesService {
  constructor(
    private readonly repoRepo:              RepositoriesRepository,
    private readonly botRepo:               BotAccountsRepository,
    private readonly integrationsRepo:      IntegrationsRepository,
    private readonly auditRepo:             AuditRepository,
    private readonly vault:                 SecretsVault,
    private readonly githubClient:          GitHubClient,
    private readonly gitlabClient:          GitLabClient,
    private readonly webhooksService:       WebhooksService,
    private readonly planResolver:          PlanResolver,
    private readonly withTransaction:       DatabaseTransaction,
    private readonly enqueueRegisterWebhook: (data: RegisterWebhookJobData) => Promise<void>,
    private readonly enqueueBackfill:        (data: BackfillJobData) => Promise<void>,
    private readonly createBackfillJob:      (input: {
      workspaceId:   string;
      repositoryId:  string;
      integrationId: string;
      platform:      'github' | 'gitlab';
      depthDays:     30 | 60 | 90;
      triggerType:   'auto' | 'manual';
      triggeredBy:   string | null;
    }) => Promise<{ id: string }>,
  ) {}

  // ──────────────────────────────────────────────────────────────────────────
  // Sync repositories from platform
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Fetches the full repository list from the platform and bulk-upserts them.
   * `monitored` is NEVER overwritten — admin's selection is preserved.
   *
   * Platform I/O happens OUTSIDE the DB transaction (Rules §5.4.3).
   * The upsert and audit write are in one transaction.
   *
   * @example
   * const result = await service.sync(integrationId, workspaceId, actorUserId);
   * // → { synced: 47, added: 3, updated: 44, monitored_unchanged: 5 }
   */
  async sync(
    integrationId: IntegrationId,
    workspaceId:   WorkspaceId,
    actorUserId:   UserId,
  ): Promise<SyncRepositoriesResponse> {
    const integration = await this.integrationsRepo.findById(integrationId, workspaceId);
    if (!integration) throw new AppError('INTEGRATION_NOT_FOUND');
    if (integration.health === 'disconnected') throw new AppError('INTEGRATION_DISCONNECTED');

    // Retrieve token from vault (outside TX — I/O rule)
    const token = await this.vault.retrieve(integration.token_ref);

    // Fetch all repos from platform API (paginated, outside TX)
    const platformRepos = await this.#fetchAllRepos(integration, token);

    if (platformRepos.length === 0) {
      return { synced: 0, added: 0, updated: 0, monitored_unchanged: 0 };
    }

    // Count how many rows already existed (to report added vs updated)
    const before = await this.repoRepo.listForIntegration(integrationId, workspaceId, { pageSize: 200 });
    const existingIds = new Set(before.map(r => r.external_id));

    return this.withTransaction(async (tx) => {
      const upserted = await this.repoRepo.bulkUpsert(
        {
          workspaceId,
          integrationId,
          platform:        integration.platform,
          externalIds:     platformRepos.map(r => r.external_id),
          names:           platformRepos.map(r => r.name),
          descriptions:    platformRepos.map(r => r.description),
          defaultBranches: platformRepos.map(r => r.default_branch),
          htmlUrls:        platformRepos.map(r => r.html_url),
          isArchived:      platformRepos.map(r => r.is_archived),
          isFork:          platformRepos.map(r => r.is_fork),
          isPrivate:       platformRepos.map(r => r.is_private),
        },
        tx,
      );

      const added   = upserted.filter(r => !existingIds.has(r.external_id)).length;
      const updated = upserted.length - added;
      const monitored_unchanged = upserted.filter(r => r.monitored).length;

      await this.auditRepo.insert(
        {
          workspaceId,
          actorUserId,
          actionType:   'repository.sync',
          targetType:   'integration',
          targetId:     integrationId,
          priorState:   null,
          newState:     { synced: upserted.length, added, updated },
          metadata:     { platform: integration.platform, account: integration.external_account_name },
        },
        tx,
      );

      return { synced: upserted.length, added, updated, monitored_unchanged };
    });
  }

  // ──────────────────────────────────────────────────────────────────────────
  // List
  // ──────────────────────────────────────────────────────────────────────────

  async listForIntegration(
    integrationId: IntegrationId,
    workspaceId:   WorkspaceId,
    query:         ListRepositoriesQuery,
  ): Promise<{ items: RepositoryResponse[]; nextCursor: string | null }> {
    const cursor = this.#parseCursor(query.cursor);
    const rows   = await this.repoRepo.listForIntegration(integrationId, workspaceId, {
      monitoredFilter: query.monitored === 'true' ? true : query.monitored === 'false' ? false : undefined,
      includeArchived: query.include_archived !== 'false',
      nameSearch:      query.search,
      cursorName:      cursor?.name,
      cursorId:        cursor?.id as RepositoryId | undefined,
      pageSize:        (query.page_size ?? 50) + 1, // +1 for has-more detection
    });
    return this.#paginateRows(rows, query.page_size ?? 50);
  }

  async listForWorkspace(
    workspaceId: WorkspaceId,
    query:       ListRepositoriesQuery,
  ): Promise<{ items: RepositoryResponse[]; nextCursor: string | null }> {
    const cursor = this.#parseCursor(query.cursor);
    const rows   = await this.repoRepo.listForWorkspace(workspaceId, {
      platform:            query.platform,
      monitoredFilter:     query.monitored === 'true' ? true : query.monitored === 'false' ? false : undefined,
      includeArchived:     query.include_archived !== 'false',
      nameSearch:          query.search,
      includeDisconnected: query.include_disconnected === 'true',
      cursorName:          cursor?.name,
      cursorId:            cursor?.id as RepositoryId | undefined,
      pageSize:            (query.page_size ?? 50) + 1,
    });
    return this.#paginateRows(rows, query.page_size ?? 50);
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Monitor toggle (single repo)
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Sets monitored flag on a single repository.
   * Plan limit enforced when monitored = true (Rules §8.4.8 — graceful error).
   *
   * @example enable monitoring
   * await service.updateRepository(repoId, wsId, userId, { monitored: true });
   */
  async updateRepository(
    repositoryId: RepositoryId,
    workspaceId:  WorkspaceId,
    actorUserId:  UserId,
    body:         UpdateRepositoryBody,
  ): Promise<RepositoryResponse> {
    const current = await this.repoRepo.findById(repositoryId, workspaceId);
    if (!current) throw new AppError('REPOSITORY_NOT_FOUND');

    if (body.monitored && !current.monitored) {
      await this.#assertRepoLimit(workspaceId, 1);
    }

    const updated = await this.withTransaction(async (tx) => {
      const result = await this.repoRepo.setMonitored(repositoryId, workspaceId, body.monitored, tx);
      if (!result) throw new AppError('REPOSITORY_NOT_FOUND');

      await this.auditRepo.insert(
        {
          workspaceId,
          actorUserId,
          actionType:  body.monitored ? 'repository.monitored' : 'repository.unmonitored',
          targetType:  'repository',
          targetId:    repositoryId,
          priorState:  { monitored: current.monitored },
          newState:    { monitored: result.monitored },
          metadata:    { name: result.name, platform: result.platform },
        },
        tx,
      );

      return result;
    });

    // Webhook side-effects OUTSIDE the DB transaction (Rules §5.4.3)
    if (body.monitored && !current.monitored) {
      // Provision a pending webhook row + enqueue the registration job
      const wh = await this.webhooksService.provision(repositoryId, workspaceId, actorUserId);
      await this.enqueueRegisterWebhook({
        webhookId:    wh.id,
        workspaceId:  wh.workspace_id,
        repositoryId: wh.repository_id,
      });

      // Auto-trigger historical backfill on first monitored=true (PRD §2.3)
      try {
        const backfillJob = await this.createBackfillJob({
          workspaceId:   workspaceId as string,
          repositoryId:  repositoryId as string,
          integrationId: updated.integration_id as string,
          platform:      updated.platform as 'github' | 'gitlab',
          depthDays:     90,
          triggerType:   'auto',
          triggeredBy:   null,
        });
        await this.enqueueBackfill({ jobId: backfillJob.id, workspaceId: workspaceId as string });
      } catch {
        // Non-fatal: backfill can be triggered manually via admin API if auto-trigger fails
      }
    } else if (!body.monitored && current.monitored) {
      // Deregister the webhook from the platform when monitoring is turned off
      const webhooks = await this.webhooksService.listForRepository(repositoryId, workspaceId);
      for (const wh of webhooks) {
        if (wh.registration_status !== 'deregistered') {
          await this.webhooksService.deregister(
            wh.id as import('../webhooks/webhooks.repository.js').WebhookId,
            workspaceId,
            actorUserId,
          );
        }
      }
    }

    return this.#toResponse(updated);
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Bulk monitor
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Bulk-sets the monitored flag for multiple repositories.
   * Plan limit is checked once for the whole batch (total new monitored count).
   * Returns per-row results (207-style) — partial success is possible.
   *
   * @example select repositories for monitoring
   * await service.bulkMonitor(wsId, userId, {
   *   repository_ids: ['uuid1', 'uuid2'],
   *   monitored: true,
   * });
   */
  async bulkMonitor(
    workspaceId: WorkspaceId,
    actorUserId: UserId,
    body:        BulkMonitorBody,
  ): Promise<BulkMonitorResponse> {
    if (body.monitored) {
      // Count how many of the requested IDs are not already monitored
      // to compute the net increase for plan limit checking
      const currentlyMonitored = await this.repoRepo.countMonitored(workspaceId);
      const plan    = await this.planResolver.resolvePlan(workspaceId);
      const limit   = getRepoLimit(plan);

      if (limit !== -1) {
        // Fetch current states to determine net new
        const currentStates = await Promise.all(
          body.repository_ids.map(id => this.repoRepo.findById(id as RepositoryId, workspaceId)),
        );
        const newCount = currentStates.filter(r => r && !r.monitored).length;
        if (currentlyMonitored + newCount > limit) {
          throw new AppError('PLAN_LIMIT_REPOS', {
            limit,
            current:    currentlyMonitored,
            upgrade_to: nextTier(plan),
          });
        }
      }
    }

    const results: BulkMonitorResponse['results'] = [];

    for (const id of body.repository_ids) {
      try {
        await this.withTransaction(async (tx) => {
          const updated = await this.repoRepo.setMonitored(id as RepositoryId, workspaceId, body.monitored, tx);
          if (!updated) throw new AppError('REPOSITORY_NOT_FOUND');

          await this.auditRepo.insert(
            {
              workspaceId,
              actorUserId,
              actionType:  body.monitored ? 'repository.monitored' : 'repository.unmonitored',
              targetType:  'repository',
              targetId:    id,
              priorState:  null,
              newState:    { monitored: body.monitored },
              metadata:    { name: updated.name, bulk: true },
            },
            tx,
          );
        });
        results.push({ ok: true, repository_id: id, monitored: body.monitored });
      } catch (err) {
        if (err instanceof AppError) {
          results.push({ ok: false, repository_id: id, code: err.code, message: err.message });
        } else {
          throw err;
        }
      }
    }

    return { results };
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Bot accounts
  // ──────────────────────────────────────────────────────────────────────────

  async listBotAccounts(workspaceId: WorkspaceId): Promise<BotAccountResponse[]> {
    const rows = await this.botRepo.listForWorkspace(workspaceId);
    return rows.map(r => this.#toBotResponse(r));
  }

  async addBotAccount(
    workspaceId: WorkspaceId,
    actorUserId: UserId,
    body:        AddBotAccountBody,
  ): Promise<BotAccountResponse> {
    return this.withTransaction(async (tx) => {
      const row = await this.botRepo.insert(
        { workspaceId, identifier: body.identifier, note: body.note ?? null, createdBy: actorUserId },
        tx,
      );

      await this.auditRepo.insert(
        {
          workspaceId,
          actorUserId,
          actionType:  'bot_account.added',
          targetType:  'bot_account',
          targetId:    row.id,
          priorState:  null,
          newState:    { identifier: row.identifier },
          metadata:    { identifier: row.identifier },
        },
        tx,
      );

      return this.#toBotResponse(row);
    });
  }

  async removeBotAccount(
    botAccountId: BotAccountId,
    workspaceId:  WorkspaceId,
    actorUserId:  UserId,
  ): Promise<void> {
    const existing = await this.botRepo.findById(botAccountId, workspaceId);
    if (!existing) throw new AppError('BOT_ACCOUNT_NOT_FOUND');

    await this.withTransaction(async (tx) => {
      await this.botRepo.delete(botAccountId, workspaceId, tx);

      await this.auditRepo.insert(
        {
          workspaceId,
          actorUserId,
          actionType:  'bot_account.removed',
          targetType:  'bot_account',
          targetId:    botAccountId,
          priorState:  { identifier: existing.identifier },
          newState:    null,
          metadata:    { identifier: existing.identifier },
        },
        tx,
      );
    });
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Private helpers
  // ──────────────────────────────────────────────────────────────────────────

  /** Checks plan limit before adding new monitored repos. */
  async #assertRepoLimit(workspaceId: WorkspaceId, addingCount: number): Promise<void> {
    const plan  = await this.planResolver.resolvePlan(workspaceId);
    const limit = getRepoLimit(plan);
    if (limit === -1) return;

    const current = await this.repoRepo.countMonitored(workspaceId);
    if (current + addingCount > limit) {
      throw new AppError('PLAN_LIMIT_REPOS', {
        limit,
        current,
        upgrade_to: nextTier(plan),
      });
    }
  }

  /** Fetches all repos from the platform API using async generators. */
  async #fetchAllRepos(
    integration: IntegrationRow,
    token:       string,
  ): Promise<FetchedRepo[]> {
    const results: FetchedRepo[] = [];

    if (integration.platform === 'github') {
      const generator = integration.scope === 'personal'
        ? this.githubClient.listReposForUser(token)
        : this.githubClient.listReposForOrg(token, integration.external_account_name);

      for await (const batch of generator) {
        for (const r of batch) {
          results.push({
            external_id:    String(r.id),
            name:           r.full_name,
            description:    r.description,
            default_branch: r.default_branch,
            html_url:       r.html_url,
            is_archived:    r.archived,
            is_fork:        r.fork,
            is_private:     r.private,
          });
        }
      }
    } else {
      // GitLab
      const generator = integration.scope === 'personal'
        ? this.gitlabClient.listProjectsForUser(token, integration.token_type)
        : this.gitlabClient.listProjectsForGroup(
            token,
            integration.token_type,
            Number(integration.external_account_id),
          );

      for await (const batch of generator) {
        for (const p of batch) {
          results.push({
            external_id:    String(p.id),
            name:           p.path_with_namespace,
            description:    p.description,
            default_branch: p.default_branch ?? null,
            html_url:       p.web_url,
            is_archived:    p.archived,
            is_fork:        Boolean(p.forked_from_project),
            is_private:     p.visibility === 'private',
          });
        }
      }
    }

    return results;
  }

  #toResponse(row: RepositoryRow): RepositoryResponse {
    return {
      id:                      row.id as string,
      workspace_id:            row.workspace_id as string,
      integration_id:          row.integration_id as string,
      platform:                row.platform,
      external_id:             row.external_id,
      name:                    row.name,
      description:             row.description,
      default_branch:          row.default_branch,
      html_url:                row.html_url,
      is_archived:             row.is_archived,
      is_fork:                 row.is_fork,
      is_private:              row.is_private,
      monitored:               row.monitored,
      unmonitored_at:          row.unmonitored_at?.toISOString() ?? null,
      last_sync_at:            row.last_sync_at?.toISOString()   ?? null,
      health:                  row.health,
      created_at:              row.created_at.toISOString(),
      updated_at:              row.updated_at.toISOString(),
      integration_account_name: row.integration_account_name,
      integration_health:       row.integration_health,
    };
  }

  #toBotResponse(row: { id: unknown; workspace_id: unknown; identifier: string; note: string | null; created_by: unknown; created_at: Date }): BotAccountResponse {
    return {
      id:           row.id as string,
      workspace_id: row.workspace_id as string,
      identifier:   row.identifier,
      note:         row.note,
      created_by:   row.created_by as string,
      created_at:   row.created_at.toISOString(),
    };
  }

  #paginateRows(
    rows:     RepositoryRow[],
    pageSize: number,
  ): { items: RepositoryResponse[]; nextCursor: string | null } {
    const hasMore = rows.length > pageSize;
    const items   = rows.slice(0, pageSize).map(r => this.#toResponse(r));
    let nextCursor: string | null = null;

    if (hasMore) {
      const last = items[items.length - 1];
      if (last) {
        nextCursor = Buffer.from(JSON.stringify({ name: last.name, id: last.id })).toString('base64url');
      }
    }

    return { items, nextCursor };
  }

  #parseCursor(cursor: string | undefined): { name: string; id: string } | undefined {
    if (!cursor) return undefined;
    try {
      return JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as { name: string; id: string };
    } catch {
      return undefined;
    }
  }
}
