/**
 * MembersManagementService — orchestrates Module 11.2 Member Management.
 *
 * Rules:
 * §4.7.1  Every mutating operation writes audit_log in the same transaction.
 * §5.4.3  No I/O inside DB transactions (email dispatch happens after commit).
 * §7.7    Services orchestrate repos; no SQL here.
 *
 * No ConsentGuard — these are admin configuration operations.
 * Consent_state is visible to admins for operational purposes (PRD §11.3):
 * knowing WHO has consented vs. not is different from seeing the data BEHIND
 * the consent.
 *
 * Last-admin protection (CANNOT_ORPHAN_WORKSPACE_ADMIN):
 *   Any change that would leave the workspace with zero active admins is
 *   blocked.  Applies to: patchMember (role change), removeMember, and is
 *   implicitly safe in transferAdmin (atomic swap).
 *
 * Reinvite flow:
 *   Generates a new raw token (crypto.randomBytes), hashes it with Argon2id,
 *   stores the hash, and dispatches the invitation email after the tx commits.
 *
 * Transfer-admin flow:
 *   Password re-verified via the injected AuthService before the DB update.
 *   Both membership rows are updated atomically in one SQL statement.
 *
 * Leave entry ownership:
 *   // PRODUCT-DECISION-PENDING (PRD Appendix A): Both admin and developer
 *   // may log leave in this implementation.  Controller enforces RBAC:
 *   // admin can create for any membership; developer can create for themselves.
 */

import { randomBytes }                          from 'node:crypto';
import { AppError }                             from '../../shared/errors/codes.js';
import type { DatabaseTransaction }             from '../../shared/db/types.js';
import type { WorkspaceId, MembershipId, UserId } from '../../shared/types/branded.js';
import type { MembersManagementRepository, MemberRow } from './members-management.repository.js';
import type { MembershipsRepository }           from '../memberships/memberships.repository.js';
import type { AuditRepository }                 from '../audit/audit.repository.js';
import type {
  PatchMemberBody,
  TransferAdminBody,
  CreateLeaveBody,
  MemberDetailResponse,
  MemberListResponse,
  PatchMemberResponse,
  RemoveMemberResponse,
  ReinviteResponse,
  TransferAdminResponse,
  LeaveEntryResponse,
  LeaveListResponse,
  MemberListQuery,
} from './members-management.schemas.js';

/** Minimal interface for password re-verification (transfer-admin flow). */
export interface AuthVerifier {
  verifyPassword(userId: UserId, plainPassword: string): Promise<boolean>;
}

/** Minimal interface for sending invitation emails after commit. */
export interface InvitationMailer {
  sendReinvite(options: {
    email:      string;
    role:       string;
    rawToken:   string;
    expiresAt:  Date;
    workspaceId: string;
  }): Promise<void>;
}

/** Minimal interface for hashing invitation tokens (Argon2id). */
export interface TokenHasher {
  hash(raw: string): Promise<string>;
}

// ── Cursor helpers ────────────────────────────────────────────────────────────

function encodeCursor(createdAt: Date, id: string): string {
  return Buffer.from(JSON.stringify({ createdAt: createdAt.toISOString(), id })).toString('base64url');
}

function decodeCursor(cursor: string): { createdAt: Date; id: string } | null {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as { createdAt: string; id: string };
    return { createdAt: new Date(parsed.createdAt), id: parsed.id };
  } catch {
    return null;
  }
}

// ── Row → response mapper ─────────────────────────────────────────────────────

function rowToMemberDetail(row: MemberRow): MemberDetailResponse {
  return {
    membership_id:        row.membership_id,
    workspace_id:         row.workspace_id,
    user_id:              row.user_id,
    full_name:            row.full_name,
    email:                row.email,
    role:                 row.role as MemberDetailResponse['role'],
    status:               row.membership_status as MemberDetailResponse['status'],
    admin_notes:          row.admin_notes,
    joined_at:            row.joined_at.toISOString(),
    removed_at:           row.removed_at ? row.removed_at.toISOString() : null,
    consent_state:        row.consent_state as MemberDetailResponse['consent_state'],
    metrics_consent:      row.metrics_consent,
    ai_narrative_consent: row.ai_narrative_consent,
    invited_at:           row.invited_at     ? row.invited_at.toISOString()     : null,
    accepted_at:          row.accepted_at    ? row.accepted_at.toISOString()    : null,
    consent_granted_at:   row.consent_granted_at ? row.consent_granted_at.toISOString() : null,
    paused_at:            row.paused_at      ? row.paused_at.toISOString()      : null,
    consent_updated_at:   row.consent_updated_at ? row.consent_updated_at.toISOString() : null,
    last_active_at:       row.last_active_at ?? null,
    platform_usernames:   (row.platform_usernames ?? []).map(gi => ({
      id:               gi.id,
      platform:         gi.platform as 'github' | 'gitlab',
      handle:           gi.handle,
      external_user_id: gi.external_user_id,
    })),
  };
}

// ── Service ───────────────────────────────────────────────────────────────────

export class MembersManagementService {
  constructor(
    private readonly mgmtRepo:       MembersManagementRepository,
    private readonly membershipsRepo: MembershipsRepository,
    private readonly auditRepo:       AuditRepository,
    private readonly authVerifier:    AuthVerifier,
    private readonly mailer:          InvitationMailer,
    private readonly tokenHasher:     TokenHasher,
    private readonly withTransaction: DatabaseTransaction,
  ) {}

  // ── List ──────────────────────────────────────────────────────────────────

  /**
   * Paginated member list.  Returns all members including removed ones
   * when status filter is 'removed'.  No ConsentGuard — consent_state is
   * operational metadata for admin (PRD §11.3).
   *
   * @example list active members with individual consent
   * await service.listMembers(workspaceId, {
   *   status: 'active',
   *   consent_state: 'individual_consent',
   *   limit: '50',
   * });
   */
  async listMembers(
    workspaceId: WorkspaceId,
    query:       MemberListQuery,
  ): Promise<MemberListResponse> {
    const cursor = query.cursor ? decodeCursor(query.cursor) : null;

    const rows = await this.mgmtRepo.listPage({
      workspaceId,
      roleFilter:      query.role          ?? null,
      statusFilter:    query.status        ?? null,
      consentFilter:   query.consent_state ?? null,
      hasIdentities:   query.hasLinkedIdentities ?? null,
      cursorCreatedAt: cursor?.createdAt ?? null,
      cursorId:        cursor?.id        ?? null,
      pageSize:        Number(query.limit),
    });

    const items = rows.map(rowToMemberDetail);
    const nextCursor =
      rows.length === Number(query.limit)
        ? encodeCursor(rows[rows.length - 1]!.joined_at, rows[rows.length - 1]!.membership_id)
        : null;

    return { items, nextCursor };
  }

  // ── Detail ────────────────────────────────────────────────────────────────

  /**
   * Full detail for a single member.
   *
   * @example
   * await service.getMemberDetail(membershipId, workspaceId);
   */
  async getMemberDetail(
    membershipId: MembershipId,
    workspaceId:  WorkspaceId,
  ): Promise<MemberDetailResponse> {
    const row = await this.mgmtRepo.findDetail(membershipId, workspaceId);
    if (!row) throw new AppError('MEMBERSHIP_NOT_FOUND');
    return rowToMemberDetail(row);
  }

  // ── Patch ─────────────────────────────────────────────────────────────────

  /**
   * Updates role and/or admin_notes for a membership.
   * Role changes are protected by last-admin guard.
   *
   * @example demote admin to manager
   * await service.patchMember(membershipId, workspaceId, actorUserId, { role: 'manager' });
   */
  async patchMember(
    membershipId: MembershipId,
    workspaceId:  WorkspaceId,
    actorUserId:  UserId,
    body:         PatchMemberBody,
  ): Promise<PatchMemberResponse> {
    const current = await this.membershipsRepo.findById(membershipId, workspaceId);
    if (!current || current.status === 'removed') throw new AppError('MEMBERSHIP_NOT_FOUND');

    // Last-admin protection for role changes
    if (body.role !== undefined && body.role !== current.role && current.role === 'admin') {
      const adminCount = await this.membershipsRepo.countAdmins(workspaceId);
      if (adminCount <= 1) throw new AppError('CANNOT_ORPHAN_WORKSPACE_ADMIN');
    }

    // Merge: keep current values for fields not present in body
    const newRole  = body.role       ?? current.role;
    // adminNotes: undefined = not in body (keep current); null = clear
    const newNotes = body.adminNotes !== undefined
      ? (body.adminNotes ?? null)
      : null; // we need the current notes — fetch from detail row
    // Re-fetch current notes only when adminNotes not in body
    let resolvedNotes: string | null;
    if (body.adminNotes !== undefined) {
      resolvedNotes = body.adminNotes ?? null;
    } else {
      const detail = await this.mgmtRepo.findDetail(membershipId, workspaceId);
      resolvedNotes = detail?.admin_notes ?? null;
    }

    return this.withTransaction(async (tx) => {
      const updated = await this.mgmtRepo.patch(membershipId, workspaceId, newRole, resolvedNotes, tx);
      if (!updated) throw new AppError('MEMBERSHIP_NOT_FOUND');

      const changedFields: string[] = [];
      if (body.role !== undefined && body.role !== current.role) changedFields.push('role');
      if (body.adminNotes !== undefined) changedFields.push('admin_notes');

      await this.auditRepo.insert(
        {
          workspaceId,
          actorUserId,
          actionType:  'membership.updated',
          targetType:  'membership',
          targetId:    membershipId,
          priorState:  { role: current.role },
          newState:    { role: newRole },
          metadata:    { user_id: current.user_id, changed_fields: changedFields },
        },
        tx,
      );

      return {
        membership_id: updated.membership_id,
        workspace_id:  updated.workspace_id,
        user_id:       updated.user_id,
        role:          updated.role as PatchMemberResponse['role'],
        status:        updated.status as PatchMemberResponse['status'],
        admin_notes:   updated.admin_notes,
        updated_at:    updated.updated_at.toISOString(),
      };
    });
  }

  // ── Remove ────────────────────────────────────────────────────────────────

  /**
   * Soft-removes a membership (status='removed', removed_at=now()).
   * Historical data — commits, kudos, aggregates — is fully retained.
   *
   * @example
   * await service.removeMember(membershipId, workspaceId, actorUserId);
   */
  async removeMember(
    membershipId: MembershipId,
    workspaceId:  WorkspaceId,
    actorUserId:  UserId,
  ): Promise<RemoveMemberResponse> {
    const current = await this.membershipsRepo.findById(membershipId, workspaceId);
    if (!current) throw new AppError('MEMBERSHIP_NOT_FOUND');
    if (current.status === 'removed') throw new AppError('MEMBER_ALREADY_REMOVED');

    if (current.role === 'admin') {
      const adminCount = await this.membershipsRepo.countAdmins(workspaceId);
      if (adminCount <= 1) throw new AppError('LAST_ADMIN_PROTECTION');
    }

    return this.withTransaction(async (tx) => {
      const removed = await this.mgmtRepo.setRemoved(membershipId, workspaceId, tx);
      if (!removed) throw new AppError('MEMBERSHIP_NOT_FOUND');

      await this.auditRepo.insert(
        {
          workspaceId,
          actorUserId,
          actionType:  'membership.removed',
          targetType:  'membership',
          targetId:    membershipId,
          priorState:  { role: current.role, status: current.status },
          newState:    { status: 'removed', removed_at: removed.removed_at.toISOString() },
          metadata:    { user_id: current.user_id, role: current.role },
        },
        tx,
      );

      return {
        membership_id: removed.membership_id,
        workspace_id:  removed.workspace_id,
        user_id:       removed.user_id,
        role:          removed.role as RemoveMemberResponse['role'],
        status:        'removed' as const,
        removed_at:    removed.removed_at.toISOString(),
      };
    });
  }

  // ── Reinvite ──────────────────────────────────────────────────────────────

  /**
   * Re-sends an invitation for a member whose token has expired.
   *
   * Eligibility:
   *   - Membership must have status='invited'
   *   - A non-accepted, non-revoked invitation must exist for the email
   *   - The invitation must have expired (expires_at < now())
   *
   * Flow (Rules §5.4.3 — no I/O inside tx):
   *   1. Check eligibility (DB reads outside tx).
   *   2. Generate new raw token; hash it (outside tx — Argon2id is slow).
   *   3. Transaction: update invitation token + audit log.
   *   4. Send email AFTER commit.
   *
   * @example
   * await service.reinviteMember(membershipId, workspaceId, actorUserId);
   */
  async reinviteMember(
    membershipId: MembershipId,
    workspaceId:  WorkspaceId,
    actorUserId:  UserId,
  ): Promise<ReinviteResponse> {
    const detail = await this.mgmtRepo.findDetail(membershipId, workspaceId);
    if (!detail) throw new AppError('MEMBERSHIP_NOT_FOUND');

    // Must be in invited state
    if (detail.membership_status !== 'invited') {
      throw new AppError('REINVITE_NOT_ELIGIBLE');
    }

    // Find the active (non-accepted, non-revoked) invitation
    const invitation = await this.mgmtRepo.findActiveInvitation(workspaceId, detail.email);
    if (!invitation) throw new AppError('REINVITE_NOT_ELIGIBLE');

    // Only reinvite expired tokens
    if (invitation.expires_at > new Date()) {
      throw new AppError('REINVITE_NOT_ELIGIBLE');
    }

    // Generate new token OUTSIDE transaction (Argon2id is slow)
    const rawToken   = randomBytes(32).toString('hex');
    const tokenHash  = await this.tokenHasher.hash(rawToken);
    const expiresAt  = new Date(Date.now() + 72 * 60 * 60 * 1000); // 72 hours

    const refreshed = await this.withTransaction(async (tx) => {
      const row = await this.mgmtRepo.refreshInvitationToken(
        invitation.id,
        tokenHash,
        expiresAt,
        tx,
      );
      if (!row) throw new AppError('INVITATION_NOT_FOUND');

      await this.auditRepo.insert(
        {
          workspaceId,
          actorUserId,
          actionType:  'membership.reinvited',
          targetType:  'membership',
          targetId:    membershipId,
          priorState:  { expires_at: invitation.expires_at.toISOString() },
          newState:    { expires_at: expiresAt.toISOString() },
          metadata:    { email: invitation.email, resent_count: row.resent_count },
        },
        tx,
      );

      return row;
    });

    // Send email AFTER transaction commits (Rules §5.4.3)
    await this.mailer.sendReinvite({
      email:       invitation.email,
      role:        invitation.role,
      rawToken,
      expiresAt,
      workspaceId: workspaceId as string,
    }).catch(() => {
      // Email failure is best-effort; invitation token is already updated.
      // Admin can trigger another reinvite.
    });

    return {
      membership_id: membershipId as string,
      email:         invitation.email,
      role:          invitation.role as ReinviteResponse['role'],
      expires_at:    refreshed.expires_at.toISOString(),
      resent_count:  refreshed.resent_count,
    };
  }

  // ── Transfer admin ────────────────────────────────────────────────────────

  /**
   * Atomically transfers the admin role from the current admin to a target member.
   *
   * Flow:
   *   1. Verify current admin's password (cannot skip — Rules §11.3).
   *   2. Verify target is an active member in this workspace.
   *   3. Transaction: update both membership roles + audit log.
   *
   * @example transfer to manager alice, current admin becomes developer
   * await service.transferAdmin(workspaceId, actorMembershipId, actorUserId, {
   *   toMembershipId: 'alice-membership-id',
   *   newRole: 'developer',
   *   currentPassword: '••••••••',
   * });
   */
  async transferAdmin(
    workspaceId:        WorkspaceId,
    actorMembershipId:  MembershipId,
    actorUserId:        UserId,
    body:               TransferAdminBody,
  ): Promise<TransferAdminResponse> {
    // Password re-verification (outside tx — no I/O inside tx)
    const passwordOk = await this.authVerifier.verifyPassword(actorUserId, body.currentPassword);
    if (!passwordOk) throw new AppError('PASSWORD_VERIFICATION_FAILED');

    // Verify target membership exists and is active in this workspace
    const target = await this.membershipsRepo.findById(
      body.toMembershipId as MembershipId,
      workspaceId,
    );
    if (!target || target.status !== 'active') {
      throw new AppError('TRANSFER_ADMIN_TARGET_NOT_MEMBER');
    }

    return this.withTransaction(async (tx) => {
      const updatedRows = await this.mgmtRepo.transferAdminRoles(
        workspaceId,
        actorMembershipId,
        body.toMembershipId as MembershipId,
        body.newRole,
        tx,
      );

      // Verify both rows were updated
      if (updatedRows.length !== 2) throw new AppError('MEMBERSHIP_NOT_FOUND');

      await this.auditRepo.insert(
        {
          workspaceId,
          actorUserId,
          actionType:  'workspace.admin_transferred',
          targetType:  'workspace',
          targetId:    workspaceId,
          priorState:  {
            admin_membership_id: actorMembershipId,
            admin_user_id:       actorUserId,
          },
          newState: {
            admin_membership_id: body.toMembershipId,
            new_admin_user_id:   target.user_id,
          },
          metadata: {
            former_admin_new_role: body.newRole,
          },
        },
        tx,
      );

      return {
        new_admin_membership_id:    body.toMembershipId,
        former_admin_membership_id: actorMembershipId as string,
        new_admin_role:             'admin',
        former_admin_role:          body.newRole,
      };
    });
  }

  // ── Leave entries ─────────────────────────────────────────────────────────

  /**
   * Logs a leave period for a membership.
   *
   * PRODUCT-DECISION-PENDING (PRD Appendix A): both admin and developer
   * can create leave entries.  Controller enforces RBAC (admin for any
   * membership, developer for their own only).
   *
   * @example admin logs a week of leave for a developer
   * await service.logLeave(membershipId, workspaceId, actorUserId, {
   *   startDate: '2026-08-04',
   *   endDate: '2026-08-08',
   *   reason: 'Annual leave',
   * });
   */
  async logLeave(
    membershipId: MembershipId,
    workspaceId:  WorkspaceId,
    actorUserId:  UserId,
    body:         CreateLeaveBody,
  ): Promise<LeaveEntryResponse> {
    // Membership must exist (removed members can still have leave logged for history)
    const current = await this.membershipsRepo.findById(membershipId, workspaceId);
    if (!current) throw new AppError('MEMBERSHIP_NOT_FOUND');

    return this.withTransaction(async (tx) => {
      const entry = await this.mgmtRepo.insertLeave(
        membershipId,
        workspaceId,
        body.startDate,
        body.endDate,
        body.reason ?? null,
        actorUserId,
        tx,
      );

      await this.auditRepo.insert(
        {
          workspaceId,
          actorUserId,
          actionType:  'membership.leave_logged',
          targetType:  'membership',
          targetId:    membershipId,
          priorState:  null,
          newState:    {
            start_date: body.startDate,
            end_date:   body.endDate,
            reason:     body.reason ?? null,
          },
          metadata: { leave_entry_id: entry.id, logged_by: actorUserId },
        },
        tx,
      );

      return this.#toLeaveResponse(entry);
    });
  }

  /**
   * Lists all leave entries for a membership.
   *
   * @example
   * await service.listLeave(membershipId, workspaceId);
   */
  async listLeave(
    membershipId: MembershipId,
    workspaceId:  WorkspaceId,
  ): Promise<LeaveListResponse> {
    const current = await this.membershipsRepo.findById(membershipId, workspaceId);
    if (!current) throw new AppError('MEMBERSHIP_NOT_FOUND');

    const entries = await this.mgmtRepo.listLeave(membershipId, workspaceId);
    return { items: entries.map(e => this.#toLeaveResponse(e)) };
  }

  /**
   * Deletes a leave entry.
   * RBAC: admin OR the user who logged it (checked by controller via logged_by).
   *
   * @example
   * await service.deleteLeave(leaveId, workspaceId, actorUserId);
   */
  async deleteLeave(
    leaveId:     string,
    workspaceId: WorkspaceId,
    actorUserId: UserId,
    isAdmin:     boolean,
  ): Promise<void> {
    const entry = await this.mgmtRepo.findLeave(leaveId, workspaceId);
    if (!entry) throw new AppError('LEAVE_NOT_FOUND');

    // Admin can delete any entry; developer can only delete entries they logged
    if (!isAdmin && entry.logged_by !== (actorUserId as string)) {
      throw new AppError('LEAVE_DELETE_FORBIDDEN');
    }

    await this.withTransaction(async (tx) => {
      const deleted = await this.mgmtRepo.deleteLeave(leaveId, workspaceId, tx);
      if (!deleted) throw new AppError('LEAVE_NOT_FOUND');

      await this.auditRepo.insert(
        {
          workspaceId,
          actorUserId,
          actionType:  'membership.leave_deleted',
          targetType:  'membership',
          targetId:    entry.membership_id as MembershipId,
          priorState:  {
            start_date: entry.start_date,
            end_date:   entry.end_date,
            reason:     entry.reason,
          },
          newState:    null,
          metadata:    { leave_entry_id: leaveId },
        },
        tx,
      );
    });
  }

  // ── Private helpers ───────────────────────────────────────────────────────

  #toLeaveResponse(entry: {
    id: string; membership_id: string; workspace_id: string;
    start_date: string; end_date: string; reason: string | null;
    logged_by: string; created_at: Date;
  }): LeaveEntryResponse {
    return {
      id:            entry.id,
      membership_id: entry.membership_id,
      workspace_id:  entry.workspace_id,
      start_date:    entry.start_date,
      end_date:      entry.end_date,
      reason:        entry.reason,
      logged_by:     entry.logged_by,
      created_at:    entry.created_at.toISOString(),
    };
  }
}
