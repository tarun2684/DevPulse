/**
 * skill-profile.service.ts — Module 9.6 Skill and Focus Profile (PRD §9.6).
 *
 * Three public operations:
 *
 *   getMyProfile(userId, workspaceId)
 *     Developer-self view.  Returns full profile including history.
 *     Throws SKILL_PROFILE_NOT_FOUND when the worker hasn't run yet.
 *
 *   updateSharing(userId, workspaceId, sharedWithManager)
 *     Developer explicitly opts-in or out of sharing with manager.
 *     Writes audit log in same transaction (Rules §4.7.1).
 *
 *   getSharedProfile(requesterId, membershipId, workspaceId)
 *     Manager/Admin view.  Returns 404 (not 403) when not shared or missing.
 *     No metrics_consent required — sharing is its own independent gate (PRD §9.6).
 *     RBAC: requester must be Manager or Admin — enforced in controller.
 *
 * Privacy:
 *   - /me/* resolves membership from session only (Rules — Module 9 invariant).
 *   - Manager view: shared_with_manager is the only gate.  ConsentGuard is
 *     NOT applied (sharing is explicitly independent of metrics_consent).
 *   - Growth plan only for all three operations.
 *
 * Rules §5.4.3 — no external I/O inside DB transaction.
 * Rules §4.7.1 — audit log in same transaction as sharing toggle.
 *
 * @example
 * // Developer reads own profile
 * const profile = await service.getMyProfile(userId, workspaceId);
 *
 * @example
 * // Developer shares with manager
 * await service.updateSharing(userId, workspaceId, true);
 *
 * @example
 * // Manager reads developer's profile (only if shared)
 * const view = await service.getSharedProfile(managerId, membershipId, workspaceId);
 */

import { AppError }                   from '../../shared/errors/codes.js';
import type { UserId, WorkspaceId, MembershipId } from '../../shared/types/branded.js';
import type { AuditRepository }       from '../audit/audit.repository.js';
import type { SkillProfileRepository } from './skill-profile.repository.js';
import type { DatabaseTransaction }   from '../../shared/db/types.js';
import type {
  SkillProfileResponse,
  SkillProfileManagerView,
  ShareUpdateResponse,
  UpdateShareBody,
  SkillProfileRow,
  SkillProfileSharedRow,
} from './skill-profile.schemas.js';
import { SKILL_DIMENSIONS }           from './skill-profile.schemas.js';

// ---------------------------------------------------------------------------
// Deps
// ---------------------------------------------------------------------------

export interface SkillProfileServiceDeps {
  repo:            SkillProfileRepository;
  auditRepo:       AuditRepository;
  planResolver:    { resolvePlan(workspaceId: WorkspaceId): Promise<'free' | 'starter' | 'growth'> };
  withTransaction: DatabaseTransaction;
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export class SkillProfileService {
  constructor(private readonly deps: SkillProfileServiceDeps) {}

  // ── Private helpers ───────────────────────────────────────────────────────

  async #assertGrowthPlan(workspaceId: WorkspaceId): Promise<void> {
    const plan = await this.deps.planResolver.resolvePlan(workspaceId);
    if (plan !== 'growth') {
      throw new AppError('FEATURE_NOT_IN_PLAN', { upgrade_to: 'growth' });
    }
  }

  async #resolveMembership(userId: UserId, workspaceId: WorkspaceId): Promise<MembershipId> {
    const id = await this.deps.repo.findMembershipId(userId, workspaceId);
    if (!id) throw new AppError('MEMBERSHIP_NOT_FOUND');
    return id;
  }

  // ── GET /me/skill-profile ─────────────────────────────────────────────────

  /**
   * Developer-self: full profile including history.
   * Throws SKILL_PROFILE_NOT_FOUND when worker has not yet computed a profile.
   *
   * @example
   * const profile = await service.getMyProfile(userId, workspaceId);
   * // => { dimensions: [...], history: [...], sharedWithManager: false, computedAt: '...' }
   */
  async getMyProfile(
    userId:      UserId,
    workspaceId: WorkspaceId,
  ): Promise<SkillProfileResponse> {
    await this.#assertGrowthPlan(workspaceId);
    const membershipId = await this.#resolveMembership(userId, workspaceId);

    const row = await this.deps.repo.getProfile(membershipId);
    if (!row) throw new AppError('SKILL_PROFILE_NOT_FOUND');

    return this.#rowToResponse(row);
  }

  // ── PATCH /me/skill-profile/share ─────────────────────────────────────────

  /**
   * Developer opts-in or out of sharing their skill profile with the manager.
   * Writes an audit log entry in the same transaction (Rules §4.7.1).
   *
   * @example
   * const result = await service.updateSharing(userId, workspaceId, true);
   * // => { sharedWithManager: true }
   */
  async updateSharing(
    userId:            UserId,
    workspaceId:       WorkspaceId,
    body:              UpdateShareBody,
  ): Promise<ShareUpdateResponse> {
    await this.#assertGrowthPlan(workspaceId);
    const membershipId = await this.#resolveMembership(userId, workspaceId);

    const updated = await this.deps.withTransaction(async (tx) => {
      const row = await this.deps.repo.updateSharing(membershipId, body.sharedWithManager, tx);
      if (!row) throw new AppError('SKILL_PROFILE_NOT_FOUND');

      await this.deps.auditRepo.insert(
        {
          workspaceId,
          actorUserId:  userId,
          actionType:   body.sharedWithManager
            ? 'skill_profile.shared_with_manager'
            : 'skill_profile.unshared_from_manager',
          targetType:   'skill_profile',
          targetId:     membershipId,
          priorState:   null,
          newState:     null,
          metadata: {
            sharedWithManager: body.sharedWithManager,
          },
        },
        tx,
      );

      return row;
    });

    return { sharedWithManager: updated.shared_with_manager };
  }

  // ── GET /dashboard/individual/:membershipId/skill-profile ─────────────────

  /**
   * Manager/Admin view — returns the profile only when shared_with_manager=true.
   * Returns 404 in both cases: not found AND not shared.
   * This is by design — manager must not know whether a profile exists at all
   * if the developer hasn't shared it (prevents enumeration).
   *
   * ConsentGuard NOT applied: sharing is independent of metrics_consent (PRD §9.6).
   *
   * @example
   * const view = await service.getSharedProfile(managerId, membershipId, workspaceId);
   * // => { membershipId: '...', dimensions: [...], computedAt: '...' }
   */
  async getSharedProfile(
    _requesterId: UserId,
    membershipId: MembershipId,
    workspaceId:  WorkspaceId,
  ): Promise<SkillProfileManagerView> {
    await this.#assertGrowthPlan(workspaceId);

    const row = await this.deps.repo.getSharedProfile(membershipId, workspaceId);
    // Null means either: profile doesn't exist, or not shared.  Always 404.
    if (!row) throw new AppError('SKILL_PROFILE_NOT_FOUND');

    return this.#sharedRowToManagerView(row);
  }

  // ── Row mappers ───────────────────────────────────────────────────────────

  #rowToResponse(row: SkillProfileRow): SkillProfileResponse {
    return {
      dimensions:        this.#dimensionsToArray(row.dimensions),
      history:           row.history.map(h => ({
        computedAt: h.computed_at,
        dimensions: this.#dimensionsToArray(h.dimensions),
      })),
      sharedWithManager: row.shared_with_manager,
      computedAt:        row.computed_at.toISOString(),
    };
  }

  #sharedRowToManagerView(row: SkillProfileSharedRow): SkillProfileManagerView {
    return {
      membershipId: row.membership_id,
      dimensions:   this.#dimensionsToArray(row.dimensions),
      computedAt:   row.computed_at.toISOString(),
    };
  }

  /**
   * Convert the JSONB map { Frontend: 72, Backend: 55, ... } to the ordered
   * array format the schema expects, ensuring all 5 dimensions are present.
   * Missing dimensions default to 0 (shouldn't happen after worker runs, but
   * guards against partial data from schema evolution).
   */
  #dimensionsToArray(dims: Record<string, number>): Array<{ name: typeof SKILL_DIMENSIONS[number]; score: number }> {
    return SKILL_DIMENSIONS.map(name => ({
      name,
      score: dims[name] ?? 0,
    }));
  }
}
