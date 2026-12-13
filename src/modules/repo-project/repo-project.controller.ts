/**
 * RepoProjectController — Module 11.4 route handlers.
 *
 * Route map (all under /api/v1, all require admin role):
 *   GET    /workspaces/:workspaceId/repositories              listRepositories
 *   GET    /repositories/:repositoryId                        getRepository
 *   PATCH  /repositories/:repositoryId                        patchRepository
 *   DELETE /repositories/:repositoryId                        deleteRepository
 *   GET    /workspaces/:workspaceId/projects                  listProjects
 *   POST   /workspaces/:workspaceId/projects                  createProject
 *   PATCH  /projects/:projectId                               patchProject
 *   POST   /projects/:projectId/archive                       archiveProject
 *   DELETE /projects/:projectId                               deleteProject
 *   POST   /projects/:projectId/restore                       restoreProject
 *   GET    /workspaces/:workspaceId/exclusion-rules           listExclusionRules
 *   POST   /workspaces/:workspaceId/exclusion-rules           createExclusionRule
 *   DELETE /exclusion-rules/:ruleId                           deleteExclusionRule
 *
 * RBAC: admin-only for all endpoints.
 *       Enforced at route registration via RbacGuard('admin').
 *
 * Rules §8.3.1 — every request validated with Zod at the controller boundary.
 * Rules §4.7.1 — audit log in same transaction as action (delegated to service).
 * Rules §5.4.3 — no I/O inside DB transactions (delegated to service).
 *
 * ── Release-blocking test matrix ────────────────────────────────────────────
 *
 * GROUP A — Repository reads
 *   A1  admin GET /workspaces/:id/repositories                → 200 + items array
 *   A2  admin GET /workspaces/:id/repositories?platform=github → 200, filtered
 *   A3  admin GET /repositories/:id (exists)                  → 200 + detail
 *   A4  GET /repositories/:id (wrong workspace)               → 404 REPOSITORY_NOT_FOUND
 *   A5  non-admin GET /repositories/:id                       → 403 FORBIDDEN
 *
 * GROUP B — Repository mutations
 *   B1  admin PATCH /repositories/:id { monitored: true }     → 200 + backfill_enqueued:true
 *   B2  admin PATCH /repositories/:id { monitored: false }    → 200 + backfill_enqueued:false
 *   B3  admin DELETE /repositories/:id                        → 200 + deleted:true
 *   B4  admin DELETE /repositories/:id (already deleted)      → 404 REPOSITORY_NOT_FOUND
 *   B5  PATCH /repositories/:id (missing monitored field)     → 422 VALIDATION_ERROR
 *
 * GROUP C — Project CRUD
 *   C1  POST /workspaces/:id/projects { name }                → 201 + project
 *   C2  POST /workspaces/:id/projects (duplicate name)        → 409 PROJECT_NAME_CONFLICT
 *   C3  GET /workspaces/:id/projects                          → 200 + items
 *   C4  GET /workspaces/:id/projects?status=archived          → 200, filtered
 *   C5  PATCH /projects/:id { name, repository_ids, member_ids } → 200 + diff counts
 *   C6  PATCH /projects/:id (pending_delete)                  → 409 PROJECT_PENDING_DELETE
 *
 * GROUP D — Project lifecycle
 *   D1  POST /projects/:id/archive (active)                   → 200 archived_at
 *   D2  POST /projects/:id/archive (already archived)         → 409 PROJECT_ALREADY_ARCHIVED
 *   D3  DELETE /projects/:id (active)                         → 200 pending_delete + delete_at
 *   D4  DELETE /projects/:id (pending_delete)                 → 409 PROJECT_PENDING_DELETE
 *   D5  POST /projects/:id/restore (archived)                 → 200 active
 *   D6  POST /projects/:id/restore (active)                   → 409 PROJECT_NOT_ARCHIVED
 *
 * GROUP E — Exclusion rules
 *   E1  GET /workspaces/:id/exclusion-rules                   → 200 + items
 *   E2  GET /workspaces/:id/exclusion-rules?type=path         → 200, filtered
 *   E3  POST /workspaces/:id/exclusion-rules (path type)      → 201 + rule
 *   E4  POST /workspaces/:id/exclusion-rules (dup min_lines)  → 409 EXCLUSION_RULE_CONFLICT
 *   E5  DELETE /exclusion-rules/:id                           → 200 deleted:true
 *   E6  DELETE /exclusion-rules/:id (not found)               → 404 EXCLUSION_RULE_NOT_FOUND
 */

import { z }                            from 'zod';
import { AppError, buildErrorEnvelope } from '../../shared/errors/codes.js';
import type { Request, Response }       from '../http/types.js';
import type { RepoProjectService }      from './repo-project.service.js';
import type { WorkspaceId, UserId }     from '../../shared/types/branded.js';
import {
  ListRepositoriesQuerySchema,
  PatchRepositoryBodySchema,
  ListProjectsQuerySchema,
  CreateProjectBodySchema,
  PatchProjectBodySchema,
  ListExclusionRulesQuerySchema,
  CreateExclusionRuleBodySchema,
} from './repo-project.schemas.js';

// ── Path param schemas ─────────────────────────────────────────────────────────

const WorkspaceParam   = z.object({ workspaceId:   z.string().uuid() });
const RepositoryParam  = z.object({ repositoryId:  z.string().uuid() });
const ProjectParam     = z.object({ projectId:     z.string().uuid() });
const RuleParam        = z.object({ ruleId:        z.string().uuid() });

// ── Error handler ─────────────────────────────────────────────────────────────

function handleError(err: unknown, res: Response, correlationId: string): void {
  if (err instanceof AppError) {
    res.status(err.status).json(buildErrorEnvelope(err, correlationId));
    return;
  }
  if (err instanceof z.ZodError) {
    res.status(422).json({ error: 'VALIDATION_ERROR', details: err.issues });
    return;
  }
  res.status(500).json({ error: 'INTERNAL_ERROR' });
}

// ── Controller ────────────────────────────────────────────────────────────────

export class RepoProjectController {
  constructor(private readonly service: RepoProjectService) {}

  // ── Repository: list ───────────────────────────────────────────────────────

  /**
   * GET /api/v1/workspaces/:workspaceId/repositories
   *
   * @example list GitHub repos
   * GET /api/v1/workspaces/abc.../repositories?platform=github&monitored=true
   *
   * @example next page
   * GET /api/v1/workspaces/abc.../repositories?cursor=eyJuYW1lIjo...&limit=50
   */
  listRepositories = async (req: Request, res: Response): Promise<void> => {
    try {
      const { workspaceId } = WorkspaceParam.parse(req.params);
      const query           = ListRepositoriesQuerySchema.parse(req.query);
      const result = await this.service.listRepositories(workspaceId as WorkspaceId, query);
      res.status(200).json(result);
    } catch (err) {
      handleError(err, res, req.correlationId);
    }
  };

  // ── Repository: get single ─────────────────────────────────────────────────

  /**
   * GET /api/v1/repositories/:repositoryId
   *
   * @example
   * GET /api/v1/repositories/11111111-...
   */
  getRepository = async (req: Request, res: Response): Promise<void> => {
    try {
      const { repositoryId } = RepositoryParam.parse(req.params);
      const workspaceId      = req.activeMembership!.workspaceId as WorkspaceId;
      const result = await this.service.getRepository(repositoryId, workspaceId);
      res.status(200).json({ repository: result });
    } catch (err) {
      handleError(err, res, req.correlationId);
    }
  };

  // ── Repository: patch ──────────────────────────────────────────────────────

  /**
   * PATCH /api/v1/repositories/:repositoryId
   * Body: { monitored: boolean }
   *
   * @example enable monitoring
   * PATCH /api/v1/repositories/111... { "monitored": true }
   * → { repository: {...}, backfill_enqueued: true }
   */
  patchRepository = async (req: Request, res: Response): Promise<void> => {
    try {
      const { repositoryId } = RepositoryParam.parse(req.params);
      const body             = PatchRepositoryBodySchema.parse(req.body);
      const workspaceId      = req.activeMembership!.workspaceId as WorkspaceId;
      const actorUserId      = req.activeMembership!.userId as UserId;
      const result = await this.service.patchRepository(repositoryId, workspaceId, body, actorUserId);
      res.status(200).json(result);
    } catch (err) {
      handleError(err, res, req.correlationId);
    }
  };

  // ── Repository: delete ─────────────────────────────────────────────────────

  /**
   * DELETE /api/v1/repositories/:repositoryId
   * Historical data retained. Webhooks deregistered. Project assignments removed.
   *
   * @example
   * DELETE /api/v1/repositories/111...
   * → { repository_id: "111...", deleted: true }
   */
  deleteRepository = async (req: Request, res: Response): Promise<void> => {
    try {
      const { repositoryId } = RepositoryParam.parse(req.params);
      const workspaceId      = req.activeMembership!.workspaceId as WorkspaceId;
      const actorUserId      = req.activeMembership!.userId as UserId;
      await this.service.deleteRepository(repositoryId, workspaceId, actorUserId);
      res.status(200).json({ repository_id: repositoryId, deleted: true });
    } catch (err) {
      handleError(err, res, req.correlationId);
    }
  };

  // ── Projects: list ─────────────────────────────────────────────────────────

  /**
   * GET /api/v1/workspaces/:workspaceId/projects
   *
   * @example list active projects
   * GET /api/v1/workspaces/abc.../projects?status=active
   */
  listProjects = async (req: Request, res: Response): Promise<void> => {
    try {
      const { workspaceId } = WorkspaceParam.parse(req.params);
      const query           = ListProjectsQuerySchema.parse(req.query);
      const result = await this.service.listProjects(workspaceId as WorkspaceId, query);
      res.status(200).json(result);
    } catch (err) {
      handleError(err, res, req.correlationId);
    }
  };

  // ── Projects: create ───────────────────────────────────────────────────────

  /**
   * POST /api/v1/workspaces/:workspaceId/projects
   * Body: { name: string, description?: string }
   *
   * @example
   * POST /api/v1/workspaces/abc.../projects
   * { "name": "Backend API", "description": "Core API services" }
   */
  createProject = async (req: Request, res: Response): Promise<void> => {
    try {
      const { workspaceId } = WorkspaceParam.parse(req.params);
      const body            = CreateProjectBodySchema.parse(req.body);
      const actorUserId     = req.activeMembership!.userId as UserId;
      const project = await this.service.createProject(workspaceId as WorkspaceId, body, actorUserId);
      res.status(201).json({ project });
    } catch (err) {
      handleError(err, res, req.correlationId);
    }
  };

  // ── Projects: patch ────────────────────────────────────────────────────────

  /**
   * PATCH /api/v1/projects/:projectId
   * Body: { name?, description?, repository_ids?, member_ids? }
   * repository_ids and member_ids are desired full sets — diff applied atomically.
   *
   * @example assign repos and members
   * PATCH /api/v1/projects/222...
   * { "repository_ids": ["aaa...", "bbb..."], "member_ids": ["ccc..."] }
   */
  patchProject = async (req: Request, res: Response): Promise<void> => {
    try {
      const { projectId } = ProjectParam.parse(req.params);
      const body          = PatchProjectBodySchema.parse(req.body);
      const workspaceId   = req.activeMembership!.workspaceId as WorkspaceId;
      const actorUserId   = req.activeMembership!.userId as UserId;
      const result = await this.service.patchProject(projectId, workspaceId, body, actorUserId);
      res.status(200).json(result);
    } catch (err) {
      handleError(err, res, req.correlationId);
    }
  };

  // ── Projects: archive ──────────────────────────────────────────────────────

  /**
   * POST /api/v1/projects/:projectId/archive
   * Soft-terminal: archived projects cannot be un-archived via admin endpoint.
   * Use POST /restore to recover from pending_delete.
   *
   * @example
   * POST /api/v1/projects/222.../archive
   * → { project_id: "222...", status: "archived", archived_at: "2026-07-08T..." }
   */
  archiveProject = async (req: Request, res: Response): Promise<void> => {
    try {
      const { projectId } = ProjectParam.parse(req.params);
      const workspaceId   = req.activeMembership!.workspaceId as WorkspaceId;
      const actorUserId   = req.activeMembership!.userId as UserId;
      const result = await this.service.archiveProject(projectId, workspaceId, actorUserId);
      res.status(200).json(result);
    } catch (err) {
      handleError(err, res, req.correlationId);
    }
  };

  // ── Projects: delete (schedule) ────────────────────────────────────────────

  /**
   * DELETE /api/v1/projects/:projectId
   * Schedules project for deletion (30-day grace window).
   * Use POST /restore to cancel before delete_at passes.
   *
   * @example
   * DELETE /api/v1/projects/222...
   * → { project_id: "222...", status: "pending_delete", delete_at: "2026-08-07T..." }
   */
  deleteProject = async (req: Request, res: Response): Promise<void> => {
    try {
      const { projectId } = ProjectParam.parse(req.params);
      const workspaceId   = req.activeMembership!.workspaceId as WorkspaceId;
      const actorUserId   = req.activeMembership!.userId as UserId;
      const result = await this.service.deleteProject(projectId, workspaceId, actorUserId);
      res.status(200).json(result);
    } catch (err) {
      handleError(err, res, req.correlationId);
    }
  };

  // ── Projects: restore ──────────────────────────────────────────────────────

  /**
   * POST /api/v1/projects/:projectId/restore
   * Restores from archived OR pending_delete back to active.
   *
   * @example
   * POST /api/v1/projects/222.../restore
   * → { project_id: "222...", status: "active" }
   */
  restoreProject = async (req: Request, res: Response): Promise<void> => {
    try {
      const { projectId } = ProjectParam.parse(req.params);
      const workspaceId   = req.activeMembership!.workspaceId as WorkspaceId;
      const actorUserId   = req.activeMembership!.userId as UserId;
      const result = await this.service.restoreProject(projectId, workspaceId, actorUserId);
      res.status(200).json(result);
    } catch (err) {
      handleError(err, res, req.correlationId);
    }
  };

  // ── Exclusion Rules: list ──────────────────────────────────────────────────

  /**
   * GET /api/v1/workspaces/:workspaceId/exclusion-rules
   *
   * @example list global min_lines rules
   * GET /api/v1/workspaces/abc.../exclusion-rules?type=min_lines&scope=global
   *
   * @example list per-repo rules for a repository
   * GET /api/v1/workspaces/abc.../exclusion-rules?scope=per_repo&repository_id=111...
   */
  listExclusionRules = async (req: Request, res: Response): Promise<void> => {
    try {
      const { workspaceId } = WorkspaceParam.parse(req.params);
      const query           = ListExclusionRulesQuerySchema.parse(req.query);
      const rows = await this.service.listExclusionRules(workspaceId as WorkspaceId, query);
      res.status(200).json({
        items: rows.map((r) => ({
          id:            r.id,
          workspace_id:  r.workspace_id,
          repository_id: r.repository_id,
          type:          r.type,
          value:         r.value,
          description:   r.description,
          created_by:    r.created_by,
          created_at:    r.created_at.toISOString(),
        })),
      });
    } catch (err) {
      handleError(err, res, req.correlationId);
    }
  };

  // ── Exclusion Rules: create ────────────────────────────────────────────────

  /**
   * POST /api/v1/workspaces/:workspaceId/exclusion-rules
   * Body: { type, value, description?, repository_id? }
   *
   * @example global path exclusion
   * POST /api/v1/workspaces/abc.../exclusion-rules
   * { "type": "path", "value": "vendor/**", "description": "Ignore vendored deps" }
   *
   * @example per-repo min_lines
   * POST /api/v1/workspaces/abc.../exclusion-rules
   * { "type": "min_lines", "value": "10", "repository_id": "111..." }
   */
  createExclusionRule = async (req: Request, res: Response): Promise<void> => {
    try {
      const { workspaceId } = WorkspaceParam.parse(req.params);
      const body            = CreateExclusionRuleBodySchema.parse(req.body);
      const actorUserId     = req.activeMembership!.userId as UserId;
      const created = await this.service.createExclusionRule(workspaceId as WorkspaceId, body, actorUserId);
      res.status(201).json({
        rule: {
          id:            created.id,
          workspace_id:  created.workspace_id,
          repository_id: created.repository_id,
          type:          created.type,
          value:         created.value,
          description:   created.description,
          created_by:    created.created_by,
          created_at:    created.created_at.toISOString(),
        },
      });
    } catch (err) {
      handleError(err, res, req.correlationId);
    }
  };

  // ── Exclusion Rules: delete ────────────────────────────────────────────────

  /**
   * DELETE /api/v1/exclusion-rules/:ruleId
   *
   * @example
   * DELETE /api/v1/exclusion-rules/333...
   * → { rule_id: "333...", deleted: true }
   */
  deleteExclusionRule = async (req: Request, res: Response): Promise<void> => {
    try {
      const { ruleId }  = RuleParam.parse(req.params);
      const workspaceId = req.activeMembership!.workspaceId as WorkspaceId;
      const actorUserId = req.activeMembership!.userId as UserId;
      await this.service.deleteExclusionRule(ruleId, workspaceId, actorUserId);
      res.status(200).json({ rule_id: ruleId, deleted: true });
    } catch (err) {
      handleError(err, res, req.correlationId);
    }
  };
}
