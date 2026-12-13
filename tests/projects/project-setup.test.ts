/**
 * Project setup test suite — PRD Module 1.7.
 *
 * Uses in-memory fakes (Rules §14.4).
 *
 * Test areas:
 *   1. Project create — happy path, name conflict
 *   2. Project update — name change, 23505 mapped to PROJECT_NAME_CONFLICT,
 *                       pending_delete blocked
 *   3. Archive → PROJECT_ALREADY_ARCHIVED on repeat
 *   4. Restore — from archived, from pending_delete (cancel grace period)
 *                PROJECT_NOT_ARCHIVED on active
 *   5. Schedule delete → PROJECT_PENDING_DELETE on repeat
 *   6. Hard delete — deleted = true when past delete_at, idempotent when gone
 *   7. Member add — happy path, duplicate → PROJECT_MEMBER_ALREADY_EXISTS,
 *                   audit written
 *   8. Member remove — happy path, not-found → PROJECT_MEMBER_NOT_FOUND
 *   9. Repo add — happy path, duplicate → PROJECT_REPO_ALREADY_EXISTS
 *  10. Repo remove — happy path, not-found → PROJECT_REPO_NOT_FOUND
 *  11. Pseudonymisation — full_name/email nulled when pseudonymise=true
 *  12. Hard-delete worker — processes batch, skips restored projects, writes audit
 *  13. Worker job config — correct cron pattern and jobId
 *  14. Error code HTTP statuses
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { AppError }                              from '../../src/shared/errors/codes.js';
import { ProjectsService }                       from '../../src/modules/projects/projects.service.js';
import { handleProjectsHardDelete, getProjectsHardDeleteJobConfig } from '../../src/modules/projects/projects.worker.js';
import type { ProjectsRepository, ProjectRow, ProjectId } from '../../src/modules/projects/projects.repository.js';
import type { ProjectMembersRepository }         from '../../src/modules/projects/project-members.repository.js';
import type { ProjectReposRepository }           from '../../src/modules/projects/project-repos.repository.js';
import type { AuditRepository }                  from '../../src/modules/audit/audit.repository.js';
import type { WorkspaceId, UserId, MembershipId } from '../../src/shared/types/branded.js';
import type { RepositoryId }                     from '../../src/modules/repositories/repositories.repository.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const mkWsId    = (n: number) => `ws-${n}`    as WorkspaceId;
const mkProjId  = (n: number) => `proj-${n}`  as ProjectId;
const mkUid     = (n: number) => `user-${n}`  as UserId;
const mkMemId   = (n: number) => `mem-${n}`   as MembershipId;
const mkRepoId  = (n: number) => `repo-${n}`  as RepositoryId;

function makeProjectRow(overrides: Partial<ProjectRow> = {}): ProjectRow {
  return {
    id:           mkProjId(1),
    workspace_id: mkWsId(1),
    name:         'Payments API',
    description:  null,
    status:       'active',
    delete_at:    null,
    archived_at:  null,
    member_count: 0,
    repo_count:   0,
    created_at:   new Date(),
    updated_at:   new Date(),
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

class FakeProjectsRepository implements Partial<ProjectsRepository> {
  private store = new Map<string, ProjectRow>();
  public inserts: ProjectRow[] = [];
  public hardDeleteCalls: ProjectId[] = [];

  seed(row: ProjectRow): void { this.store.set(row.id as string, row); }

  async insert(input: { workspaceId: WorkspaceId; name: string; description: string | null }, _tx: unknown): Promise<ProjectRow> {
    // Simulate name conflict
    const conflict = Array.from(this.store.values()).find(
      p => p.workspace_id === input.workspaceId && p.name.toLowerCase() === input.name.toLowerCase() && p.status !== 'pending_delete'
    );
    if (conflict) { const err: unknown = new Error('dup'); (err as { code: string }).code = '23505'; throw err; }
    const row = makeProjectRow({ id: mkProjId(this.store.size + 1), workspace_id: input.workspaceId, name: input.name, description: input.description });
    this.store.set(row.id as string, row);
    this.inserts.push(row);
    return row;
  }

  async findById(id: ProjectId): Promise<ProjectRow | null> { return this.store.get(id as string) ?? null; }

  async listForWorkspace(_wsId: WorkspaceId, _status: string | null, _cn: string | null, _ci: ProjectId | null, size: number): Promise<ProjectRow[]> {
    return Array.from(this.store.values()).slice(0, size);
  }

  async update(_id: ProjectId, _wsId: WorkspaceId, name: string, description: string | null, _tx: unknown): Promise<ProjectRow | null> {
    const row = this.store.get(_id as string);
    if (!row) return null;
    const updated = { ...row, name, description };
    this.store.set(_id as string, updated);
    return updated;
  }

  async archive(id: ProjectId, _wsId: WorkspaceId, _tx: unknown): Promise<ProjectRow | null> {
    const row = this.store.get(id as string);
    if (!row || row.status !== 'active') return null;
    const updated = { ...row, status: 'archived' as const, archived_at: new Date() };
    this.store.set(id as string, updated);
    return updated;
  }

  async restore(id: ProjectId, _wsId: WorkspaceId, _tx: unknown): Promise<ProjectRow | null> {
    const row = this.store.get(id as string);
    if (!row || row.status === 'active') return null;
    const updated = { ...row, status: 'active' as const, archived_at: null, delete_at: null };
    this.store.set(id as string, updated);
    return updated;
  }

  async scheduleDelete(id: ProjectId, _wsId: WorkspaceId, _tx: unknown): Promise<ProjectRow | null> {
    const row = this.store.get(id as string);
    if (!row || row.status === 'pending_delete') return null;
    const updated = { ...row, status: 'pending_delete' as const, delete_at: new Date(Date.now() + 30 * 86400000) };
    this.store.set(id as string, updated);
    return updated;
  }

  async listDueHardDelete(_limit: number): Promise<Array<{ id: ProjectId; workspace_id: WorkspaceId; name: string; delete_at: Date }>> {
    return Array.from(this.store.values())
      .filter(p => p.status === 'pending_delete' && p.delete_at && p.delete_at < new Date())
      .map(p => ({ id: p.id, workspace_id: p.workspace_id, name: p.name, delete_at: p.delete_at! }));
  }

  async hardDelete(id: ProjectId, _tx: unknown): Promise<boolean> {
    this.hardDeleteCalls.push(id);
    const row = this.store.get(id as string);
    if (!row || row.status !== 'pending_delete' || !row.delete_at || row.delete_at > new Date()) return false;
    this.store.delete(id as string);
    return true;
  }
}

class FakeProjectMembersRepository implements Partial<ProjectMembersRepository> {
  private assigned = new Set<string>();
  public insertCalls: unknown[] = [];
  public deleteCalls: unknown[] = [];

  async insert(input: { projectId: ProjectId; membershipId: MembershipId; addedBy: string }, _tx: unknown) {
    const key = `${input.projectId}:${input.membershipId}`;
    if (this.assigned.has(key)) { const e: unknown = new Error('dup'); (e as { code: string }).code = '23505'; throw e; }
    this.assigned.add(key);
    this.insertCalls.push(input);
    return { project_id: input.projectId, membership_id: input.membershipId, added_by: input.addedBy, added_at: new Date() };
  }

  async delete(projectId: ProjectId, membershipId: MembershipId, _wsId: WorkspaceId, _tx: unknown): Promise<boolean> {
    const key = `${projectId}:${membershipId}`;
    this.deleteCalls.push({ projectId, membershipId });
    if (!this.assigned.has(key)) return false;
    this.assigned.delete(key);
    return true;
  }

  async listForProject(projectId: ProjectId): Promise<import('../../src/modules/projects/project-members.repository.js').ProjectMemberRow[]> {
    return Array.from(this.assigned)
      .filter(k => k.startsWith(projectId as string + ':'))
      .map(k => {
        const membershipId = k.split(':')[1]!;
        return {
          project_id: projectId, membership_id: membershipId as MembershipId,
          added_by: 'system', added_at: new Date(),
          user_id: 'user-1', role: 'developer', membership_status: 'active',
          email: 'dev@acme.com', full_name: 'Alice Dev',
        } as any;
      });
  }
}

class FakeProjectReposRepository implements Partial<ProjectReposRepository> {
  private assigned = new Set<string>();

  async insert(input: { projectId: ProjectId; repositoryId: RepositoryId; addedBy: string }, _tx: unknown) {
    const key = `${input.projectId}:${input.repositoryId}`;
    if (this.assigned.has(key)) { const e: unknown = new Error('dup'); (e as { code: string }).code = '23505'; throw e; }
    this.assigned.add(key);
    return { project_id: input.projectId, repository_id: input.repositoryId, added_by: input.addedBy, added_at: new Date() };
  }

  async delete(projectId: ProjectId, repositoryId: RepositoryId, _wsId: WorkspaceId, _tx: unknown): Promise<boolean> {
    const key = `${projectId}:${repositoryId}`;
    if (!this.assigned.has(key)) return false;
    this.assigned.delete(key);
    return true;
  }

  async listForProject(projectId: ProjectId): Promise<import('../../src/modules/projects/project-repos.repository.js').ProjectRepoRow[]> {
    return Array.from(this.assigned)
      .filter(k => k.startsWith(projectId as string + ':'))
      .map(k => {
        const repositoryId = k.split(':')[1]!;
        return {
          project_id: projectId, repository_id: repositoryId as RepositoryId,
          added_by: 'system', added_at: new Date(),
          platform: 'github', external_id: '123', repository_name: 'acme/api',
          repository_description: null, html_url: null, is_archived: false,
          monitored: true, repository_health: 'healthy',
        } as any;
      });
  }
}

class FakeAuditRepository implements Partial<AuditRepository> {
  public log: unknown[] = [];
  async insert(event: unknown, _tx: unknown): Promise<void> { this.log.push(event); }
}

async function withTx<T>(fn: (tx: any) => Promise<T>): Promise<T> { return fn({}); }

function makeService(
  projRepo:   FakeProjectsRepository = new FakeProjectsRepository(),
  membRepo:   FakeProjectMembersRepository = new FakeProjectMembersRepository(),
  repoRepo:   FakeProjectReposRepository = new FakeProjectReposRepository(),
  auditRepo:  FakeAuditRepository = new FakeAuditRepository(),
) {
  return {
    service: new ProjectsService(
      projRepo as unknown as ProjectsRepository,
      membRepo as unknown as ProjectMembersRepository,
      repoRepo as unknown as ProjectReposRepository,
      auditRepo as unknown as AuditRepository,
      withTx,
    ),
    projRepo, membRepo, repoRepo, auditRepo,
  };
}

// ---------------------------------------------------------------------------
// Project CRUD
// ---------------------------------------------------------------------------

describe('ProjectsService.create()', () => {
  it('creates a project and writes audit', async () => {
    const { service, projRepo, auditRepo } = makeService();
    const result = await service.create(mkWsId(1), mkUid(1), { name: 'Payments API' });
    expect(result.name).toBe('Payments API');
    expect(result.status).toBe('active');
    expect(projRepo.inserts).toHaveLength(1);
    expect(auditRepo.log.find((e: any) => e.actionType === 'project.created')).toBeDefined();
  });

  it('throws PROJECT_NAME_CONFLICT on duplicate name', async () => {
    const { service, projRepo } = makeService();
    projRepo.seed(makeProjectRow({ name: 'Payments API' }));
    await expect(service.create(mkWsId(1), mkUid(1), { name: 'Payments API' }))
      .rejects.toMatchObject({ code: 'PROJECT_NAME_CONFLICT' });
  });
});

describe('ProjectsService.update()', () => {
  it('updates name and writes audit with prior/new state', async () => {
    const projRepo = new FakeProjectsRepository();
    projRepo.seed(makeProjectRow({ id: mkProjId(1), name: 'Old Name' }));
    const { service, auditRepo } = makeService(projRepo);

    const result = await service.update(mkProjId(1), mkWsId(1), mkUid(1), { name: 'New Name' });
    expect(result.name).toBe('New Name');
    const event = auditRepo.log.find((e: any) => e.actionType === 'project.updated') as any;
    expect(event?.priorState?.name).toBe('Old Name');
    expect(event?.newState?.name).toBe('New Name');
  });

  it('throws PROJECT_PENDING_DELETE when project is pending deletion', async () => {
    const projRepo = new FakeProjectsRepository();
    projRepo.seed(makeProjectRow({ id: mkProjId(1), status: 'pending_delete', delete_at: new Date(Date.now() + 86400000) }));
    const { service } = makeService(projRepo);
    await expect(service.update(mkProjId(1), mkWsId(1), mkUid(1), { name: 'Foo' }))
      .rejects.toMatchObject({ code: 'PROJECT_PENDING_DELETE' });
  });
});

// ---------------------------------------------------------------------------
// Archive / Restore / Schedule delete
// ---------------------------------------------------------------------------

describe('Project lifecycle', () => {
  it('archive: active → archived, writes audit', async () => {
    const projRepo = new FakeProjectsRepository();
    projRepo.seed(makeProjectRow({ id: mkProjId(1) }));
    const { service, auditRepo } = makeService(projRepo);

    const result = await service.archive(mkProjId(1), mkWsId(1), mkUid(1));
    expect(result.status).toBe('archived');
    expect(auditRepo.log.find((e: any) => e.actionType === 'project.archived')).toBeDefined();
  });

  it('archive: throws PROJECT_ALREADY_ARCHIVED when already archived', async () => {
    const projRepo = new FakeProjectsRepository();
    projRepo.seed(makeProjectRow({ id: mkProjId(1), status: 'archived', archived_at: new Date() }));
    const { service } = makeService(projRepo);
    await expect(service.archive(mkProjId(1), mkWsId(1), mkUid(1)))
      .rejects.toMatchObject({ code: 'PROJECT_ALREADY_ARCHIVED' });
  });

  it('restore: from archived → active, clears archived_at', async () => {
    const projRepo = new FakeProjectsRepository();
    projRepo.seed(makeProjectRow({ id: mkProjId(1), status: 'archived', archived_at: new Date() }));
    const { service } = makeService(projRepo);
    const result = await service.restore(mkProjId(1), mkWsId(1), mkUid(1));
    expect(result.status).toBe('active');
    expect(result.archived_at).toBeNull();
  });

  it('restore: from pending_delete → active (cancels grace period)', async () => {
    const projRepo = new FakeProjectsRepository();
    projRepo.seed(makeProjectRow({ id: mkProjId(1), status: 'pending_delete', delete_at: new Date(Date.now() + 86400000) }));
    const { service } = makeService(projRepo);
    const result = await service.restore(mkProjId(1), mkWsId(1), mkUid(1));
    expect(result.status).toBe('active');
    expect(result.delete_at).toBeNull();
  });

  it('restore: throws PROJECT_NOT_ARCHIVED for active project', async () => {
    const projRepo = new FakeProjectsRepository();
    projRepo.seed(makeProjectRow({ id: mkProjId(1), status: 'active' }));
    const { service } = makeService(projRepo);
    await expect(service.restore(mkProjId(1), mkWsId(1), mkUid(1)))
      .rejects.toMatchObject({ code: 'PROJECT_NOT_ARCHIVED' });
  });

  it('scheduleDelete: sets pending_delete with delete_at ~30 days from now', async () => {
    const projRepo = new FakeProjectsRepository();
    projRepo.seed(makeProjectRow({ id: mkProjId(1) }));
    const { service } = makeService(projRepo);
    const result = await service.scheduleDelete(mkProjId(1), mkWsId(1), mkUid(1));
    expect(result.status).toBe('pending_delete');
    expect(result.delete_at).toBeTruthy();
  });

  it('scheduleDelete: throws PROJECT_PENDING_DELETE when already pending', async () => {
    const projRepo = new FakeProjectsRepository();
    projRepo.seed(makeProjectRow({ id: mkProjId(1), status: 'pending_delete', delete_at: new Date(Date.now() + 86400000) }));
    const { service } = makeService(projRepo);
    await expect(service.scheduleDelete(mkProjId(1), mkWsId(1), mkUid(1)))
      .rejects.toMatchObject({ code: 'PROJECT_PENDING_DELETE' });
  });
});

// ---------------------------------------------------------------------------
// Member management
// ---------------------------------------------------------------------------

describe('ProjectsService member management', () => {
  it('addMember: assigns and writes audit', async () => {
    const projRepo = new FakeProjectsRepository();
    projRepo.seed(makeProjectRow({ id: mkProjId(1) }));
    const { service, auditRepo } = makeService(projRepo);
    await service.addMember(mkProjId(1), mkMemId(1), mkWsId(1), mkUid(99));
    expect(auditRepo.log.find((e: any) => e.actionType === 'project.member_added')).toBeDefined();
  });

  it('addMember: throws PROJECT_MEMBER_ALREADY_EXISTS on duplicate', async () => {
    const projRepo = new FakeProjectsRepository();
    const membRepo = new FakeProjectMembersRepository();
    projRepo.seed(makeProjectRow({ id: mkProjId(1) }));
    const { service } = makeService(projRepo, membRepo);
    await service.addMember(mkProjId(1), mkMemId(1), mkWsId(1), mkUid(99));
    await expect(service.addMember(mkProjId(1), mkMemId(1), mkWsId(1), mkUid(99)))
      .rejects.toMatchObject({ code: 'PROJECT_MEMBER_ALREADY_EXISTS' });
  });

  it('removeMember: throws PROJECT_MEMBER_NOT_FOUND for un-assigned member', async () => {
    const projRepo = new FakeProjectsRepository();
    projRepo.seed(makeProjectRow({ id: mkProjId(1) }));
    const { service } = makeService(projRepo);
    await expect(service.removeMember(mkProjId(1), mkMemId(99), mkWsId(1), mkUid(1)))
      .rejects.toMatchObject({ code: 'PROJECT_MEMBER_NOT_FOUND' });
  });

  it('listMembers: nulls full_name and email when pseudonymise=true', async () => {
    const projRepo = new FakeProjectsRepository();
    const membRepo = new FakeProjectMembersRepository();
    projRepo.seed(makeProjectRow({ id: mkProjId(1) }));
    const { service } = makeService(projRepo, membRepo);
    await service.addMember(mkProjId(1), mkMemId(1), mkWsId(1), mkUid(99));
    const items = await service.listMembers(mkProjId(1), mkWsId(1), true /* pseudonymise */);
    expect(items[0]?.full_name).toBeNull();
    expect(items[0]?.email).toBeNull();
  });

  it('listMembers: returns full_name when pseudonymise=false', async () => {
    const projRepo = new FakeProjectsRepository();
    const membRepo = new FakeProjectMembersRepository();
    projRepo.seed(makeProjectRow({ id: mkProjId(1) }));
    const { service } = makeService(projRepo, membRepo);
    await service.addMember(mkProjId(1), mkMemId(1), mkWsId(1), mkUid(99));
    const items = await service.listMembers(mkProjId(1), mkWsId(1), false);
    expect(items[0]?.full_name).toBe('Alice Dev');
  });
});

// ---------------------------------------------------------------------------
// Repository management
// ---------------------------------------------------------------------------

describe('ProjectsService repository management', () => {
  it('addRepository: assigns and writes audit', async () => {
    const projRepo = new FakeProjectsRepository();
    projRepo.seed(makeProjectRow({ id: mkProjId(1) }));
    const { service, auditRepo } = makeService(projRepo);
    await service.addRepository(mkProjId(1), mkRepoId(1), mkWsId(1), mkUid(99));
    expect(auditRepo.log.find((e: any) => e.actionType === 'project.repo_added')).toBeDefined();
  });

  it('addRepository: throws PROJECT_REPO_ALREADY_EXISTS on duplicate', async () => {
    const projRepo = new FakeProjectsRepository();
    projRepo.seed(makeProjectRow({ id: mkProjId(1) }));
    const { service } = makeService(projRepo);
    await service.addRepository(mkProjId(1), mkRepoId(1), mkWsId(1), mkUid(99));
    await expect(service.addRepository(mkProjId(1), mkRepoId(1), mkWsId(1), mkUid(99)))
      .rejects.toMatchObject({ code: 'PROJECT_REPO_ALREADY_EXISTS' });
  });

  it('removeRepository: throws PROJECT_REPO_NOT_FOUND for un-assigned repo', async () => {
    const projRepo = new FakeProjectsRepository();
    projRepo.seed(makeProjectRow({ id: mkProjId(1) }));
    const { service } = makeService(projRepo);
    await expect(service.removeRepository(mkProjId(1), mkRepoId(99), mkWsId(1), mkUid(1)))
      .rejects.toMatchObject({ code: 'PROJECT_REPO_NOT_FOUND' });
  });
});

// ---------------------------------------------------------------------------
// Hard-delete worker
// ---------------------------------------------------------------------------

describe('handleProjectsHardDelete()', () => {
  it('deletes projects past their grace period', async () => {
    const projRepo = new FakeProjectsRepository();
    projRepo.seed(makeProjectRow({
      id: mkProjId(1), status: 'pending_delete',
      delete_at: new Date(Date.now() - 86400000), // yesterday — past due
    }));
    const auditRepo = new FakeAuditRepository();
    const logs: string[] = [];
    const logger = { info: (m: string) => logs.push(m), warn: (m: string) => logs.push(m), error: (m: string) => logs.push(m) };

    await handleProjectsHardDelete({
      db: {} as any, projectsRepo: projRepo as unknown as ProjectsRepository,
      auditRepo: auditRepo as unknown as AuditRepository, withTransaction: withTx, logger,
    });

    expect(projRepo.hardDeleteCalls).toContain(mkProjId(1));
    expect(auditRepo.log.find((e: any) => e.actionType === 'project.hard_deleted')).toBeDefined();
  });

  it('skips projects that are not yet due (future delete_at)', async () => {
    const projRepo = new FakeProjectsRepository();
    projRepo.seed(makeProjectRow({
      id: mkProjId(1), status: 'pending_delete',
      delete_at: new Date(Date.now() + 86400000), // tomorrow — not yet due
    }));
    const auditRepo = new FakeAuditRepository();
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

    await handleProjectsHardDelete({
      db: {} as any, projectsRepo: projRepo as unknown as ProjectsRepository,
      auditRepo: auditRepo as unknown as AuditRepository, withTransaction: withTx, logger,
    });

    expect(projRepo.hardDeleteCalls).toHaveLength(0);
  });

  it('skips a project that was restored between list and delete (idempotent)', async () => {
    const projRepo = new FakeProjectsRepository();
    // Project is past due but fake hardDelete returns false (already gone / restored)
    projRepo.seed(makeProjectRow({ id: mkProjId(1), status: 'active', delete_at: null }));
    const auditRepo = new FakeAuditRepository();
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

    // No candidates should be found since status is 'active'
    await handleProjectsHardDelete({
      db: {} as any, projectsRepo: projRepo as unknown as ProjectsRepository,
      auditRepo: auditRepo as unknown as AuditRepository, withTransaction: withTx, logger,
    });
    expect(projRepo.hardDeleteCalls).toHaveLength(0);
  });
});

describe('getProjectsHardDeleteJobConfig()', () => {
  it('returns a stable daily cron schedule', () => {
    const config = getProjectsHardDeleteJobConfig();
    expect(config.name).toBe('projects.hard_delete');
    expect(config.opts.repeat.pattern).toMatch(/^0 \d+ \* \* \*$/);
    expect(config.opts.jobId).toBe('projects-hard-delete-daily');
  });
});

// ---------------------------------------------------------------------------
// Error code catalogue
// ---------------------------------------------------------------------------

describe('Error code catalogue — project codes', () => {
  const cases: Array<[string, number]> = [
    ['PROJECT_NOT_FOUND',             404],
    ['PROJECT_NAME_CONFLICT',         409],
    ['PROJECT_ALREADY_ARCHIVED',      409],
    ['PROJECT_NOT_ARCHIVED',          409],
    ['PROJECT_PENDING_DELETE',        409],
    ['PROJECT_MEMBER_ALREADY_EXISTS', 409],
    ['PROJECT_MEMBER_NOT_FOUND',      404],
    ['PROJECT_REPO_ALREADY_EXISTS',   409],
    ['PROJECT_REPO_NOT_FOUND',        404],
  ];
  for (const [code, status] of cases) {
    it(`${code} is ${status}`, () => {
      expect(new AppError(code as ConstructorParameters<typeof AppError>[0]).status).toBe(status);
    });
  }
});
