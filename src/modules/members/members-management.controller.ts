/**
 * Members management controller — route handlers for PRD Module 11.2.
 *
 * Route map (all under /api/v1):
 *   GET    /workspaces/:workspaceId/members            listMembers       (admin)
 *   GET    /memberships/:membershipId                  getMember         (admin)
 *   PATCH  /memberships/:membershipId                  patchMember       (admin)
 *   DELETE /memberships/:membershipId                  removeMember      (admin)
 *   POST   /memberships/:membershipId/reinvite         reinviteMember    (admin)
 *   POST   /workspaces/:workspaceId/transfer-admin     transferAdmin     (admin)
 *   POST   /memberships/:membershipId/leave            logLeave          (admin | self)
 *   GET    /memberships/:membershipId/leave            listLeave         (admin | self)
 *   DELETE /leave/:leaveId                             deleteLeave       (admin | self)
 *
 * No ConsentGuard — these are workspace configuration and admin operations.
 * Consent_state is surfaced for operational purposes only (PRD §11.3).
 *
 * RBAC notes:
 *   Most endpoints are admin-only (RbacGuard at route registration).
 *   logLeave, listLeave, deleteLeave have dual RBAC (admin OR self);
 *   these handlers check role inline from req.activeMembership.
 *
 * Rules §8.3.1 — every request validated with Zod at the controller boundary.
 */

import { z }                             from 'zod';
import { AppError, buildErrorEnvelope }  from '../../shared/errors/codes.js';
import type { Request, Response }        from '../http/types.js';
import type { MembersManagementService } from './members-management.service.js';
import type { MembershipId, WorkspaceId, UserId } from '../../shared/types/branded.js';
import { pseudonymiseEmail, pseudonymiseName } from '../../shared/utils/pseudonymise.js';
import {
  MemberListQuerySchema,
  PatchMemberBodySchema,
  TransferAdminBodySchema,
  CreateLeaveBodySchema,
} from './members-management.schemas.js';

// ---------------------------------------------------------------------------
// Path param schemas
// ---------------------------------------------------------------------------

const WorkspaceIdParam  = z.object({ workspaceId:  z.string().uuid() });
const MembershipIdParam = z.object({ membershipId: z.string().uuid() });
const LeaveIdParam      = z.object({ leaveId:      z.string().uuid() });

// ---------------------------------------------------------------------------
// GET /workspaces/:workspaceId/members
// Auth: admin (RbacGuard at route registration)
// ---------------------------------------------------------------------------

/**
 * @openapi GET /api/v1/workspaces/{workspaceId}/members
 * Returns a paginated list of all members in a workspace.
 * Includes consent state for admin operational visibility (PRD §11.3).
 * Supports filters: role, status, consent_state, hasLinkedIdentities.
 * Cursor pagination; default page size 50.
 *
 * @example list active admins
 * GET /api/v1/workspaces/abc.../members?role=admin&status=active
 *
 * @example members without git identities linked
 * GET /api/v1/workspaces/abc.../members?hasLinkedIdentities=false
 */
export async function listMembers(
  req: Request,
  res: Response,
  service: MembersManagementService,
): Promise<void> {
  const { workspaceId } = WorkspaceIdParam.parse(req.params);
  const query           = MemberListQuerySchema.parse(req.query);

  const result = await service.listMembers(workspaceId as WorkspaceId, query);
  const items = req.workspace.pseudonymise_names
    ? result.items.map((item) => ({
        ...item,
        full_name: pseudonymiseName(item.membership_id),
        email: pseudonymiseEmail(item.email),
        platform_usernames: [],
      }))
    : result.items;
  res.status(200).json({ ...result, items });
}

// ---------------------------------------------------------------------------
// GET /memberships/:membershipId
// Auth: admin (RbacGuard at route registration)
// ---------------------------------------------------------------------------

/**
 * @openapi GET /api/v1/memberships/{membershipId}
 * Full detail for a single member.  Admin only.
 * Returns 404 when the membership does not exist in the caller's workspace.
 *
 * @example
 * GET /api/v1/memberships/3fa85f64-...
 */
export async function getMember(
  req: Request,
  res: Response,
  service: MembersManagementService,
): Promise<void> {
  const { membershipId } = MembershipIdParam.parse(req.params);
  const workspaceId      = req.activeMembership.workspaceId as WorkspaceId;

  const result = await service.getMemberDetail(
    membershipId as MembershipId,
    workspaceId,
  );
  res.status(200).json(req.workspace.pseudonymise_names
    ? {
        ...result,
        full_name: pseudonymiseName(result.membership_id),
        email: pseudonymiseEmail(result.email),
        platform_usernames: [],
      }
    : result);
}

// ---------------------------------------------------------------------------
// PATCH /memberships/:membershipId
// Auth: admin (RbacGuard at route registration)
// ---------------------------------------------------------------------------

/**
 * @openapi PATCH /api/v1/memberships/{membershipId}
 * Updates a member's role and/or admin notes.  Admin only.
 * At least one of `role` or `adminNotes` must be present.
 * Role changes check last-admin protection.
 * One audit_log entry written per call.
 *
 * @example demote to developer
 * { "role": "developer" }
 *
 * @example add private admin note
 * { "adminNotes": "On sabbatical Aug 2026." }
 *
 * @example clear admin note
 * { "adminNotes": null }
 */
export async function patchMember(
  req: Request,
  res: Response,
  service: MembersManagementService,
): Promise<void> {
  const { membershipId } = MembershipIdParam.parse(req.params);
  const workspaceId      = req.activeMembership.workspaceId as WorkspaceId;
  const actorUserId      = req.user.userId as UserId;
  const body             = PatchMemberBodySchema.parse(req.body);

  const result = await service.patchMember(
    membershipId as MembershipId,
    workspaceId,
    actorUserId,
    body,
  );
  res.status(200).json(result);
}

// ---------------------------------------------------------------------------
// DELETE /memberships/:membershipId
// Auth: admin (RbacGuard at route registration)
// ---------------------------------------------------------------------------

/**
 * @openapi DELETE /api/v1/memberships/{membershipId}
 * Soft-removes a member (status='removed').
 * All historical data is retained: commits, kudos, aggregates, audit trail.
 * Cannot remove the last active admin (LAST_ADMIN_PROTECTION).
 *
 * @example
 * DELETE /api/v1/memberships/3fa85f64-...
 * → 200 { membership_id, status: "removed", removed_at, ... }
 */
export async function removeMember(
  req: Request,
  res: Response,
  service: MembersManagementService,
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
// POST /memberships/:membershipId/reinvite
// Auth: admin (RbacGuard at route registration)
// ---------------------------------------------------------------------------

/**
 * @openapi POST /api/v1/memberships/{membershipId}/reinvite
 * Re-sends an invitation for an invited member whose token has expired.
 * Generates a new token hash; sends an invitation email after the DB update.
 * Returns 409 REINVITE_NOT_ELIGIBLE when the member is active, removed,
 * or their current invitation has not yet expired.
 *
 * @example
 * POST /api/v1/memberships/3fa85f64-.../reinvite
 * → 200 { membership_id, email, role, expires_at, resent_count }
 */
export async function reinviteMember(
  req: Request,
  res: Response,
  service: MembersManagementService,
): Promise<void> {
  const { membershipId } = MembershipIdParam.parse(req.params);
  const workspaceId      = req.activeMembership.workspaceId as WorkspaceId;
  const actorUserId      = req.user.userId as UserId;

  const result = await service.reinviteMember(
    membershipId as MembershipId,
    workspaceId,
    actorUserId,
  );
  res.status(200).json(req.workspace.pseudonymise_names
    ? { ...result, email: pseudonymiseEmail(result.email) }
    : result);
}

// ---------------------------------------------------------------------------
// POST /workspaces/:workspaceId/transfer-admin
// Auth: admin (RbacGuard at route registration — must be current admin)
// ---------------------------------------------------------------------------

/**
 * @openapi POST /api/v1/workspaces/{workspaceId}/transfer-admin
 * Transfers the admin role to another active member.
 * Requires the current admin to re-enter their password.
 * Atomic: both membership roles are updated in one transaction.
 *
 * @example transfer to alice, current admin becomes manager
 * {
 *   "toMembershipId": "3fa85f64-...",
 *   "newRole": "manager",
 *   "currentPassword": "••••••••"
 * }
 * → 200 { new_admin_membership_id, former_admin_membership_id, ... }
 */
export async function transferAdmin(
  req: Request,
  res: Response,
  service: MembersManagementService,
): Promise<void> {
  const { workspaceId }   = WorkspaceIdParam.parse(req.params);
  const actorMembershipId = req.activeMembership.membershipId as MembershipId;
  const actorUserId       = req.user.userId as UserId;
  const body              = TransferAdminBodySchema.parse(req.body);

  const result = await service.transferAdmin(
    workspaceId as WorkspaceId,
    actorMembershipId,
    actorUserId,
    body,
  );
  res.status(200).json(result);
}

// ---------------------------------------------------------------------------
// POST /memberships/:membershipId/leave
// Auth: admin (any membership) | developer (own membership only)
// ---------------------------------------------------------------------------

/**
 * @openapi POST /api/v1/memberships/{membershipId}/leave
 * Logs a leave period for a member.
 * Admin can log leave for any member.  Developer can log their own leave only.
 * Returns 403 when a developer attempts to log leave for another member.
 *
 * PRODUCT-DECISION-PENDING (PRD Appendix A): leave entry ownership model.
 * Currently both admin and developer can log leave.  Awaiting product confirmation.
 *
 * @example full-week leave
 * { "startDate": "2026-08-04", "endDate": "2026-08-08", "reason": "Annual leave" }
 */
export async function logLeave(
  req: Request,
  res: Response,
  service: MembersManagementService,
): Promise<void> {
  const { membershipId } = MembershipIdParam.parse(req.params);
  const workspaceId      = req.activeMembership.workspaceId as WorkspaceId;
  const actorUserId      = req.user.userId as UserId;
  const actorRole        = req.activeMembership.role as string;
  const body             = CreateLeaveBodySchema.parse(req.body);

  // Developers may only log leave for themselves
  if (actorRole !== 'admin' && membershipId !== (req.activeMembership.membershipId as string)) {
    throw new AppError('FORBIDDEN_ROLE');
  }

  const result = await service.logLeave(
    membershipId as MembershipId,
    workspaceId,
    actorUserId,
    body,
  );
  res.status(201).json(result);
}

// ---------------------------------------------------------------------------
// GET /memberships/:membershipId/leave
// Auth: admin | the member themselves
// ---------------------------------------------------------------------------

/**
 * @openapi GET /api/v1/memberships/{membershipId}/leave
 * Lists all leave entries for a membership.
 * Admin can view any member's leave.  Developer can view their own only.
 *
 * @example
 * GET /api/v1/memberships/3fa85f64-.../leave
 * → 200 { items: [{ id, start_date, end_date, reason, logged_by, ... }] }
 */
export async function listLeave(
  req: Request,
  res: Response,
  service: MembersManagementService,
): Promise<void> {
  const { membershipId } = MembershipIdParam.parse(req.params);
  const workspaceId      = req.activeMembership.workspaceId as WorkspaceId;
  const actorRole        = req.activeMembership.role as string;

  // Developers may only view their own leave
  if (actorRole !== 'admin' && membershipId !== (req.activeMembership.membershipId as string)) {
    throw new AppError('FORBIDDEN_ROLE');
  }

  const result = await service.listLeave(
    membershipId as MembershipId,
    workspaceId,
  );
  res.status(200).json(result);
}

// ---------------------------------------------------------------------------
// DELETE /leave/:leaveId
// Auth: admin | the user who logged the entry (verified by service via logged_by)
// ---------------------------------------------------------------------------

/**
 * @openapi DELETE /api/v1/leave/{leaveId}
 * Deletes a leave entry.
 * Admin can delete any entry.  Non-admin users can only delete entries they logged
 * (verified via leave_entries.logged_by).
 * Returns 403 LEAVE_DELETE_FORBIDDEN when a non-admin attempts to delete
 * an entry they did not log.
 *
 * @example
 * DELETE /api/v1/leave/3fa85f64-...
 * → 204
 */
export async function deleteLeave(
  req: Request,
  res: Response,
  service: MembersManagementService,
): Promise<void> {
  const { leaveId }  = LeaveIdParam.parse(req.params);
  const workspaceId  = req.activeMembership.workspaceId as WorkspaceId;
  const actorUserId  = req.user.userId as UserId;
  const isAdmin      = (req.activeMembership.role as string) === 'admin';

  await service.deleteLeave(leaveId, workspaceId, actorUserId, isAdmin);
  res.status(204).end();
}

// ---------------------------------------------------------------------------
// Error handler
// ---------------------------------------------------------------------------

export function membersManagementErrorHandler(
  err:  unknown,
  req:  Request,
  res:  Response,
): void {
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
