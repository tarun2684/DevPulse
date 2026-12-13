/**
 * Projects controller — route handlers for PRD Module 1.7.
 *
 * Route map (all under /api/v1):
 *   POST   /workspaces/:wsId/projects                 createProject       (admin)
 *   GET    /workspaces/:wsId/projects                 listProjects        (admin/manager)
 *   GET    /projects/:projectId                       getProject          (admin/manager)
 *   PATCH  /projects/:projectId                       updateProject       (admin)
 *   POST   /projects/:projectId/archive               archiveProject      (admin)
 *   POST   /projects/:projectId/restore               restoreProject      (admin)
 *   DELETE /projects/:projectId                       scheduleDelete      (admin)
 *   POST   /projects/:projectId/members               addMember           (admin)
 *   DELETE /projects/:projectId/members/:membershipId removeMember        (admin)
 *   GET    /projects/:projectId/members               listMembers         (admin/manager)
 *   POST   /projects/:projectId/repositories          addRepository       (admin)
 *   DELETE /projects/:projectId/repositories/:repoId  removeRepository    (admin)
 *   GET    /projects/:projectId/repositories          listRepositories    (admin/manager)
 *
 * No ConsentGuard — project configuration is admin workspace data.
 */

import { z }                             from 'zod';
import { AppError, buildErrorEnvelope }  from '../../shared/errors/codes.js';
import type { Request, Response }        from '../http/types.js';
import type { ProjectsService }          from './projects.service.js';
import type { ProjectId }                from './projects.repository.js';
import type { WorkspaceId, UserId, MembershipId } from '../../shared/types/branded.js';
import type { RepositoryId }             from '../repositories/repositories.repository.js';
import {
  CreateProjectBodySchema,
  UpdateProjectBodySchema,
  AddProjectMemberBodySchema,
  AddProjectRepoBodySchema,
  ListProjectsQuerySchema,
} from './projects.schemas.js';

const WorkspaceIdParam  = z.object({ workspaceId:  z.string().uuid() });
const ProjectIdParam    = z.object({ projectId:    z.string().uuid() });
const MembershipIdParam = z.object({ projectId: z.string().uuid(), membershipId: z.string().uuid() });
const RepoAssignParam   = z.object({ projectId: z.string().uuid(), repositoryId: z.string().uuid() });

// ---------------------------------------------------------------------------
// POST /workspaces/:wsId/projects
// ---------------------------------------------------------------------------
/**
 * @openapi POST /api/v1/workspaces/{workspaceId}/projects
 * @example { "name": "Payments API", "description": "Handles all payment flows" }
 */
export async function createProject(req: Request, res: Response, service: ProjectsService): Promise<void> {
  const { workspaceId } = WorkspaceIdParam.parse(req.params);
  const body            = CreateProjectBodySchema.parse(req.body);
  const actorUserId     = req.user.userId as UserId;
  const result = await service.create(workspaceId as WorkspaceId, actorUserId, body);
  res.status(201).json(result);
}

// ---------------------------------------------------------------------------
// GET /workspaces/:wsId/projects
// ---------------------------------------------------------------------------
/**
 * @openapi GET /api/v1/workspaces/{workspaceId}/projects
 * @example ?status=active&page_size=25
 */
export async function listProjects(req: Request, res: Response, service: ProjectsService): Promise<void> {
  const { workspaceId } = WorkspaceIdParam.parse(req.params);
  const query           = ListProjectsQuerySchema.parse(req.query);
  const result = await service.listForWorkspace(workspaceId as WorkspaceId, query);
  res.status(200).json(result);
}

// ---------------------------------------------------------------------------
// GET /projects/:projectId
// ---------------------------------------------------------------------------
export async function getProject(req: Request, res: Response, service: ProjectsService): Promise<void> {
  const { projectId } = ProjectIdParam.parse(req.params);
  const workspaceId   = req.activeMembership.workspaceId as WorkspaceId;
  const result = await service.getById(projectId as ProjectId, workspaceId);
  res.status(200).json(result);
}

// ---------------------------------------------------------------------------
// PATCH /projects/:projectId
// ---------------------------------------------------------------------------
/**
 * @openapi PATCH /api/v1/projects/{projectId}
 * @example rename: { "name": "Payments Platform" }
 * @example clear description: { "description": null }
 */
export async function updateProject(req: Request, res: Response, service: ProjectsService): Promise<void> {
  const { projectId } = ProjectIdParam.parse(req.params);
  const workspaceId   = req.activeMembership.workspaceId as WorkspaceId;
  const actorUserId   = req.user.userId as UserId;
  const body          = UpdateProjectBodySchema.parse(req.body);
  const result = await service.update(projectId as ProjectId, workspaceId, actorUserId, body);
  res.status(200).json(result);
}

// ---------------------------------------------------------------------------
// POST /projects/:projectId/archive
// ---------------------------------------------------------------------------
export async function archiveProject(req: Request, res: Response, service: ProjectsService): Promise<void> {
  const { projectId } = ProjectIdParam.parse(req.params);
  const workspaceId   = req.activeMembership.workspaceId as WorkspaceId;
  const actorUserId   = req.user.userId as UserId;
  const result = await service.archive(projectId as ProjectId, workspaceId, actorUserId);
  res.status(200).json(result);
}

// ---------------------------------------------------------------------------
// POST /projects/:projectId/restore
// ---------------------------------------------------------------------------
/**
 * @openapi POST /api/v1/projects/{projectId}/restore
 * Works for both archived and pending_delete states.
 */
export async function restoreProject(req: Request, res: Response, service: ProjectsService): Promise<void> {
  const { projectId } = ProjectIdParam.parse(req.params);
  const workspaceId   = req.activeMembership.workspaceId as WorkspaceId;
  const actorUserId   = req.user.userId as UserId;
  const result = await service.restore(projectId as ProjectId, workspaceId, actorUserId);
  res.status(200).json(result);
}

// ---------------------------------------------------------------------------
// DELETE /projects/:projectId  → schedules 30-day grace deletion
// ---------------------------------------------------------------------------
/**
 * @openapi DELETE /api/v1/projects/{projectId}
 * Schedules the project for hard deletion after 30 days.
 * Call POST /projects/:id/restore to cancel before delete_at.
 */
export async function scheduleDelete(req: Request, res: Response, service: ProjectsService): Promise<void> {
  const { projectId } = ProjectIdParam.parse(req.params);
  const workspaceId   = req.activeMembership.workspaceId as WorkspaceId;
  const actorUserId   = req.user.userId as UserId;
  const result = await service.scheduleDelete(projectId as ProjectId, workspaceId, actorUserId);
  res.status(200).json(result);
}

// ---------------------------------------------------------------------------
// POST /projects/:projectId/members
// ---------------------------------------------------------------------------
/**
 * @openapi POST /api/v1/projects/{projectId}/members
 * @example { "membership_id": "3fa85f64-5717-4562-b3fc-2c963f66afa6" }
 */
export async function addMember(req: Request, res: Response, service: ProjectsService): Promise<void> {
  const { projectId } = ProjectIdParam.parse(req.params);
  const workspaceId   = req.activeMembership.workspaceId as WorkspaceId;
  const actorUserId   = req.user.userId as UserId;
  const body          = AddProjectMemberBodySchema.parse(req.body);
  const result = await service.addMember(
    projectId as ProjectId, body.membership_id as MembershipId, workspaceId, actorUserId,
  );
  res.status(201).json(result);
}

// ---------------------------------------------------------------------------
// DELETE /projects/:projectId/members/:membershipId
// ---------------------------------------------------------------------------
export async function removeMember(req: Request, res: Response, service: ProjectsService): Promise<void> {
  const { projectId, membershipId } = MembershipIdParam.parse(req.params);
  const workspaceId  = req.activeMembership.workspaceId as WorkspaceId;
  const actorUserId  = req.user.userId as UserId;
  await service.removeMember(projectId as ProjectId, membershipId as MembershipId, workspaceId, actorUserId);
  res.status(204).end();
}

// ---------------------------------------------------------------------------
// GET /projects/:projectId/members
// ---------------------------------------------------------------------------
export async function listMembers(
  req: Request, res: Response, service: ProjectsService, pseudonymise: boolean,
): Promise<void> {
  const { projectId } = ProjectIdParam.parse(req.params);
  const workspaceId   = req.activeMembership.workspaceId as WorkspaceId;
  const items = await service.listMembers(
    projectId as ProjectId,
    workspaceId,
    req.workspace.pseudonymise_names || pseudonymise,
  );
  res.status(200).json({ items });
}

// ---------------------------------------------------------------------------
// POST /projects/:projectId/repositories
// ---------------------------------------------------------------------------
/**
 * @openapi POST /api/v1/projects/{projectId}/repositories
 * @example { "repository_id": "a1b2c3d4-e5f6-7890-abcd-ef1234567890" }
 */
export async function addRepository(req: Request, res: Response, service: ProjectsService): Promise<void> {
  const { projectId } = ProjectIdParam.parse(req.params);
  const workspaceId   = req.activeMembership.workspaceId as WorkspaceId;
  const actorUserId   = req.user.userId as UserId;
  const body          = AddProjectRepoBodySchema.parse(req.body);
  const result = await service.addRepository(
    projectId as ProjectId, body.repository_id as RepositoryId, workspaceId, actorUserId,
  );
  res.status(201).json(result);
}

// ---------------------------------------------------------------------------
// DELETE /projects/:projectId/repositories/:repositoryId
// ---------------------------------------------------------------------------
export async function removeRepository(req: Request, res: Response, service: ProjectsService): Promise<void> {
  const { projectId, repositoryId } = RepoAssignParam.parse(req.params);
  const workspaceId  = req.activeMembership.workspaceId as WorkspaceId;
  const actorUserId  = req.user.userId as UserId;
  await service.removeRepository(projectId as ProjectId, repositoryId as RepositoryId, workspaceId, actorUserId);
  res.status(204).end();
}

// ---------------------------------------------------------------------------
// GET /projects/:projectId/repositories
// ---------------------------------------------------------------------------
export async function listRepositories(req: Request, res: Response, service: ProjectsService): Promise<void> {
  const { projectId } = ProjectIdParam.parse(req.params);
  const workspaceId   = req.activeMembership.workspaceId as WorkspaceId;
  const items = await service.listRepositories(projectId as ProjectId, workspaceId);
  res.status(200).json({ items });
}

// ---------------------------------------------------------------------------
// Error handler
// ---------------------------------------------------------------------------
export function projectsErrorHandler(err: unknown, req: Request, res: Response): void {
  const cid = (req.headers?.['x-correlation-id'] as string) ?? 'unknown';
  if (err instanceof AppError) { res.status(err.status).json(buildErrorEnvelope(err, cid)); return; }
  if (err instanceof z.ZodError) { res.status(400).json(buildErrorEnvelope(new AppError('VALIDATION_ERROR', { issues: err.issues }), cid)); return; }
  res.status(500).json(buildErrorEnvelope(new AppError('INTERNAL_ERROR'), cid));
}
