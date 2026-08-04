/**
 * RepoProjectService — admin operations for repositories, projects, and exclusion rules.
 * Module 11.4.
 *
 * Rules:
 * §4.7.1  — audit log written in same transaction as every state-changing action.
 * §5.4.3  — no I/O (BullMQ enqueue, webhook calls) inside DB transactions.
 * §5.1.1  — all SQL delegated to repository; no inline SQL here.
 * §4.2    — consent guard not needed here; no individual-level data exposed
 *           (project membership lists expose names but those are admin-facing
 *           operational lists, not personal metrics — same pattern as members API).
 */

import { AppError }            from '../../shared/errors/codes.js';
import type { DatabaseTransaction } from '../../shared/db/types.js';
import type { WorkspaceId, UserId } from '../../shared/types/branded.js';
import type { AuditRepository }     from '../audit/audit.repository.js';
import type { RepoProjectRepository, RepositoryRow, ProjectRow, ProjectRepoRow, ProjectMemberRow, ExclusionRuleRow } from './repo-project.repository.js';
import type {
  ListRepositoriesQuery,
  RepositoryListResponse,
  RepositoryDetail,
  PatchRepositoryBody,
  ListProjectsQuery,
  ProjectListResponse,
  CreateProjectBody,
  PatchProjectBody,
  ProjectDetail,
  ListExclusionRulesQuery,
  CreateExclusionRuleBody,
} from './repo-project.schemas.js';

// ── Injected interfaces ───────────────────────────────────────────────────────

export interface BackfillJobData {
  jobId:       string;
  workspaceId: string;
}

export interface CreateBackfillJobInput {
  workspaceId:   string;
  repositoryId:  string;
  integrationId: string;
  platform:      'github' | 'gitlab';
  depthDays:     30 | 60 | 90;
  triggerType:   'auto' | 'manual';
  triggeredBy:   string | null;
}

export interface WebhooksService {
  listForRepository(repositoryId: string, workspaceId: WorkspaceId): Promise<Array<{ id: string; registration_status: string }>>;
  deregister(webhookId: string, workspaceId: WorkspaceId, actorUserId: UserId): Promise<void>;
}

// ── Cursor helpers ────────────────────────────────────────────────────────────

function encodeRepoCursor(name: string, id: string): string {
  return Buffer.from(JSON.stringify({ name, id })).toString('base64url');
}
function decodeRepoCursor(cursor: string): { name: string; id: string } | null {
  try {
    return JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as { name: string; id: string };
  } catch { return null; }
}

function encodeProjectCursor(name: string, id: string): string {
  return Buffer.from(JSON.stringify({ name, id })).toString('base64url');
}
function decodeProjectCursor(cursor: string): { name: string; id: string } | null {
  try {
    return JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as { name: string; id: string };
  } catch { return null; }
}

// ── Mappers ───────────────────────────────────────────────────────────────────

function mapRepository(row: RepositoryRow): RepositoryDetail {
  return {
    id:                       row.id,
    workspace_id:             row.workspace_id,
    integration_id:           row.integration_id,
    integration_account_name: row.integration_account_name,
    platform:                 row.platform,
    external_id:              row.external_id,
    name:                     row.name,
    description:              row.description,
    default_branch:           row.default_branch,
    html_url:                 row.html_url,
    is_archived:              row.is_archived,
    is_fork:                  row.is_fork,
    is_private:               row.is_private,
    monitored:                row.monitored,
    unmonitored_at:           row.unmonitored_at?.toISOString() ?? null,
    last_sync_at:             row.last_sync_at?.toISOString()   ?? null,
    health:                   (row.health ?? null) as RepositoryDetail['health'],
    created_at:               row.created_at.toISOString(),
    updated_at:               row.updated_at.toISOString(),
  };
}

function mapProject(
  row:     ProjectRow,
  repos:   ProjectRepoRow[]   = [],
  members: ProjectMemberRow[] = [],
  includeMembers = false,
  includeRepos   = false,
): ProjectDetail {
  const base: ProjectDetail = {
    id:           row.id,
    workspace_id: row.workspace_id,
    name:         row.name,
    description:  row.description,
    status:       row.status as ProjectDetail['status'],
    delete_at:    row.delete_at?.toISOString()   ?? null,
    archived_at:  row.archived_at?.toISOString() ?? null,
    created_at:   row.created_at.toISOString(),
    updated_at:   row.updated_at.toISOString(),
    member_count: row.member_count,
    repo_count:   row.repo_count,
  };
  if (includeRepos) {
    base.repos = repos.map((r) => ({
      repository_id:          r.repository_id,
      platform:               r.platform,
      external_id:            r.external_id,
      repository_name:        r.repository_name,
      repository_description: r.repository_description,
      html_url:               r.html_url,
      is_archived:            r.is_archived,
      monitored:              r.monitored,
      repository_health:      (r.repository_health ?? null) as 'healthy' | 'degraded' | 'failed' | null,
      added_by:               r.added_by,
      added_at:               r.added_at.toISOString(),
    }));
  }
  if (includeMembers) {
    base.members = members.map((m) => ({
      membership_id:     m.membership_id,
      user_id:           m.user_id,
      role:              m.role,
      membership_status: m.membership_status,
      email:             m.email,
      full_name:         m.full_name,
      added_by:          m.added_by,
      added_at:          m.added_at.toISOString(),
    }));
  }
  return base;
}

// ── Service ───────────────────────────────────────────────────────────────────

export class RepoProjectService {
  constructor(
    private readonly repo:              RepoProjectRepository,
    private readonly auditRepo:         AuditRepository,
    private readonly webhooksService:   WebhooksService,
    private readonly withTransaction:   DatabaseTransaction,
    private readonly enqueueBackfill:   (data: BackfillJobData) => Promise<void>,
    private readonly createBackfillJob: (input: CreateBackfillJobInput) => Promise<{ id: string }>,
  ) {}

  // ── Repositories ────────────────────────────────────────────────────────────

  /**
   * GET /api/v1/workspaces/:id/repositories
   * Paginated repository list with optional filters.
   * Cursor keyed on (name, id) — alphabetical stable ordering.
   */
  async listRepositories(
    workspaceId: WorkspaceId,
    query:       ListRepositoriesQuery,
  ): Promise<RepositoryListResponse> {
    const pageSize = query.limit;
    let cursorName: string | null = null;
    let cursorId:   string | null = null;

    if (query.cursor) {
      const decoded = decodeRepoCursor(query.cursor);
      if (!decoded) throw new AppError('VALIDATION_ERROR', { field: 'cursor', issue: 'Invalid cursor.' });
      cursorName = decoded.name;
      cursorId   = decoded.id;
    }

    const rows = await this.repo.listRepositories({
      workspaceId,
      platform:            query.platform             ?? null,
      monitored:           query.monitored            ?? null,
      includeArchived:     query.include_archived      ?? null,
      includeDisconnected: query.include_disconnected  ?? null,
      nameSearch:          query.search               ?? null,
      cursorName,
      cursorId,
      pageSize:            pageSize + 1,
    });

    const hasMore  = rows.length > pageSize;
    const pageRows = hasMore ? rows.slice(0, pageSize) : rows;
    const last     = pageRows[pageRows.length - 1];
    const nextCursor = hasMore && last ? encodeRepoCursor(last.name, last.id) : null;

    return {
      items:      pageRows.map(mapRepository),
      nextCursor,
    };
  }

  /**
   * GET /api/v1/repositories/:id
   */
  async getRepository(repositoryId: string, workspaceId: WorkspaceId): Promise<RepositoryDetail> {
    const row = await this.repo.findRepository(repositoryId, workspaceId);
    if (!row) throw new AppError('REPOSITORY_NOT_FOUND');
    return mapRepository(row);
  }

  /**
   * PATCH /api/v1/repositories/:id
   * Toggles `monitored`. When monitored→true, auto-triggers backfill (outside tx).
   * When monitored→false, deregisters webhooks (outside tx).
   * Audit log written in same transaction as the UPDATE.
   */
  async patchRepository(
    repositoryId: string,
    workspaceId:  WorkspaceId,
    body:         PatchRepositoryBody,
    actorUserId:  UserId,
  ): Promise<{ repository: RepositoryDetail; backfill_enqueued: boolean }> {
    const current = await this.repo.findRepository(repositoryId, workspaceId);
    if (!current) throw new AppError('REPOSITORY_NOT_FOUND');

    let updated: RepositoryRow | null = null;

    await this.withTransaction(async (tx) => {
      updated = await this.repo.updateRepository(repositoryId, workspaceId, body.monitored, tx);
      if (!updated) throw new AppError('REPOSITORY_NOT_FOUND');

      await this.auditRepo.insert(
        {
          workspaceId,
          actorUserId,
          actionType: 'repository.monitoring_changed',
          targetType: 'repository',
          targetId:   repositoryId,
          priorState: { monitored: current.monitored },
          newState:   { monitored: body.monitored },
          metadata:   { name: current.name, platform: current.platform },
        },
        tx,
      );
    });

    // Post-tx side effects (Rules §5.4.3)
    let backfill_enqueued = false;

    if (body.monitored && !current.monitored) {
      // Auto-trigger backfill when monitoring is first enabled
      try {
        const job = await this.createBackfillJob({
          workspaceId:   workspaceId as string,
          repositoryId,
          integrationId: current.integration_id,
          platform:      current.platform as 'github' | 'gitlab',
          depthDays:     90,
          triggerType:   'auto',
          triggeredBy:   actorUserId as string,
        });
        await this.enqueueBackfill({ jobId: job.id, workspaceId: workspaceId as string });
        backfill_enqueued = true;
      } catch {
        // Non-fatal: backfill can be triggered manually if auto-trigger fails
      }
    } else if (!body.monitored && current.monitored) {
      // Deregister webhooks when monitoring disabled
      const webhooks = await this.webhooksService.listForRepository(repositoryId, workspaceId);
      for (const wh of webhooks) {
        if (wh.registration_status !== 'deregistered') {
          await this.webhooksService.deregister(wh.id, workspaceId, actorUserId);
        }
      }
    }

    return { repository: mapRepository(updated!), backfill_enqueued };
  }

  /**
   * DELETE /api/v1/repositories/:id
   * Removes the repository from the workspace. Historical data is retained
   * in raw_events and aggregates. Webhooks deregistered post-tx.
   */
  async deleteRepository(
    repositoryId: string,
    workspaceId:  WorkspaceId,
    actorUserId:  UserId,
  ): Promise<void> {
    const current = await this.repo.findRepository(repositoryId, workspaceId);
    if (!current) throw new AppError('REPOSITORY_NOT_FOUND');

    // Deregister webhooks before delete (post-tx equivalent: do before, then audit inside tx)
    // We deregister first so the audit is accurate if delete fails
    const webhooks = await this.webhooksService.listForRepository(repositoryId, workspaceId);
    for (const wh of webhooks) {
      if (wh.registration_status !== 'deregistered') {
        await this.webhooksService.deregister(wh.id, workspaceId, actorUserId);
      }
    }

    // The repository row deletion cascades: exclusion_rules (per-repo), webhooks FK CASCADE,
    // project_repos FK CASCADE. Historical raw_events retained (no FK to repositories).
    await this.withTransaction(async (tx) => {
      // Audit BEFORE delete so the row's data is still available for priorState
      await this.auditRepo.insert(
        {
          workspaceId,
          actorUserId,
          actionType: 'repository.removed',
          targetType: 'repository',
          targetId:   repositoryId,
          priorState: {
            name:      current.name,
            platform:  current.platform,
            monitored: current.monitored,
          },
          newState: null,
          metadata: { integration_id: current.integration_id },
        },
        tx,
      );

      const deleted = await this.repo.deleteRepository(repositoryId, workspaceId, tx);
      if (!deleted) throw new AppError('REPOSITORY_NOT_FOUND');
    });
  }

  // ── Projects ────────────────────────────────────────────────────────────────

  /**
   * GET /api/v1/workspaces/:id/projects
   * Cursor keyed on (name, id).
   */
  async listProjects(
    workspaceId: WorkspaceId,
    query:       ListProjectsQuery,
  ): Promise<{ items: ProjectDetail[]; nextCursor: string | null }> {
    const pageSize = query.limit;
    let cursorName: string | null = null;
    let cursorId:   string | null = null;

    if (query.cursor) {
      const decoded = decodeProjectCursor(query.cursor);
      if (!decoded) throw new AppError('VALIDATION_ERROR', { field: 'cursor', issue: 'Invalid cursor.' });
      cursorName = decoded.name;
      cursorId   = decoded.id;
    }

    const rows = await this.repo.listProjects({
      workspaceId,
      statusFilter: query.status ?? null,
      cursorName,
      cursorId,
      pageSize:     pageSize + 1,
    });

    const hasMore  = rows.length > pageSize;
    const pageRows = hasMore ? rows.slice(0, pageSize) : rows;
    const last     = pageRows[pageRows.length - 1];
    const nextCursor = hasMore && last ? encodeProjectCursor(last.name, last.id) : null;

    return {
      items:      pageRows.map((r) => mapProject(r)),
      nextCursor,
    };
  }

  /**
   * POST /api/v1/workspaces/:id/projects
   */
  async createProject(
    workspaceId: WorkspaceId,
    body:        CreateProjectBody,
    actorUserId: UserId,
  ): Promise<ProjectDetail> {
    let created: ProjectRow;

    try {
      await this.withTransaction(async (tx) => {
        created = await this.repo.insertProject(workspaceId, body.name, body.description ?? null, tx);

        await this.auditRepo.insert(
          {
            workspaceId,
            actorUserId,
            actionType: 'project.created',
            targetType: 'project',
            targetId:   created!.id,
            priorState: null,
            newState:   { name: created!.name, description: created!.description },
            metadata:   {},
          },
          tx,
        );
      });
    } catch (err: unknown) {
      if ((err as { code?: string }).code === '23505') throw new AppError('PROJECT_NAME_CONFLICT');
      throw err;
    }

    return mapProject(created!);
  }

  /**
   * PATCH /api/v1/projects/:id
   * Updates name/description and applies desired-set diff for repos + members.
   * All changes committed atomically.
   */
  async patchProject(
    projectId:   string,
    workspaceId: WorkspaceId,
    body:        PatchProjectBody,
    actorUserId: UserId,
  ): Promise<{
    project:         ProjectDetail;
    repos_added:     number;
    repos_removed:   number;
    members_added:   number;
    members_removed: number;
  }> {
    const current = await this.repo.findProject(projectId, workspaceId);
    if (!current) throw new AppError('PROJECT_NOT_FOUND');
    if (current.status === 'pending_delete') throw new AppError('PROJECT_PENDING_DELETE');

    // Compute desired-set diffs outside the transaction (read-only)
    let reposToAdd:    string[] = [];
    let reposToRemove: string[] = [];
    let membersToAdd:    string[] = [];
    let membersToRemove: string[] = [];

    if (body.repository_ids !== undefined) {
      const currentRepos   = await this.repo.listProjectRepos(projectId, workspaceId);
      const currentRepoIds = new Set(currentRepos.map((r) => r.repository_id));
      const desiredRepoIds = new Set(body.repository_ids);
      reposToAdd    = body.repository_ids.filter((id) => !currentRepoIds.has(id));
      reposToRemove = currentRepos.map((r) => r.repository_id).filter((id) => !desiredRepoIds.has(id));
    }

    if (body.member_ids !== undefined) {
      const currentMembers   = await this.repo.listProjectMembers(projectId, workspaceId);
      const currentMemberIds = new Set(currentMembers.map((m) => m.membership_id));
      const desiredMemberIds = new Set(body.member_ids);
      membersToAdd    = body.member_ids.filter((id) => !currentMemberIds.has(id));
      membersToRemove = currentMembers.map((m) => m.membership_id).filter((id) => !desiredMemberIds.has(id));
    }

    let updatedRow: ProjectRow | null = null;

    try {
      await this.withTransaction(async (tx) => {
        // Update scalar fields if provided
        if (body.name !== undefined || body.description !== undefined) {
          updatedRow = await this.repo.updateProject(
            projectId,
            workspaceId,
            body.name        ?? current.name,
            body.description !== undefined ? body.description : current.description,
            tx,
          );
          if (!updatedRow) throw new AppError('PROJECT_NOT_FOUND');
        }

        // Apply repo diff
        for (const id of reposToRemove) {
          await this.repo.deleteProjectRepo(projectId, id, tx);
        }
        for (const id of reposToAdd) {
          await this.repo.insertProjectRepo(projectId, id, actorUserId as string, tx);
        }

        // Apply member diff
        for (const id of membersToRemove) {
          await this.repo.deleteProjectMember(projectId, id, tx);
        }
        for (const id of membersToAdd) {
          await this.repo.insertProjectMember(projectId, id, actorUserId as string, tx);
        }

        await this.auditRepo.insert(
          {
            workspaceId,
            actorUserId,
            actionType: 'project.updated',
            targetType: 'project',
            targetId:   projectId,
            priorState: { name: current.name, description: current.description },
            newState:   {
              name:           updatedRow?.name        ?? current.name,
              description:    updatedRow?.description ?? current.description,
              repos_added:    reposToAdd.length,
              repos_removed:  reposToRemove.length,
              members_added:  membersToAdd.length,
              members_removed: membersToRemove.length,
            },
            metadata: {},
          },
          tx,
        );
      });
    } catch (err: unknown) {
      if ((err as { code?: string }).code === '23505') throw new AppError('PROJECT_NAME_CONFLICT');
      throw err;
    }

    // Re-fetch project with updated counts + members/repos
    const finalRow = await this.repo.findProject(projectId, workspaceId);
    const finalRepos   = await this.repo.listProjectRepos(projectId, workspaceId);
    const finalMembers = await this.repo.listProjectMembers(projectId, workspaceId);

    return {
      project:         mapProject(finalRow ?? (updatedRow ?? current), finalRepos, finalMembers, true, true),
      repos_added:     reposToAdd.length,
      repos_removed:   reposToRemove.length,
      members_added:   membersToAdd.length,
      members_removed: membersToRemove.length,
    };
  }

  /**
   * POST /api/v1/projects/:id/archive
   * active → archived. Soft-terminal: no un-archive endpoint exists.
   * (restore endpoint restores from pending_delete only.)
   */
  async archiveProject(
    projectId:   string,
    workspaceId: WorkspaceId,
    actorUserId: UserId,
  ): Promise<{ project_id: string; status: 'archived'; archived_at: string }> {
    const current = await this.repo.findProject(projectId, workspaceId);
    if (!current) throw new AppError('PROJECT_NOT_FOUND');
    if (current.status === 'archived')       throw new AppError('PROJECT_ALREADY_ARCHIVED');
    if (current.status === 'pending_delete') throw new AppError('PROJECT_PENDING_DELETE');

    let result: ProjectRow | null = null;

    await this.withTransaction(async (tx) => {
      result = await this.repo.archiveProject(projectId, workspaceId, tx);
      if (!result) throw new AppError('PROJECT_NOT_FOUND');

      await this.auditRepo.insert(
        {
          workspaceId,
          actorUserId,
          actionType: 'project.archived',
          targetType: 'project',
          targetId:   projectId,
          priorState: { status: current.status },
          newState:   { status: 'archived' },
          metadata:   { name: current.name },
        },
        tx,
      );
    });

    return {
      project_id:  projectId,
      status:      'archived',
      archived_at: result!.archived_at!.toISOString(),
    };
  }

  /**
   * DELETE /api/v1/projects/:id
   * active/archived → pending_delete (30-day grace). Historical data retained.
   */
  async deleteProject(
    projectId:   string,
    workspaceId: WorkspaceId,
    actorUserId: UserId,
  ): Promise<{ project_id: string; status: 'pending_delete'; delete_at: string }> {
    const current = await this.repo.findProject(projectId, workspaceId);
    if (!current) throw new AppError('PROJECT_NOT_FOUND');
    if (current.status === 'pending_delete') throw new AppError('PROJECT_PENDING_DELETE');

    let result: ProjectRow | null = null;

    await this.withTransaction(async (tx) => {
      result = await this.repo.scheduleDelete(projectId, workspaceId, tx);
      if (!result) throw new AppError('PROJECT_NOT_FOUND');

      await this.auditRepo.insert(
        {
          workspaceId,
          actorUserId,
          actionType: 'project.delete_scheduled',
          targetType: 'project',
          targetId:   projectId,
          priorState: { status: current.status },
          newState:   { status: 'pending_delete', delete_at: result.delete_at?.toISOString() },
          metadata:   { name: current.name },
        },
        tx,
      );
    });

    return {
      project_id: projectId,
      status:     'pending_delete',
      delete_at:  result!.delete_at!.toISOString(),
    };
  }

  /**
   * POST /api/v1/projects/:id/restore
   * archived/pending_delete → active.
   */
  async restoreProject(
    projectId:   string,
    workspaceId: WorkspaceId,
    actorUserId: UserId,
  ): Promise<{ project_id: string; status: 'active' }> {
    const current = await this.repo.findProject(projectId, workspaceId);
    if (!current) throw new AppError('PROJECT_NOT_FOUND');
    if (current.status === 'active') throw new AppError('PROJECT_NOT_ARCHIVED');

    await this.withTransaction(async (tx) => {
      const result = await this.repo.restoreProject(projectId, workspaceId, tx);
      if (!result) throw new AppError('PROJECT_NOT_FOUND');

      await this.auditRepo.insert(
        {
          workspaceId,
          actorUserId,
          actionType: 'project.restored',
          targetType: 'project',
          targetId:   projectId,
          priorState: { status: current.status },
          newState:   { status: 'active' },
          metadata:   { name: current.name },
        },
        tx,
      );
    });

    return { project_id: projectId, status: 'active' };
  }

  // ── Exclusion Rules ──────────────────────────────────────────────────────────

  /**
   * GET /api/v1/workspaces/:id/exclusion-rules
   */
  async listExclusionRules(
    workspaceId: WorkspaceId,
    query:       ListExclusionRulesQuery,
  ): Promise<ExclusionRuleRow[]> {
    return this.repo.listExclusionRules({
      workspaceId,
      typeFilter:         query.type          ?? null,
      scopeFilter:        query.scope         ?? null,
      repositoryIdFilter: query.repository_id ?? null,
    });
  }

  /**
   * POST /api/v1/workspaces/:id/exclusion-rules
   */
  async createExclusionRule(
    workspaceId: WorkspaceId,
    body:        CreateExclusionRuleBody,
    actorUserId: UserId,
  ): Promise<ExclusionRuleRow> {
    let created: ExclusionRuleRow;

    try {
      await this.withTransaction(async (tx) => {
        created = await this.repo.insertExclusionRule(
          workspaceId,
          body.repository_id ?? null,
          body.type,
          body.value,
          body.description ?? null,
          actorUserId as string,
          tx,
        );

        await this.auditRepo.insert(
          {
            workspaceId,
            actorUserId,
            actionType: 'exclusion_rule.created',
            targetType: 'exclusion_rule',
            targetId:   created!.id,
            priorState: null,
            newState:   {
              type:          created!.type,
              value:         created!.value,
              repository_id: created!.repository_id,
            },
            metadata: {},
          },
          tx,
        );
      });
    } catch (err: unknown) {
      if ((err as { code?: string }).code === '23505') throw new AppError('EXCLUSION_RULE_CONFLICT');
      throw err;
    }

    return created!;
  }

  /**
   * DELETE /api/v1/exclusion-rules/:id
   */
  async deleteExclusionRule(
    ruleId:      string,
    workspaceId: WorkspaceId,
    actorUserId: UserId,
  ): Promise<void> {
    // Pre-check so we can provide a 404 (delete returns null if not found)
    const existing = await this.repo.findExclusionRule(ruleId, workspaceId);
    if (!existing) throw new AppError('EXCLUSION_RULE_NOT_FOUND');

    await this.withTransaction(async (tx) => {
      const deleted = await this.repo.deleteExclusionRule(ruleId, workspaceId, tx);
      if (!deleted) throw new AppError('EXCLUSION_RULE_NOT_FOUND');

      await this.auditRepo.insert(
        {
          workspaceId,
          actorUserId,
          actionType: 'exclusion_rule.deleted',
          targetType: 'exclusion_rule',
          targetId:   ruleId,
          priorState: {
            type:          existing.type,
            value:         existing.value,
            repository_id: existing.repository_id,
          },
          newState: null,
          metadata: {},
        },
        tx,
      );
    });
  }
}
