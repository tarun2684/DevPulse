/**
 * MembersService — role management, member removal, and git identity linking.
 *
 * Rules enforced:
 * §4.7.1  Every mutating operation writes audit_log in the same transaction.
 * No ConsentGuard — these are admin configuration operations, not individual
 * developer metrics.
 *
 * Last-admin protection:
 *   Before any role change or removal that would affect an admin, the service
 *   checks that at least one active admin remains.  If the target is the only
 *   admin, LAST_ADMIN_PROTECTION is thrown.
 *
 * Git identity uniqueness:
 *   The UNIQUE index on (workspace_id, platform, LOWER(handle)) is enforced
 *   by the DB.  A Postgres unique-violation error (code 23505) is caught and
 *   mapped to GIT_IDENTITY_CONFLICT.
 */

import { AppError }                       from '../../shared/errors/codes.js';
import type { DatabaseTransaction }       from '../../shared/db/types.js';
import type { WorkspaceId, UserId, MembershipId } from '../../shared/types/branded.js';
import type { MembershipsRepository }     from '../memberships/memberships.repository.js';
import type { GitIdentitiesRepository, GitIdentityId } from './git-identities.repository.js';
import type { AuditRepository }           from '../audit/audit.repository.js';
import type {
  ChangeRoleBody,
  AddGitIdentityBody,
  GitIdentityResponse,
  MemberResponse,
} from './members.schemas.js';

export class MembersService {
  constructor(
    private readonly membershipsRepo:   MembershipsRepository,
    private readonly gitIdentitiesRepo: GitIdentitiesRepository,
    private readonly auditRepo:         AuditRepository,
    private readonly withTransaction:   DatabaseTransaction,
  ) {}

  // ──────────────────────────────────────────────────────────────────────────
  // Role management
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Changes a member's role.
   *
   * Guards:
   *   - Membership must exist and be active.
   *   - If the current role is 'admin', check that at least one other admin
   *     will remain (LAST_ADMIN_PROTECTION).
   *
   * @example promote developer to manager
   * await membersService.changeRole(membershipId, workspaceId, actorUserId, { role: 'manager' });
   */
  async changeRole(
    membershipId:  MembershipId,
    workspaceId:   WorkspaceId,
    actorUserId:   UserId,
    body:          ChangeRoleBody,
  ): Promise<MemberResponse> {
    const membership = await this.membershipsRepo.findById(membershipId, workspaceId);
    if (!membership || membership.status === 'removed') throw new AppError('MEMBERSHIP_NOT_FOUND');

    // If demoting the only admin, block the action
    if (membership.role === 'admin' && body.role !== 'admin') {
      const adminCount = await this.membershipsRepo.countAdmins(workspaceId);
      if (adminCount <= 1) throw new AppError('LAST_ADMIN_PROTECTION');
    }

    // No-op if role is the same
    if (membership.role === body.role) {
      return {
        membership_id: membershipId as string,
        workspace_id:  workspaceId  as string,
        user_id:       membership.user_id,
        role:          membership.role,
        status:        membership.status as 'active',
        updated_at:    new Date().toISOString(),
      };
    }

    return this.withTransaction(async (tx) => {
      const { rows } = await tx.query<{ id: string; workspace_id: string; user_id: string; role: string; status: string; updated_at: Date }>(
        `UPDATE memberships
         SET role = $3::text, updated_at = now()
         WHERE id = $1::uuid AND workspace_id = $2::uuid AND status != 'removed'
         RETURNING id, workspace_id, user_id, role, status, updated_at`,
        [membershipId, workspaceId, body.role],
      );
      const updated = rows[0];
      if (!updated) throw new AppError('MEMBERSHIP_NOT_FOUND');

      await this.auditRepo.insert(
        {
          workspaceId,
          actorUserId,
          actionType:  'membership.role_changed',
          targetType:  'membership',
          targetId:    membershipId,
          priorState:  { role: membership.role },
          newState:    { role: body.role },
          metadata:    { user_id: membership.user_id },
        },
        tx,
      );

      return {
        membership_id: updated.id,
        workspace_id:  updated.workspace_id,
        user_id:       updated.user_id,
        role:          updated.role as 'admin' | 'manager' | 'developer',
        status:        updated.status as 'active',
        updated_at:    updated.updated_at.toISOString(),
      };
    });
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Member removal
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Removes a member from the workspace.
   * Sets status = 'removed'; all historical data is retained.
   * Consent state, metrics, and commits remain attributed to this membership.
   *
   * Guards:
   *   - Cannot remove an already-removed member (MEMBER_ALREADY_REMOVED).
   *   - Last-admin protection applies (LAST_ADMIN_PROTECTION).
   *
   * @example remove a developer
   * await membersService.removeMember(membershipId, workspaceId, actorUserId);
   */
  async removeMember(
    membershipId: MembershipId,
    workspaceId:  WorkspaceId,
    actorUserId:  UserId,
  ): Promise<MemberResponse> {
    const membership = await this.membershipsRepo.findById(membershipId, workspaceId);
    if (!membership) throw new AppError('MEMBERSHIP_NOT_FOUND');
    if (membership.status === 'removed') throw new AppError('MEMBER_ALREADY_REMOVED');

    // Protect the last admin
    if (membership.role === 'admin') {
      const adminCount = await this.membershipsRepo.countAdmins(workspaceId);
      if (adminCount <= 1) throw new AppError('LAST_ADMIN_PROTECTION');
    }

    return this.withTransaction(async (tx) => {
      const { rows } = await tx.query<{ id: string; workspace_id: string; user_id: string; role: string; status: string; updated_at: Date }>(
        `UPDATE memberships
         SET status = 'removed', updated_at = now()
         WHERE id = $1::uuid AND workspace_id = $2::uuid AND status = 'active'
         RETURNING id, workspace_id, user_id, role, status, updated_at`,
        [membershipId, workspaceId],
      );
      const removed = rows[0];
      if (!removed) throw new AppError('MEMBERSHIP_NOT_FOUND');

      await this.auditRepo.insert(
        {
          workspaceId,
          actorUserId,
          actionType:  'membership.removed',
          targetType:  'membership',
          targetId:    membershipId,
          priorState:  { role: membership.role, status: 'active' },
          newState:    { status: 'removed' },
          metadata:    { user_id: membership.user_id, role: membership.role },
        },
        tx,
      );

      return {
        membership_id: removed.id,
        workspace_id:  removed.workspace_id,
        user_id:       removed.user_id,
        role:          removed.role as 'admin' | 'manager' | 'developer',
        status:        'removed',
        updated_at:    removed.updated_at.toISOString(),
      };
    });
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Git identity management
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Lists all git handles linked to a workspace member.
   * Admin-only — git handles are admin configuration, not developer metrics.
   *
   * @example
   * const handles = await membersService.listGitIdentities(membershipId, workspaceId);
   */
  async listGitIdentities(
    membershipId: MembershipId,
    workspaceId:  WorkspaceId,
  ): Promise<GitIdentityResponse[]> {
    const membership = await this.membershipsRepo.findById(membershipId, workspaceId);
    if (!membership) throw new AppError('MEMBERSHIP_NOT_FOUND');

    const rows = await this.gitIdentitiesRepo.listForMembership(membershipId, workspaceId);
    return rows.map(r => this.#toGitResponse(r));
  }

  /**
   * Links a new git handle to a workspace member.
   *
   * A member can have multiple handles per platform (e.g. personal + work
   * GitHub accounts).  The same handle can only belong to ONE member within
   * a workspace (GIT_IDENTITY_CONFLICT on duplicate).
   *
   * @example link GitHub username
   * await membersService.addGitIdentity(membershipId, workspaceId, actorUserId, {
   *   platform: 'github', handle: 'alice-nguyen',
   * });
   */
  async addGitIdentity(
    membershipId: MembershipId,
    workspaceId:  WorkspaceId,
    actorUserId:  UserId,
    body:         AddGitIdentityBody,
  ): Promise<GitIdentityResponse> {
    const membership = await this.membershipsRepo.findById(membershipId, workspaceId);
    if (!membership || membership.status === 'removed') throw new AppError('MEMBERSHIP_NOT_FOUND');

    return this.withTransaction(async (tx) => {
      let row;
      try {
        row = await this.gitIdentitiesRepo.insert(
          {
            workspaceId,
            membershipId,
            platform:       body.platform,
            handle:         body.handle,
            externalUserId: body.external_user_id ?? null,
          },
          tx,
        );
      } catch (err: unknown) {
        // Postgres unique violation: same handle already linked in this workspace
        if ((err as { code?: string }).code === '23505') {
          throw new AppError('GIT_IDENTITY_CONFLICT', {
            platform: body.platform,
            handle:   body.handle,
          });
        }
        throw err;
      }

      await this.auditRepo.insert(
        {
          workspaceId,
          actorUserId,
          actionType:  'git_identity.linked',
          targetType:  'git_identity',
          targetId:    row.id,
          priorState:  null,
          newState:    { platform: row.platform, handle: row.handle },
          metadata:    { membership_id: membershipId },
        },
        tx,
      );

      return this.#toGitResponse(row);
    });
  }

  /**
   * Unlinks a git handle from a member.
   *
   * @example
   * await membersService.removeGitIdentity(gitIdentityId, workspaceId, actorUserId);
   */
  async removeGitIdentity(
    gitIdentityId: GitIdentityId,
    workspaceId:   WorkspaceId,
    actorUserId:   UserId,
  ): Promise<void> {
    const existing = await this.gitIdentitiesRepo.findById(gitIdentityId, workspaceId);
    if (!existing) throw new AppError('GIT_IDENTITY_NOT_FOUND');

    await this.withTransaction(async (tx) => {
      await this.gitIdentitiesRepo.delete(gitIdentityId, workspaceId, tx);

      await this.auditRepo.insert(
        {
          workspaceId,
          actorUserId,
          actionType:  'git_identity.unlinked',
          targetType:  'git_identity',
          targetId:    gitIdentityId,
          priorState:  { platform: existing.platform, handle: existing.handle },
          newState:    null,
          metadata:    { membership_id: existing.membership_id },
        },
        tx,
      );
    });
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Private helpers
  // ──────────────────────────────────────────────────────────────────────────

  #toGitResponse(row: { id: unknown; workspace_id: unknown; membership_id: unknown; platform: string; handle: string; external_user_id: string | null; created_at: Date }): GitIdentityResponse {
    return {
      id:               row.id as string,
      workspace_id:     row.workspace_id as string,
      membership_id:    row.membership_id as string,
      platform:         row.platform as 'github' | 'gitlab',
      handle:           row.handle,
      external_user_id: row.external_user_id,
      created_at:       row.created_at.toISOString(),
    };
  }
}
