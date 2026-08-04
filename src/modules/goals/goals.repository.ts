/**
 * goals.repository.ts — Module 9.4 Personal Goal Setting data access layer.
 *
 * Raw SQL only, no ORM (Rules §5.1).  All queries use positional bindings.
 * This repository is the sole module allowed to touch personal_goals and to
 * read ai_encouragement_opt_in from memberships.
 *
 * Cross-module restriction (Rules §7.3): other modules that need goal state
 * go through GoalsService, never this repository directly.
 */

import type { DatabaseClient, DatabaseTransaction } from '../../shared/db/types.js';
import type { WorkspaceId, MembershipId, UserId }   from '../../shared/types/branded.js';

// ---------------------------------------------------------------------------
// Row types
// ---------------------------------------------------------------------------

export interface GoalRow {
  id:                    string;
  membership_id:         string;
  kind:                  string;
  target:                Record<string, unknown>;
  period_type:           string;
  period_start:          string; // 'YYYY-MM-DD'
  period_end:            string; // 'YYYY-MM-DD'
  progress:              Record<string, unknown> | null;
  status:                string;
  completed_at:          Date | null;
  encouragement_sent_at: Date | null;
  created_at:            Date;
  updated_at:            Date;
}

export interface ActiveGoalForWorkerRow extends GoalRow {
  user_id:                string;
  ai_encouragement_opt_in: boolean;
  workspace_ai_enabled:   boolean;
}

export interface MembershipPreferencesRow {
  membership_id:           string;
  ai_encouragement_opt_in: boolean;
}

// ---------------------------------------------------------------------------
// Repository
// ---------------------------------------------------------------------------

export class GoalsRepository {
  constructor(private readonly db: DatabaseClient) {}

  /**
   * Resolves active membership for a user in a workspace.
   * Returns membership_id or null.
   */
  async findMembershipId(
    userId: UserId,
    workspaceId: WorkspaceId,
  ): Promise<MembershipId | null> {
    const { rows } = await this.db.query<{ id: string }>(
      `SELECT m.id
       FROM   memberships m
       WHERE  m.user_id      = $1::uuid
         AND  m.workspace_id = $2::uuid
         AND  m.status       = 'active'
         AND  m.deleted_at   IS NULL
       LIMIT 1`,
      [userId, workspaceId],
    );
    return (rows[0]?.id as MembershipId) ?? null;
  }

  /**
   * Creates a new goal.  ON CONFLICT DO NOTHING — returns null on duplicate.
   *
   * @example
   * const row = await repo.createGoal({ membershipId, kind, target, ... });
   * if (!row) throw new AppError('GOAL_DUPLICATE');
   */
  async createGoal(
    input: {
      membershipId: MembershipId;
      kind:         string;
      target:       Record<string, unknown>;
      periodType:   string;
      periodStart:  string;
      periodEnd:    string;
    },
    client: DatabaseClient | DatabaseTransaction = this.db,
  ): Promise<GoalRow | null> {
    const { rows } = await client.query<GoalRow>(
      `INSERT INTO personal_goals (membership_id, kind, target, period_type, period_start, period_end)
       VALUES ($1::uuid, $2::text, $3::jsonb, $4::text, $5::date, $6::date)
       ON CONFLICT DO NOTHING
       RETURNING
         id, membership_id, kind, target, period_type,
         period_start::text AS period_start,
         period_end::text   AS period_end,
         progress, status, completed_at, encouragement_sent_at,
         created_at, updated_at`,
      [
        input.membershipId,
        input.kind,
        JSON.stringify(input.target),
        input.periodType,
        input.periodStart,
        input.periodEnd,
      ],
    );
    return rows[0] ?? null;
  }

  /**
   * Lists goals with optional filters.
   */
  async listGoals(
    membershipId: MembershipId,
    filters: {
      kind?:        string;
      status?:      string;
      periodStart?: string;
      limit:        number;
      offset:       number;
    },
  ): Promise<GoalRow[]> {
    const { rows } = await this.db.query<GoalRow>(
      `SELECT
         id, membership_id, kind, target, period_type,
         period_start::text AS period_start,
         period_end::text   AS period_end,
         progress, status, completed_at, encouragement_sent_at,
         created_at, updated_at
       FROM   personal_goals
       WHERE  membership_id = $1::uuid
         AND  ($2::text IS NULL OR kind         = $2::text)
         AND  ($3::text IS NULL OR status       = $3::text)
         AND  ($4::date IS NULL OR period_start = $4::date)
       ORDER  BY period_start DESC, created_at DESC
       LIMIT  $5
       OFFSET $6`,
      [
        membershipId,
        filters.kind        ?? null,
        filters.status      ?? null,
        filters.periodStart ?? null,
        filters.limit,
        filters.offset,
      ],
    );
    return rows;
  }

  /**
   * Fetches one goal, asserting membership ownership.
   */
  async findGoalById(
    goalId: string,
    membershipId: MembershipId,
  ): Promise<GoalRow | null> {
    const { rows } = await this.db.query<GoalRow>(
      `SELECT
         id, membership_id, kind, target, period_type,
         period_start::text AS period_start,
         period_end::text   AS period_end,
         progress, status, completed_at, encouragement_sent_at,
         created_at, updated_at
       FROM   personal_goals
       WHERE  id            = $1::uuid
         AND  membership_id = $2::uuid`,
      [goalId, membershipId],
    );
    return rows[0] ?? null;
  }

  /**
   * Updates target and/or period on an active goal.
   * Returns null when no row matched (already completed/abandoned or wrong owner).
   */
  async updateGoal(
    goalId: string,
    membershipId: MembershipId,
    input: { target: Record<string, unknown>; periodStart: string; periodEnd: string },
    client: DatabaseClient | DatabaseTransaction = this.db,
  ): Promise<GoalRow | null> {
    const { rows } = await client.query<GoalRow>(
      `UPDATE personal_goals
       SET
         target       = $3::jsonb,
         period_start = $4::date,
         period_end   = $5::date,
         updated_at   = now()
       WHERE  id            = $1::uuid
         AND  membership_id = $2::uuid
         AND  status        = 'active'
       RETURNING
         id, membership_id, kind, target, period_type,
         period_start::text AS period_start,
         period_end::text   AS period_end,
         progress, status, completed_at, encouragement_sent_at,
         created_at, updated_at`,
      [goalId, membershipId, JSON.stringify(input.target), input.periodStart, input.periodEnd],
    );
    return rows[0] ?? null;
  }

  /**
   * Soft-deletes a goal by setting status='abandoned'.
   * Returns the updated row, or null when the goal was not active / not found.
   */
  async abandonGoal(
    goalId: string,
    membershipId: MembershipId,
    client: DatabaseClient | DatabaseTransaction = this.db,
  ): Promise<{ id: string; status: string } | null> {
    const { rows } = await client.query<{ id: string; status: string }>(
      `UPDATE personal_goals
       SET status = 'abandoned', updated_at = now()
       WHERE  id            = $1::uuid
         AND  membership_id = $2::uuid
         AND  status        = 'active'
       RETURNING id, status`,
      [goalId, membershipId],
    );
    return rows[0] ?? null;
  }

  /**
   * Returns active goals for a workspace, joined with membership opt-in
   * and workspace AI settings.  Used by the goal_progress worker.
   */
  async getActiveGoalsForWorkspace(
    workspaceId: WorkspaceId,
    today: string,
  ): Promise<ActiveGoalForWorkerRow[]> {
    const { rows } = await this.db.query<ActiveGoalForWorkerRow>(
      `SELECT
         g.id, g.membership_id, g.kind, g.target, g.period_type,
         g.period_start::text AS period_start,
         g.period_end::text   AS period_end,
         g.progress, g.status, g.completed_at, g.encouragement_sent_at,
         g.created_at, g.updated_at,
         m.user_id,
         m.ai_encouragement_opt_in,
         COALESCE(was.ai_enabled, TRUE) AS workspace_ai_enabled
       FROM   personal_goals g
       JOIN   memberships m ON m.id = g.membership_id
       LEFT   JOIN workspace_ai_settings was ON was.workspace_id = m.workspace_id
       WHERE  m.workspace_id = $1::uuid
         AND  g.status       = 'active'
         AND  g.period_end  >= $2::date
       ORDER  BY g.membership_id, g.period_start`,
      [workspaceId, today],
    );
    return rows;
  }

  /**
   * Reads aggregate data from dev_daily_aggregates for progress computation.
   */
  async getDailyAggForGoal(
    membershipId: MembershipId,
    periodStart: string,
    periodEnd: string,
  ): Promise<{ total_commits: number; total_reviews: number; active_day_count: number }> {
    const { rows } = await this.db.query<{
      total_commits: number;
      total_reviews: number;
      active_day_count: number;
    }>(
      `SELECT
         COALESCE(SUM(total_commits),     0)::int AS total_commits,
         COALESCE(SUM(reviews_submitted), 0)::int AS total_reviews,
         COUNT(*) FILTER (WHERE total_commits > 0)::int AS active_day_count
       FROM   dev_daily_aggregates
       WHERE  membership_id = $1::uuid
         AND  date         >= $2::date
         AND  date         <= $3::date`,
      [membershipId, periodStart, periodEnd],
    );
    return rows[0] ?? { total_commits: 0, total_reviews: 0, active_day_count: 0 };
  }

  /**
   * Reads the latest commit_context_score within the goal's period.
   * Returns null when no score exists in the window.
   */
  async getLatestCcsForGoal(
    membershipId: MembershipId,
    periodStart: string,
    periodEnd: string,
  ): Promise<number | null> {
    const { rows } = await this.db.query<{ score: number }>(
      `SELECT score
       FROM   commit_context_scores
       WHERE  membership_id = $1::uuid
         AND  date         >= $2::date
         AND  date         <= $3::date
       ORDER  BY date DESC
       LIMIT  1`,
      [membershipId, periodStart, periodEnd],
    );
    return rows[0]?.score ?? null;
  }

  /**
   * Writes progress back to the goal row (called by the worker).
   * Idempotent: overwriting with the same values has no side effects.
   */
  async updateGoalProgress(
    goalId: string,
    progress: { current_value: number; percent_complete: number; on_track: boolean },
    newStatus: 'active' | 'completed',
    completedAt: Date | null,
    encouragementSentAt: Date | null,
  ): Promise<void> {
    await this.db.query(
      `UPDATE personal_goals
       SET
         progress              = $2::jsonb,
         status                = $3::text,
         completed_at          = $4,
         encouragement_sent_at = COALESCE($5, encouragement_sent_at),
         updated_at            = now()
       WHERE  id = $1::uuid`,
      [
        goalId,
        JSON.stringify(progress),
        newStatus,
        completedAt    ?? null,
        encouragementSentAt ?? null,
      ],
    );
  }

  /**
   * Reads the developer's preference flags (ai_encouragement_opt_in).
   */
  async getMembershipPreferences(
    userId: UserId,
    workspaceId: WorkspaceId,
  ): Promise<MembershipPreferencesRow | null> {
    const { rows } = await this.db.query<MembershipPreferencesRow>(
      `SELECT m.id AS membership_id, m.ai_encouragement_opt_in
       FROM   memberships m
       WHERE  m.user_id      = $1::uuid
         AND  m.workspace_id = $2::uuid
         AND  m.status       = 'active'
         AND  m.deleted_at   IS NULL
       LIMIT 1`,
      [userId, workspaceId],
    );
    return rows[0] ?? null;
  }

  /**
   * Updates the developer's preference flags.
   */
  async updateMembershipPreferences(
    membershipId: MembershipId,
    aiEncouragementOptIn: boolean,
    client: DatabaseClient | DatabaseTransaction = this.db,
  ): Promise<MembershipPreferencesRow | null> {
    const { rows } = await client.query<MembershipPreferencesRow>(
      `UPDATE memberships
       SET ai_encouragement_opt_in = $2::boolean, updated_at = now()
       WHERE  id = $1::uuid
       RETURNING id AS membership_id, ai_encouragement_opt_in`,
      [membershipId, aiEncouragementOptIn],
    );
    return rows[0] ?? null;
  }
}
