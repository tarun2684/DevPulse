/**
 * PlanLimitCheck — enforces developer seat and repository count limits.
 *
 * These methods are called at the invitation-send boundary (Module 1.6) and
 * the repo-select boundary (Module 1.5) to prevent exceeding the plan's
 * numeric limits before attempting the database write.
 *
 * Rules §8.4.8: structured error codes with upgrade_to; never crash.
 *
 * No ConsentGuard — this is workspace configuration, not individual data.
 */

import { AppError }                from '../../shared/errors/codes.js';
import {
  getDeveloperLimit,
  getRepoLimit,
  nextTier,
  type PlanResolver,
}                                  from '../../shared/billing/plan-limits.js';
import type { WorkspaceId }        from '../../shared/types/branded.js';
import type { MembershipsRepository } from '../memberships/memberships.repository.js';
import type { RepositoriesRepository } from '../repositories/repositories.repository.js';

export interface LimitCheckResult {
  allowed:   boolean;
  current:   number;
  limit:     number | null;  // null = unlimited
}

export class PlanLimitCheckService {
  constructor(
    private readonly planResolver:   PlanResolver,
    private readonly membershipsRepo: MembershipsRepository,
    private readonly reposRepo:       RepositoriesRepository,
  ) {}

  /**
   * Checks whether the workspace can accept one or more new developer seats.
   *
   * Returns a LimitCheckResult.  If allowed=false, callers should throw
   * AppError('PLAN_LIMIT_DEVELOPERS', ...) — or use the throwing variant
   * assertDeveloperLimit() below.
   *
   * Admins and managers do not consume developer seats (only 'developer' role
   * memberships count against the plan limit, consistent with InvitationsService).
   *
   * @example
   * const check = await planLimitCheck.checkDeveloperLimit(workspaceId);
   * if (!check.allowed) {
   *   throw new AppError('PLAN_LIMIT_DEVELOPERS', {
   *     current: check.current, limit: check.limit, upgradeTo: ...
   *   });
   * }
   */
  async checkDeveloperLimit(workspaceId: WorkspaceId): Promise<LimitCheckResult> {
    const plan    = await this.planResolver.resolvePlan(workspaceId);
    const limit   = getDeveloperLimit(plan);

    if (limit === -1) {
      const current = await this.membershipsRepo.countCommittedSeats(workspaceId);
      return { allowed: true, current, limit: null };
    }

    const current = await this.membershipsRepo.countCommittedSeats(workspaceId);
    return { allowed: current < limit, current, limit };
  }

  /**
   * Throwing variant — throws PLAN_LIMIT_DEVELOPERS with structured details
   * when the workspace is at or over its seat limit.
   *
   * Used at invitation-send boundary (InvitationsService) where the caller
   * wants a single guard call that throws on failure.
   *
   * @example
   * await planLimitCheck.assertDeveloperLimit(workspaceId);
   * // throws PLAN_LIMIT_DEVELOPERS { current, limit, upgradeTo } for free plan at 3 seats
   */
  async assertDeveloperLimit(workspaceId: WorkspaceId): Promise<void> {
    const plan    = await this.planResolver.resolvePlan(workspaceId);
    const limit   = getDeveloperLimit(plan);
    if (limit === -1) return;

    const current = await this.membershipsRepo.countCommittedSeats(workspaceId);
    if (current >= limit) {
      throw new AppError('PLAN_LIMIT_DEVELOPERS', {
        current,
        limit,
        upgradeTo: nextTier(plan),
      });
    }
  }

  /**
   * Checks whether the workspace can add one or more monitored repositories.
   *
   * Returns a LimitCheckResult.  If allowed=false, callers should throw
   * AppError('PLAN_LIMIT_REPOS', ...) — or use the throwing variant below.
   *
   * @example
   * const check = await planLimitCheck.checkRepositoryLimit(workspaceId);
   * if (!check.allowed) throw new AppError('PLAN_LIMIT_REPOS', { ... });
   */
  async checkRepositoryLimit(workspaceId: WorkspaceId): Promise<LimitCheckResult> {
    const plan    = await this.planResolver.resolvePlan(workspaceId);
    const limit   = getRepoLimit(plan);

    if (limit === -1) {
      const current = await this.reposRepo.countMonitored(workspaceId);
      return { allowed: true, current, limit: null };
    }

    const current = await this.reposRepo.countMonitored(workspaceId);
    return { allowed: current < limit, current, limit };
  }

  /**
   * Throwing variant — throws PLAN_LIMIT_REPOS with structured details
   * when the workspace is at or over its repository limit.
   *
   * @example
   * await planLimitCheck.assertRepositoryLimit(workspaceId);
   */
  async assertRepositoryLimit(workspaceId: WorkspaceId): Promise<void> {
    const plan    = await this.planResolver.resolvePlan(workspaceId);
    const limit   = getRepoLimit(plan);
    if (limit === -1) return;

    const current = await this.reposRepo.countMonitored(workspaceId);
    if (current >= limit) {
      throw new AppError('PLAN_LIMIT_REPOS', {
        current,
        limit,
        upgradeTo: nextTier(plan),
      });
    }
  }
}
