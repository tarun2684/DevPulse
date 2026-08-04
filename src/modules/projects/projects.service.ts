/**
 * ProjectsService — orchestrates project lifecycle, member/repo assignment.
 *
 * Rules enforced:
 * §4.7.1  Every mutating operation writes audit_log in the same transaction.
 * §7.7    No SQL in this layer; all queries go through repositories.
 * No ConsentGuard — project configuration is workspace admin data, not
 * individual developer metrics.
 *
 * Pseudonymisation:
 *   The `pseudonymise` flag from the workspace affects the project-member
 *   list endpoint (full_name and email nulled out when true).
 *   For 1.7 the flag is accepted as a parameter injected by the controller
 *   after looking up the workspace; Phase 18 (Settings) wires it end-to-end.
 */

import { AppError }                       from '../../shared/errors/codes.js';
import type { DatabaseTransaction }       from '../../shared/db/types.js';
import type { WorkspaceId, UserId, MembershipId } from '../../shared/types/branded.js';
import type { RepositoryId }              from '../repositories/repositories.repository.js';
import type { ProjectsRepository, ProjectId, ProjectRow } from './projects.repository.js';
import type { ProjectMembersRepository }  from './project-members.repository.js';
import type { ProjectReposRepository }    from './project-repos.repository.js';
import type { AuditRepository }           from '../audit/audit.repository.js';
import type {
  CreateProjectBody,
  UpdateProjectBody,
  ProjectResponse,
  ProjectListResponseSchema,
  ProjectMemberResponse,
  ProjectRepoResponse,
  ListProjectsQuery,
  ProjectStatus,
} from './projects.schemas.js';

export class ProjectsService {
  constructor(
    private readonly projectsRepo:  ProjectsRepository,
    private readonly membersRepo:   ProjectMembersRepository,
    private readonly reposRepo:     ProjectReposRepository,
    private readonly auditRepo:     AuditRepository,
    private readonly withTx:        DatabaseTransaction,
  ) {}

  // ──────────────────────────────────────────────────────────────────────────
  // Project CRUD
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Creates a new project in the workspace.
   * Name uniqueness is enforced by the partial unique index; a Postgres 23505
   * error is caught and mapped to PROJECT_NAME_CONFLICT.
   *
   * @example
   * await projectsService.create(wsId, userId, { name: 'Payments API' });
   */
  async create(
    workspaceId: WorkspaceId,
    actorUserId: UserId,
    body:        CreateProjectBody,
  ): Promise<ProjectResponse> {
    return this.withTx(async (tx) => {
      let row: ProjectRow;
      try {
        row = await this.projectsRepo.insert(
          { workspaceId, name: body.name, description: body.description ?? null },
          tx,
        );
      } catch (err: unknown) {
        if ((err as { code?: string }).code === '23505') {
          throw new AppError('PROJECT_NAME_CONFLICT', { name: body.name });
        }
        throw err;
      }

      await this.auditRepo.insert(
        {
          workspaceId,
          actorUserId,
          actionType:  'project.created',
          targetType:  'project',
          targetId:    row.id,
          priorState:  null,
          newState:    { name: row.name, description: row.description },
          metadata:    {},
        },
        tx,
      );

      return this.#toResponse(row);
    });
  }

  async getById(id: ProjectId, workspaceId: WorkspaceId): Promise<ProjectResponse> {
    const row = await this.projectsRepo.findById(id, workspaceId);
    if (!row) throw new AppError('PROJECT_NOT_FOUND');
    return this.#toResponse(row);
  }

  async listForWorkspace(
    workspaceId: WorkspaceId,
    query:       ListProjectsQuery,
  ): Promise<{ items: ProjectResponse[]; nextCursor: string | null }> {
    const cursor   = this.#parseCursor(query.cursor);
    const pageSize = (query.page_size ?? 50) + 1;

    const rows = await this.projectsRepo.listForWorkspace(
      workspaceId,
      query.status ?? null,
      cursor?.name ?? null,
      cursor?.id   as ProjectId | null ?? null,
      pageSize,
    );

    const hasMore = rows.length > (query.page_size ?? 50);
    const items   = rows.slice(0, query.page_size ?? 50).map(r => this.#toResponse(r));
    let nextCursor: string | null = null;
    if (hasMore) {
      const last = items[items.length - 1];
      if (last) nextCursor = Buffer.from(JSON.stringify({ name: last.name, id: last.id })).toString('base64url');
    }
    return { items, nextCursor };
  }

  /**
   * Updates name and/or description.
   *
   * @example rename
   * await projectsService.update(projectId, wsId, userId, { name: 'Payments Platform' });
   */
  async update(
    id:          ProjectId,
    workspaceId: WorkspaceId,
    actorUserId: UserId,
    body:        UpdateProjectBody,
  ): Promise<ProjectResponse> {
    const current = await this.projectsRepo.findById(id, workspaceId);
    if (!current) throw new AppError('PROJECT_NOT_FOUND');
    if (current.status === 'pending_delete') throw new AppError('PROJECT_PENDING_DELETE');

    const newName = body.name ?? current.name;
    const newDesc = 'description' in body ? (body.description ?? null) : current.description;

    return this.withTx(async (tx) => {
      let updated;
      try {
        updated = await this.projectsRepo.update(id, workspaceId, newName, newDesc, tx);
      } catch (err: unknown) {
        if ((err as { code?: string }).code === '23505') {
          throw new AppError('PROJECT_NAME_CONFLICT', { name: newName });
        }
        throw err;
      }
      if (!updated) throw new AppError('PROJECT_NOT_FOUND');

      await this.auditRepo.insert(
        {
          workspaceId,
          actorUserId,
          actionType:  'project.updated',
          targetType:  'project',
          targetId:    id,
          priorState:  { name: current.name, description: current.description },
          newState:    { name: updated.name, description: updated.description },
          metadata:    { changed_fields: Object.keys(body) },
        },
        tx,
      );

      // Re-fetch with counts
      const fresh = await this.projectsRepo.findById(id, workspaceId, tx);
      return this.#toResponse(fresh ?? updated);
    });
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Lifecycle
  // ──────────────────────────────────────────────────────────────────────────

  async archive(id: ProjectId, workspaceId: WorkspaceId, actorUserId: UserId): Promise<ProjectResponse> {
    const current = await this.projectsRepo.findById(id, workspaceId);
    if (!current) throw new AppError('PROJECT_NOT_FOUND');
    if (current.status === 'archived')       throw new AppError('PROJECT_ALREADY_ARCHIVED');
    if (current.status === 'pending_delete') throw new AppError('PROJECT_PENDING_DELETE');

    return this.withTx(async (tx) => {
      const updated = await this.projectsRepo.archive(id, workspaceId, tx);
      if (!updated) throw new AppError('PROJECT_NOT_FOUND');

      await this.auditRepo.insert(
        { workspaceId, actorUserId, actionType: 'project.archived', targetType: 'project', targetId: id,
          priorState: { status: 'active' }, newState: { status: 'archived' }, metadata: {} },
        tx,
      );

      return this.#toResponse({ ...updated, member_count: current.member_count, repo_count: current.repo_count });
    });
  }

  /**
   * Restores from archived or pending_delete → active.
   * Cancels a pending deletion if called before the grace period expires.
   */
  async restore(id: ProjectId, workspaceId: WorkspaceId, actorUserId: UserId): Promise<ProjectResponse> {
    const current = await this.projectsRepo.findById(id, workspaceId);
    if (!current) throw new AppError('PROJECT_NOT_FOUND');
    if (current.status === 'active') throw new AppError('PROJECT_NOT_ARCHIVED');

    return this.withTx(async (tx) => {
      const updated = await this.projectsRepo.restore(id, workspaceId, tx);
      if (!updated) throw new AppError('PROJECT_NOT_FOUND');

      await this.auditRepo.insert(
        { workspaceId, actorUserId, actionType: 'project.restored', targetType: 'project', targetId: id,
          priorState: { status: current.status }, newState: { status: 'active' }, metadata: {} },
        tx,
      );

      return this.#toResponse({ ...updated, member_count: current.member_count, repo_count: current.repo_count });
    });
  }

  /**
   * Schedules a project for deletion after 30 days.
   * Can be reversed with restore() before the grace period expires.
   */
  async scheduleDelete(id: ProjectId, workspaceId: WorkspaceId, actorUserId: UserId): Promise<ProjectResponse> {
    const current = await this.projectsRepo.findById(id, workspaceId);
    if (!current) throw new AppError('PROJECT_NOT_FOUND');
    if (current.status === 'pending_delete') throw new AppError('PROJECT_PENDING_DELETE');

    return this.withTx(async (tx) => {
      const updated = await this.projectsRepo.scheduleDelete(id, workspaceId, tx);
      if (!updated) throw new AppError('PROJECT_NOT_FOUND');

      await this.auditRepo.insert(
        { workspaceId, actorUserId, actionType: 'project.delete_scheduled', targetType: 'project', targetId: id,
          priorState: { status: current.status }, newState: { status: 'pending_delete', delete_at: updated.delete_at?.toISOString() },
          metadata: {} },
        tx,
      );

      return this.#toResponse({ ...updated, member_count: current.member_count, repo_count: current.repo_count });
    });
  }

  /**
   * Hard-deletes a single project.
   * Called by the projects.hard_delete worker after the grace period expires.
   * actorUserId is null for system-triggered deletes.
   */
  async hardDelete(id: ProjectId, workspaceId: WorkspaceId, actorUserId: UserId | null): Promise<void> {
    const current = await this.projectsRepo.findById(id, workspaceId);
    if (!current) return; // already gone — idempotent

    await this.withTx(async (tx) => {
      const deleted = await this.projectsRepo.hardDelete(id, tx);
      if (!deleted) return; // grace period not yet reached, or already deleted

      await this.auditRepo.insert(
        { workspaceId, actorUserId, actionType: 'project.hard_deleted', targetType: 'project', targetId: id,
          priorState: { name: current.name, status: 'pending_delete' }, newState: null,
          metadata: { delete_at: current.delete_at?.toISOString() } },
        tx,
      );
    });
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Members
  // ──────────────────────────────────────────────────────────────────────────

  async addMember(
    projectId:    ProjectId,
    membershipId: MembershipId,
    workspaceId:  WorkspaceId,
    actorUserId:  UserId,
  ): Promise<ProjectMemberResponse> {
    const project = await this.projectsRepo.findById(projectId, workspaceId);
    if (!project) throw new AppError('PROJECT_NOT_FOUND');
    if (project.status === 'pending_delete') throw new AppError('PROJECT_PENDING_DELETE');

    return this.withTx(async (tx) => {
      let row;
      try {
        row = await this.membersRepo.insert({ projectId, membershipId, addedBy: actorUserId as string }, tx);
      } catch (err: unknown) {
        if ((err as { code?: string }).code === '23505') {
          throw new AppError('PROJECT_MEMBER_ALREADY_EXISTS', { membershipId });
        }
        throw err;
      }

      await this.auditRepo.insert(
        { workspaceId, actorUserId, actionType: 'project.member_added', targetType: 'project', targetId: projectId,
          priorState: null, newState: { membership_id: membershipId }, metadata: {} },
        tx,
      );

      // Re-fetch with full user info for the response
      const members = await this.membersRepo.listForProject(projectId, workspaceId, tx);
      const added   = members.find(m => m.membership_id === membershipId);
      if (!added) throw new Error('member not found after insert');

      return this.#toMemberResponse(added, false);
    });
  }

  async removeMember(
    projectId:    ProjectId,
    membershipId: MembershipId,
    workspaceId:  WorkspaceId,
    actorUserId:  UserId,
  ): Promise<void> {
    const project = await this.projectsRepo.findById(projectId, workspaceId);
    if (!project) throw new AppError('PROJECT_NOT_FOUND');

    return this.withTx(async (tx) => {
      const deleted = await this.membersRepo.delete(projectId, membershipId, workspaceId, tx);
      if (!deleted) throw new AppError('PROJECT_MEMBER_NOT_FOUND');

      await this.auditRepo.insert(
        { workspaceId, actorUserId, actionType: 'project.member_removed', targetType: 'project', targetId: projectId,
          priorState: { membership_id: membershipId }, newState: null, metadata: {} },
        tx,
      );
    });
  }

  async listMembers(
    projectId:    ProjectId,
    workspaceId:  WorkspaceId,
    pseudonymise: boolean,
  ): Promise<ProjectMemberResponse[]> {
    const project = await this.projectsRepo.findById(projectId, workspaceId);
    if (!project) throw new AppError('PROJECT_NOT_FOUND');
    const rows = await this.membersRepo.listForProject(projectId, workspaceId);
    return rows.map(r => this.#toMemberResponse(r, pseudonymise));
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Repositories
  // ──────────────────────────────────────────────────────────────────────────

  async addRepository(
    projectId:    ProjectId,
    repositoryId: RepositoryId,
    workspaceId:  WorkspaceId,
    actorUserId:  UserId,
  ): Promise<ProjectRepoResponse> {
    const project = await this.projectsRepo.findById(projectId, workspaceId);
    if (!project) throw new AppError('PROJECT_NOT_FOUND');
    if (project.status === 'pending_delete') throw new AppError('PROJECT_PENDING_DELETE');

    return this.withTx(async (tx) => {
      let row;
      try {
        row = await this.reposRepo.insert({ projectId, repositoryId, addedBy: actorUserId as string }, tx);
      } catch (err: unknown) {
        if ((err as { code?: string }).code === '23505') {
          throw new AppError('PROJECT_REPO_ALREADY_EXISTS', { repositoryId });
        }
        if ((err as { code?: string }).code === '23503') {
          // FK violation — repository doesn't belong to this workspace
          throw new AppError('REPOSITORY_NOT_FOUND');
        }
        throw err;
      }

      await this.auditRepo.insert(
        { workspaceId, actorUserId, actionType: 'project.repo_added', targetType: 'project', targetId: projectId,
          priorState: null, newState: { repository_id: repositoryId }, metadata: {} },
        tx,
      );

      const repos  = await this.reposRepo.listForProject(projectId, workspaceId, tx);
      const added  = repos.find(r => r.repository_id === repositoryId);
      if (!added) throw new Error('repo not found after insert');
      return this.#toRepoResponse(added);
    });
  }

  async removeRepository(
    projectId:    ProjectId,
    repositoryId: RepositoryId,
    workspaceId:  WorkspaceId,
    actorUserId:  UserId,
  ): Promise<void> {
    const project = await this.projectsRepo.findById(projectId, workspaceId);
    if (!project) throw new AppError('PROJECT_NOT_FOUND');

    return this.withTx(async (tx) => {
      const deleted = await this.reposRepo.delete(projectId, repositoryId, workspaceId, tx);
      if (!deleted) throw new AppError('PROJECT_REPO_NOT_FOUND');

      await this.auditRepo.insert(
        { workspaceId, actorUserId, actionType: 'project.repo_removed', targetType: 'project', targetId: projectId,
          priorState: { repository_id: repositoryId }, newState: null, metadata: {} },
        tx,
      );
    });
  }

  async listRepositories(
    projectId:   ProjectId,
    workspaceId: WorkspaceId,
  ): Promise<ProjectRepoResponse[]> {
    const project = await this.projectsRepo.findById(projectId, workspaceId);
    if (!project) throw new AppError('PROJECT_NOT_FOUND');
    const rows = await this.reposRepo.listForProject(projectId, workspaceId);
    return rows.map(r => this.#toRepoResponse(r));
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Private helpers
  // ──────────────────────────────────────────────────────────────────────────

  #toResponse(row: ProjectRow): ProjectResponse {
    return {
      id:           row.id as string,
      workspace_id: row.workspace_id as string,
      name:         row.name,
      description:  row.description,
      status:       row.status,
      delete_at:    row.delete_at?.toISOString()   ?? null,
      archived_at:  row.archived_at?.toISOString() ?? null,
      member_count: row.member_count,
      repo_count:   row.repo_count,
      created_at:   row.created_at.toISOString(),
      updated_at:   row.updated_at.toISOString(),
    };
  }

  #toMemberResponse(row: import('./project-members.repository.js').ProjectMemberRow, pseudonymise: boolean): ProjectMemberResponse {
    return {
      project_id:        row.project_id as string,
      membership_id:     row.membership_id as string,
      user_id:           row.user_id,
      role:              row.role as 'admin' | 'manager' | 'developer',
      membership_status: row.membership_status as 'active' | 'invited' | 'removed',
      full_name:         pseudonymise ? null : row.full_name,
      email:             pseudonymise ? null : row.email,
      added_by:          row.added_by,
      added_at:          row.added_at.toISOString(),
    };
  }

  #toRepoResponse(row: import('./project-repos.repository.js').ProjectRepoRow): ProjectRepoResponse {
    return {
      project_id:             row.project_id as string,
      repository_id:          row.repository_id as string,
      platform:               row.platform as 'github' | 'gitlab',
      repository_name:        row.repository_name,
      repository_description: row.repository_description,
      html_url:               row.html_url,
      is_archived:            row.is_archived,
      monitored:              row.monitored,
      repository_health:      row.repository_health as 'healthy' | 'degraded' | 'failed',
      added_by:               row.added_by,
      added_at:               row.added_at.toISOString(),
    };
  }

  #parseCursor(cursor: string | undefined): { name: string; id: string } | null {
    if (!cursor) return null;
    try {
      return JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    } catch { return null; }
  }
}
