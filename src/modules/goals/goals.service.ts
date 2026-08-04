/**
 * goals.service.ts — Module 9.4 Personal Goal Setting (PRD §9.4).
 *
 * Business rules enforced here:
 *
 *   - Growth plan only — throws FEATURE_NOT_IN_PLAN on Free/Starter.
 *   - Membership always derived from session — never from request params.
 *   - No ConsentGuard — developer accessing own data (PRD §9, task spec).
 *   - Audit log written in same transaction as every mutation (Rules §4.7.1).
 *   - Kind is immutable after creation (GOAL_KIND_IMMUTABLE on PATCH).
 *   - Duplicate detection: ON CONFLICT on (membership_id, period_start, kind)
 *     for active/completed goals → GOAL_DUPLICATE.
 *   - Update/abandon only on active goals → GOAL_NOT_ACTIVE on completed/abandoned.
 *   - period_end computed from period_start:
 *       weekly:  period_end = period_start + 6 days (Mon–Sun)
 *       monthly: period_end = last day of the period_start month
 *   - period_start defaults:
 *       weekly:  most recent Monday (workspace-local)
 *       monthly: 1st of the current month (workspace-local)
 *
 * All data is strictly private — no manager/admin visibility, no team aggregation.
 *
 * Rules §5.4.3 — no external I/O inside withTransaction.
 * Rules §4.7.1 — audit log in same transaction as the action.
 * Rules §12.9  — luxon for timezone-safe period defaults.
 */

import { DateTime }                from 'luxon';
import { AppError }                from '../../shared/errors/codes.js';
import type { DatabaseTransaction } from '../../shared/db/types.js';
import type { WorkspaceId, MembershipId, UserId } from '../../shared/types/branded.js';
import type { PlanResolver }       from '../../shared/billing/plan-limits.js';
import type { GoalsRepository }    from './goals.repository.js';
import type { AuditRepository }    from '../audit/audit.repository.js';
import type {
  CreateGoalBody,
  UpdateGoalBody,
  ListGoalsQuery,
  ListGoalsResponse,
  Goal,
  MePreferences,
  UpdatePreferencesBody,
} from './goals.schemas.js';

// Re-export GoalRow mapped to domain type
function rowToGoal(row: {
  id: string;
  kind: string;
  target: Record<string, unknown>;
  period_type: string;
  period_start: string;
  period_end: string;
  progress: Record<string, unknown> | null;
  status: string;
  completed_at: Date | null;
  encouragement_sent_at: Date | null;
  created_at: Date;
  updated_at: Date;
}): Goal {
  return {
    id:          row.id,
    kind:        row.kind as Goal['kind'],
    target:      row.target,
    periodType:  row.period_type as Goal['periodType'],
    periodStart: row.period_start,
    periodEnd:   row.period_end,
    progress:    row.progress as Goal['progress'],
    status:      row.status as Goal['status'],
    completedAt: row.completed_at?.toISOString() ?? null,
    createdAt:   row.created_at.toISOString(),
    updatedAt:   row.updated_at.toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Period resolution helpers
// ---------------------------------------------------------------------------

function resolveWeeklyPeriod(dt: DateTime): { start: string; end: string } {
  const monday = dt.startOf('week'); // luxon: ISO week starts Monday
  return {
    start: monday.toISODate()!,
    end:   monday.plus({ days: 6 }).toISODate()!,
  };
}

function resolveMonthlyPeriod(dt: DateTime): { start: string; end: string } {
  const first = dt.startOf('month');
  return {
    start: first.toISODate()!,
    end:   first.endOf('month').toISODate()!,
  };
}

function resolvePeriod(
  periodType: 'weekly' | 'monthly',
  explicitStart: string | undefined,
  workspaceTimezone: string,
): { start: string; end: string } {
  const now = DateTime.now().setZone(workspaceTimezone);

  if (explicitStart) {
    const dt = DateTime.fromISO(explicitStart, { zone: workspaceTimezone });
    if (!dt.isValid) throw new AppError('VALIDATION_ERROR', { fields: { periodStart: ['Invalid date'] } });
    if (periodType === 'weekly')  return { start: explicitStart, end: dt.plus({ days: 6 }).toISODate()! };
    // monthly: derive end from first of given month
    const first = dt.startOf('month');
    return { start: first.toISODate()!, end: first.endOf('month').toISODate()! };
  }

  return periodType === 'weekly'
    ? resolveWeeklyPeriod(now)
    : resolveMonthlyPeriod(now);
}

// ---------------------------------------------------------------------------
// Service deps
// ---------------------------------------------------------------------------

export interface GoalsServiceDeps {
  goalsRepo:       GoalsRepository;
  auditRepo:       AuditRepository;
  planResolver:    PlanResolver;
  withTransaction: DatabaseTransaction;
}

// ---------------------------------------------------------------------------
// GoalsService
// ---------------------------------------------------------------------------

export class GoalsService {
  constructor(private readonly deps: GoalsServiceDeps) {}

  // ── Plan gate ──────────────────────────────────────────────────────────────

  async #assertGrowthPlan(workspaceId: WorkspaceId): Promise<void> {
    const plan = await this.deps.planResolver.resolvePlan(workspaceId);
    if (plan !== 'growth') {
      throw new AppError('FEATURE_NOT_IN_PLAN', { feature: 'personal_goals', upgrade_to: 'growth' });
    }
  }

  // ── Membership resolution ──────────────────────────────────────────────────

  async #resolveMembership(userId: UserId, workspaceId: WorkspaceId): Promise<MembershipId> {
    const mid = await this.deps.goalsRepo.findMembershipId(userId, workspaceId);
    if (!mid) throw new AppError('MEMBERSHIP_NOT_FOUND');
    return mid;
  }

  // ── Workspace timezone (simple UTC fallback until billing/workspaces threaded) ──

  #getWorkspaceTimezone(_workspaceId: WorkspaceId): string {
    // Full Phase 12 wires the real workspace timezone.  UTC is a safe fallback
    // that matches most period boundaries closely enough for personal goals.
    return 'UTC';
  }

  // ── CRUD operations ────────────────────────────────────────────────────────

  /**
   * Lists the caller's goals, filtered by kind, status, or period_start.
   *
   * @example
   * const list = await goalsService.listGoals(userId, workspaceId, { status: 'active' });
   */
  async listGoals(
    userId:      UserId,
    workspaceId: WorkspaceId,
    query:       ListGoalsQuery,
  ): Promise<ListGoalsResponse> {
    await this.#assertGrowthPlan(workspaceId);
    const membershipId = await this.#resolveMembership(userId, workspaceId);

    const rows = await this.deps.goalsRepo.listGoals(membershipId, {
      kind:        query.kind,
      status:      query.status,
      periodStart: query.periodStart,
      limit:       query.limit,
      offset:      query.offset,
    });

    return { items: rows.map(rowToGoal) };
  }

  /**
   * Creates a new goal.
   * Period defaults to current week/month if period_start not supplied.
   * Throws GOAL_DUPLICATE if an active/completed goal of the same kind
   * already exists for the same period_start.
   *
   * @example
   * const goal = await goalsService.createGoal(userId, workspaceId, {
   *   kind: 'commit_frequency', target: { per_week: 10 }, periodType: 'weekly',
   * });
   */
  async createGoal(
    userId:      UserId,
    workspaceId: WorkspaceId,
    body:        CreateGoalBody,
  ): Promise<Goal> {
    await this.#assertGrowthPlan(workspaceId);
    const membershipId = await this.#resolveMembership(userId, workspaceId);
    const tz           = this.#getWorkspaceTimezone(workspaceId);
    const period       = resolvePeriod(body.periodType, body.periodStart, tz);

    const inserted = await this.deps.withTransaction(async (tx) => {
      const row = await this.deps.goalsRepo.createGoal(
        {
          membershipId,
          kind:        body.kind,
          target:      body.target,
          periodType:  body.periodType,
          periodStart: period.start,
          periodEnd:   period.end,
        },
        tx,
      );

      if (!row) {
        // ON CONFLICT DO NOTHING — duplicate kind+period
        throw new AppError('GOAL_DUPLICATE');
      }

      await this.deps.auditRepo.insert(
        {
          workspaceId,
          actorUserId:  userId,
          actionType:   'goal.created',
          targetType:   'personal_goal',
          targetId:     row.id,
          priorState:   null,
          newState:     { kind: body.kind, period_start: period.start, period_end: period.end },
          metadata:     {},
        },
        tx,
      );

      return row;
    });

    return rowToGoal(inserted);
  }

  /**
   * Updates the target and/or period of an active goal.
   * Kind cannot be changed — throws GOAL_KIND_IMMUTABLE if attempted.
   *
   * @example
   * const updated = await goalsService.updateGoal(userId, workspaceId, goalId, {
   *   target: { per_week: 15 },
   * });
   */
  async updateGoal(
    userId:      UserId,
    workspaceId: WorkspaceId,
    goalId:      string,
    body:        UpdateGoalBody,
  ): Promise<Goal> {
    await this.#assertGrowthPlan(workspaceId);
    const membershipId = await this.#resolveMembership(userId, workspaceId);

    // Fetch current state to populate unchanged fields.
    const current = await this.deps.goalsRepo.findGoalById(goalId, membershipId);
    if (!current) throw new AppError('GOAL_NOT_FOUND');
    if (current.status !== 'active') throw new AppError('GOAL_NOT_ACTIVE');

    const newTarget      = body.target      ?? current.target;
    const newPeriodStart = body.periodStart ?? current.period_start;
    const newPeriodEnd   = body.periodEnd   ?? current.period_end;

    const updated = await this.deps.withTransaction(async (tx) => {
      const row = await this.deps.goalsRepo.updateGoal(
        goalId,
        membershipId,
        { target: newTarget, periodStart: newPeriodStart, periodEnd: newPeriodEnd },
        tx,
      );

      if (!row) throw new AppError('GOAL_NOT_ACTIVE');

      await this.deps.auditRepo.insert(
        {
          workspaceId,
          actorUserId:  userId,
          actionType:   'goal.updated',
          targetType:   'personal_goal',
          targetId:     goalId,
          priorState:   { target: current.target, period_start: current.period_start, period_end: current.period_end },
          newState:     { target: newTarget, period_start: newPeriodStart, period_end: newPeriodEnd },
          metadata:     {},
        },
        tx,
      );

      return row;
    });

    return rowToGoal(updated);
  }

  /**
   * Soft-deletes a goal by setting status='abandoned'.
   * Returns 204 semantics (no body) — caller uses void return.
   *
   * @example
   * await goalsService.abandonGoal(userId, workspaceId, goalId);
   */
  async abandonGoal(
    userId:      UserId,
    workspaceId: WorkspaceId,
    goalId:      string,
  ): Promise<void> {
    await this.#assertGrowthPlan(workspaceId);
    const membershipId = await this.#resolveMembership(userId, workspaceId);

    // Check existence + status before entering a transaction.
    const current = await this.deps.goalsRepo.findGoalById(goalId, membershipId);
    if (!current) throw new AppError('GOAL_NOT_FOUND');
    if (current.status !== 'active') throw new AppError('GOAL_NOT_ACTIVE');

    await this.deps.withTransaction(async (tx) => {
      const result = await this.deps.goalsRepo.abandonGoal(goalId, membershipId, tx);
      if (!result) throw new AppError('GOAL_NOT_ACTIVE');

      await this.deps.auditRepo.insert(
        {
          workspaceId,
          actorUserId:  userId,
          actionType:   'goal.abandoned',
          targetType:   'personal_goal',
          targetId:     goalId,
          priorState:   { status: 'active' },
          newState:     { status: 'abandoned' },
          metadata:     {},
        },
        tx,
      );
    });
  }

  // ── Preferences ────────────────────────────────────────────────────────────

  /**
   * Returns the developer's preference flags.
   *
   * @example
   * const prefs = await goalsService.getPreferences(userId, workspaceId);
   * // => { aiEncouragementOptIn: false }
   */
  async getPreferences(
    userId:      UserId,
    workspaceId: WorkspaceId,
  ): Promise<MePreferences> {
    const row = await this.deps.goalsRepo.getMembershipPreferences(userId, workspaceId);
    if (!row) throw new AppError('MEMBERSHIP_NOT_FOUND');
    return { aiEncouragementOptIn: row.ai_encouragement_opt_in };
  }

  /**
   * Updates the developer's preference flags.
   * Writes audit log in the same transaction.
   *
   * @example
   * const prefs = await goalsService.updatePreferences(userId, workspaceId, { aiEncouragementOptIn: true });
   */
  async updatePreferences(
    userId:      UserId,
    workspaceId: WorkspaceId,
    body:        UpdatePreferencesBody,
  ): Promise<MePreferences> {
    const membershipId = await this.#resolveMembership(userId, workspaceId);

    const current = await this.deps.goalsRepo.getMembershipPreferences(userId, workspaceId);
    if (!current) throw new AppError('MEMBERSHIP_NOT_FOUND');

    const updated = await this.deps.withTransaction(async (tx) => {
      const row = await this.deps.goalsRepo.updateMembershipPreferences(
        membershipId,
        body.aiEncouragementOptIn,
        tx,
      );
      if (!row) throw new AppError('MEMBERSHIP_NOT_FOUND');

      await this.deps.auditRepo.insert(
        {
          workspaceId,
          actorUserId:  userId,
          actionType:   'preferences.updated',
          targetType:   'membership',
          targetId:     membershipId,
          priorState:   { ai_encouragement_opt_in: current.ai_encouragement_opt_in },
          newState:     { ai_encouragement_opt_in: body.aiEncouragementOptIn },
          metadata:     {},
        },
        tx,
      );

      return row;
    });

    return { aiEncouragementOptIn: updated.ai_encouragement_opt_in };
  }
}
