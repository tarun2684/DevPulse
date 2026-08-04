/**
 * Members controller — route handlers for PRD Module 1.6.
 *
 * Route map (all under /api/v1):
 *   PATCH  /memberships/:membershipId            changeRole       (admin)
 *   DELETE /memberships/:membershipId            removeMember     (admin)
 *   POST   /memberships/:membershipId/git-identities  addGitIdentity  (admin)
 *   GET    /memberships/:membershipId/git-identities  listGitIdentities (admin)
 *   DELETE /git-identities/:gitIdentityId        removeGitIdentity (admin)
 *
 * Access control: all endpoints require admin role.
 * No ConsentGuard — these are workspace configuration operations.
 *
 * Rules §8.3.1 — every request validated with Zod at controller boundary.
 * Rules §8.4.8 — LAST_ADMIN_PROTECTION and plan-limit errors are graceful.
 */

import { z }                             from 'zod';
import { AppError, buildErrorEnvelope }  from '../../shared/errors/codes.js';
import type { Request, Response }        from '../http/types.js';
import type { MembersService }           from './members.service.js';
import type { MembershipId, WorkspaceId, UserId } from '../../shared/types/branded.js';
import type { GitIdentityId }            from './git-identities.repository.js';
import {
  ChangeRoleBodySchema,
  AddGitIdentityBodySchema,
} from './members.schemas.js';

// ---------------------------------------------------------------------------
// Path param schemas
// ---------------------------------------------------------------------------

const MembershipIdParam  = z.object({ membershipId:  z.string().uuid() });
const GitIdentityIdParam = z.object({ gitIdentityId: z.string().uuid() });

// ---------------------------------------------------------------------------
// PATCH /memberships/:membershipId
// Auth: admin
// ---------------------------------------------------------------------------

/**
 * @openapi PATCH /api/v1/memberships/{membershipId}
 * Changes a member's role.  Admin only.
 * Returns 409 LAST_ADMIN_PROTECTION when the change would leave the
 * workspace with no admin.
 *
 * @example promote to admin
 * { "role": "admin" }
 *
 * @example demote to developer
 * { "role": "developer" }
 */
export async function changeRole(
  req: Request,
  res: Response,
  service: MembersService,
): Promise<void> {
  const { membershipId } = MembershipIdParam.parse(req.params);
  const workspaceId      = req.activeMembership.workspaceId as WorkspaceId;
  const actorUserId      = req.user.userId as UserId;
  const body             = ChangeRoleBodySchema.parse(req.body);

  const result = await service.changeRole(
    membershipId as MembershipId,
    workspaceId,
    actorUserId,
    body,
  );
  res.status(200).json(result);
}

// ---------------------------------------------------------------------------
// DELETE /memberships/:membershipId
// Auth: admin
// ---------------------------------------------------------------------------

/**
 * @openapi DELETE /api/v1/memberships/{membershipId}
 * Removes a member from the workspace.
 * Sets status = 'removed'; all historical data (commits, metrics, audit trail)
 * is retained.  The member can be re-invited via the invitations flow.
 * Returns 409 LAST_ADMIN_PROTECTION when removing would orphan the workspace.
 */
export async function removeMember(
  req: Request,
  res: Response,
  service: MembersService,
): Promise<void> {
  const { membershipId } = MembershipIdParam.parse(req.params);
  const workspaceId      = req.activeMembership.workspaceId as WorkspaceId;
  const actorUserId      = req.user.userId as UserId;

  const result = await service.removeMember(
    membershipId as MembershipId,
    workspaceId,
    actorUserId,
  );
  res.status(200).json(result);
}

// ---------------------------------------------------------------------------
// POST /memberships/:membershipId/git-identities
// Auth: admin
// ---------------------------------------------------------------------------

/**
 * @openapi POST /api/v1/memberships/{membershipId}/git-identities
 * Links a git handle (GitHub username or GitLab username) to a workspace
 * member.  A member may have multiple handles per platform.
 * Returns 409 GIT_IDENTITY_CONFLICT when the handle is already linked to
 * a different member in this workspace.
 *
 * @example link GitHub username
 * { "platform": "github", "handle": "alice-nguyen" }
 *
 * @example link GitLab username with known platform ID
 * { "platform": "gitlab", "handle": "alice.nguyen", "external_user_id": "987654" }
 */
export async function addGitIdentity(
  req: Request,
  res: Response,
  service: MembersService,
): Promise<void> {
  const { membershipId } = MembershipIdParam.parse(req.params);
  const workspaceId      = req.activeMembership.workspaceId as WorkspaceId;
  const actorUserId      = req.user.userId as UserId;
  const body             = AddGitIdentityBodySchema.parse(req.body);

  const result = await service.addGitIdentity(
    membershipId as MembershipId,
    workspaceId,
    actorUserId,
    body,
  );
  res.status(201).json(result);
}

// ---------------------------------------------------------------------------
// GET /memberships/:membershipId/git-identities
// Auth: admin
// ---------------------------------------------------------------------------

/**
 * @openapi GET /api/v1/memberships/{membershipId}/git-identities
 * Lists all git handles linked to a member, ordered by platform then handle.
 */
export async function listGitIdentities(
  req: Request,
  res: Response,
  service: MembersService,
): Promise<void> {
  const { membershipId } = MembershipIdParam.parse(req.params);
  const workspaceId      = req.activeMembership.workspaceId as WorkspaceId;

  const items = await service.listGitIdentities(
    membershipId as MembershipId,
    workspaceId,
  );
  res.status(200).json({ items });
}

// ---------------------------------------------------------------------------
// DELETE /git-identities/:gitIdentityId
// Auth: admin
// ---------------------------------------------------------------------------

/**
 * @openapi DELETE /api/v1/git-identities/{gitIdentityId}
 * Unlinks a git handle from a member.  Returns 204 on success.
 */
export async function removeGitIdentity(
  req: Request,
  res: Response,
  service: MembersService,
): Promise<void> {
  const { gitIdentityId } = GitIdentityIdParam.parse(req.params);
  const workspaceId       = req.activeMembership.workspaceId as WorkspaceId;
  const actorUserId       = req.user.userId as UserId;

  await service.removeGitIdentity(
    gitIdentityId as GitIdentityId,
    workspaceId,
    actorUserId,
  );
  res.status(204).end();
}

// ---------------------------------------------------------------------------
// Error handler
// ---------------------------------------------------------------------------

export function membersErrorHandler(err: unknown, req: Request, res: Response): void {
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
