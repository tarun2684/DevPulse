/**
 * kudos.repository.ts — Module 9.5 data access layer.
 *
 * Raw SQL only, no ORM (Rules §5.1).  All queries use positional bindings
 * ($1, $2, …).  This repository is the only place that touches the kudos and
 * kudos_daily_counts tables.
 *
 * Cross-module restriction (Rules §7.3): all other modules that need kudos
 * counts go through KudosService, never this repository directly.
 */

import type { DatabaseClient, DatabaseTransaction } from '../../shared/db/types.js';
import type { WorkspaceId, MembershipId, UserId }   from '../../shared/types/branded.js';

// ---------------------------------------------------------------------------
// Row types returned from the DB
// ---------------------------------------------------------------------------

export interface KudosRow {
  id:                  string;
  workspace_id:        string;
  from_membership_id:  string;
  to_membership_id:    string;
  target_kind:         'pr' | 'commit';
  target_ref:          string;
  message:             string | null;
  created_at:          Date;
}

export interface KudosWithGiverRow extends KudosRow {
  from_display_name:  string;
  from_avatar_url:    string | null;
}

export interface KudosWithReceiverRow extends KudosRow {
  to_display_name:  string;
  to_avatar_url:    string | null;
}

export interface KudosDailyCountRow {
  given_count: number;
}

interface TeamKudosRaw {
  top_givers:      Array<{ membership_id: string; display_name: string; avatar_url: string | null; kudos_given: number }> | null;
  top_receivers:   Array<{ membership_id: string; display_name: string; avatar_url: string | null; kudos_received: number }> | null;
  total_this_week: string; // Postgres returns bigint as string
  total_all_time:  string;
}

// ---------------------------------------------------------------------------
// Repository
// ---------------------------------------------------------------------------

export class KudosRepository {
  constructor(private readonly db: DatabaseClient) {}

  /**
   * Returns the current given_count for a giver on a workspace-local date.
   * Returns 0 when no row exists yet (first kudos of the day).
   *
   * @example
   * const n = await repo.getDailyCount(membershipId, '2026-07-02');
   */
  async getDailyCount(
    membershipId: MembershipId,
    countDate: string,
    client: DatabaseClient | DatabaseTransaction = this.db,
  ): Promise<number> {
    const { rows } = await client.query<KudosDailyCountRow>(
      `SELECT given_count
       FROM   kudos_daily_counts
       WHERE  membership_id = $1
         AND  count_date    = $2::date`,
      [membershipId, countDate],
    );
    return rows[0]?.given_count ?? 0;
  }

  /**
   * Validates that a commit exists in the workspace.
   * Returns true if found, false otherwise.
   */
  async commitExistsInWorkspace(
    commitId: string,
    workspaceId: WorkspaceId,
  ): Promise<boolean> {
    const { rows } = await this.db.query<{ id: string }>(
      `SELECT id
       FROM   commits
       WHERE  id           = $1::uuid
         AND  workspace_id = $2::uuid
       LIMIT 1`,
      [commitId, workspaceId],
    );
    return rows.length > 0;
  }

  /**
   * Validates that a pull request exists in the workspace.
   * Returns true if found, false otherwise.
   */
  async prExistsInWorkspace(
    prId: string,
    workspaceId: WorkspaceId,
  ): Promise<boolean> {
    const { rows } = await this.db.query<{ id: string }>(
      `SELECT id
       FROM   pull_requests
       WHERE  id           = $1::uuid
         AND  workspace_id = $2::uuid
       LIMIT 1`,
      [prId, workspaceId],
    );
    return rows.length > 0;
  }

  /**
   * Verifies that both fromMembershipId and toMembershipId are active members
   * of the same workspace.  Returns the workspace_id shared by both, or null.
   *
   * Used before inserting a kudos to guarantee cross-workspace kudos are impossible.
   */
  async findSharedWorkspace(
    fromMembershipId: MembershipId,
    toMembershipId: MembershipId,
  ): Promise<WorkspaceId | null> {
    const { rows } = await this.db.query<{ workspace_id: string }>(
      `SELECT a.workspace_id
       FROM   memberships a
       JOIN   memberships b
              ON  b.workspace_id = a.workspace_id
             AND  b.id           = $2::uuid
             AND  b.status       = 'active'
             AND  b.deleted_at   IS NULL
       WHERE  a.id         = $1::uuid
         AND  a.status     = 'active'
         AND  a.deleted_at IS NULL
       LIMIT 1`,
      [fromMembershipId, toMembershipId],
    );
    return (rows[0]?.workspace_id as WorkspaceId) ?? null;
  }

  /**
   * Resolves the caller's active membership in the workspace.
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
   * Resolves user_id from a membership id (to fan out the in-app notification).
   */
  async findUserIdByMembership(
    membershipId: MembershipId,
    client: DatabaseClient | DatabaseTransaction = this.db,
  ): Promise<UserId | null> {
    const { rows } = await client.query<{ user_id: string }>(
      `SELECT user_id
       FROM   memberships
       WHERE  id = $1::uuid
       LIMIT 1`,
      [membershipId],
    );
    return (rows[0]?.user_id as UserId) ?? null;
  }

  /**
   * Inserts the kudos row.  ON CONFLICT DO NOTHING — idempotent.
   * Returns the new row, or null if the conflict guard fired (duplicate).
   *
   * MUST be called inside a transaction that also calls upsertDailyCount.
   *
   * @example
   * const row = await repo.insertKudos({ workspaceId, fromMembershipId, ... }, tx);
   * if (!row) return { kudosId: null, outcome: 'already_sent' };
   */
  async insertKudos(
    input: {
      workspaceId:       WorkspaceId;
      fromMembershipId:  MembershipId;
      toMembershipId:    MembershipId;
      targetKind:        'pr' | 'commit';
      targetRef:         string;
      message:           string | null;
    },
    client: DatabaseTransaction,
  ): Promise<KudosRow | null> {
    const { rows } = await client.query<KudosRow>(
      `INSERT INTO kudos (workspace_id, from_membership_id, to_membership_id, target_kind, target_ref, message)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::text, $5::text, $6::text)
       ON CONFLICT (from_membership_id, target_kind, target_ref)
         DO NOTHING
       RETURNING id, workspace_id, from_membership_id, to_membership_id,
                 target_kind, target_ref, message, created_at`,
      [
        input.workspaceId,
        input.fromMembershipId,
        input.toMembershipId,
        input.targetKind,
        input.targetRef,
        input.message ?? null,
      ],
    );
    return rows[0] ?? null;
  }

  /**
   * Increments the daily kudos-given counter in the same transaction as the
   * kudos insert.  Returns the updated count.
   */
  async upsertDailyCount(
    membershipId: MembershipId,
    countDate: string,
    client: DatabaseTransaction,
  ): Promise<number> {
    const { rows } = await client.query<{ given_count: number }>(
      `INSERT INTO kudos_daily_counts (membership_id, count_date, given_count, updated_at)
       VALUES ($1::uuid, $2::date, 1, now())
       ON CONFLICT (membership_id, count_date)
         DO UPDATE SET
           given_count = kudos_daily_counts.given_count + 1,
           updated_at  = now()
       RETURNING given_count`,
      [membershipId, countDate],
    );
    return rows[0]?.given_count ?? 1;
  }

  /**
   * Kudos received by a membership, newest first.  Includes giver display info
   * even when giver is removed (past kudos remain visible — PRD §9.5).
   */
  async getReceived(
    toMembershipId: MembershipId,
    workspaceId: WorkspaceId,
    limit: number,
    offset: number,
  ): Promise<KudosWithGiverRow[]> {
    const { rows } = await this.db.query<KudosWithGiverRow>(
      `SELECT
         k.id, k.workspace_id, k.from_membership_id, k.to_membership_id,
         k.target_kind, k.target_ref, k.message, k.created_at,
         giver_u.display_name  AS from_display_name,
         giver_u.avatar_url    AS from_avatar_url
       FROM   kudos k
       JOIN   memberships giver_m ON giver_m.id = k.from_membership_id
       JOIN   users       giver_u ON giver_u.id = giver_m.user_id
       WHERE  k.to_membership_id = $1::uuid
         AND  k.workspace_id     = $2::uuid
       ORDER  BY k.created_at DESC
       LIMIT  $3
       OFFSET $4`,
      [toMembershipId, workspaceId, limit, offset],
    );
    return rows;
  }

  /**
   * Kudos given by a membership, newest first.  Includes receiver display info
   * even when receiver is removed.
   */
  async getGiven(
    fromMembershipId: MembershipId,
    workspaceId: WorkspaceId,
    limit: number,
    offset: number,
  ): Promise<KudosWithReceiverRow[]> {
    const { rows } = await this.db.query<KudosWithReceiverRow>(
      `SELECT
         k.id, k.workspace_id, k.from_membership_id, k.to_membership_id,
         k.target_kind, k.target_ref, k.message, k.created_at,
         recv_u.display_name   AS to_display_name,
         recv_u.avatar_url     AS to_avatar_url
       FROM   kudos k
       JOIN   memberships recv_m ON recv_m.id = k.to_membership_id
       JOIN   users       recv_u ON recv_u.id = recv_m.user_id
       WHERE  k.from_membership_id = $1::uuid
         AND  k.workspace_id       = $2::uuid
       ORDER  BY k.created_at DESC
       LIMIT  $3
       OFFSET $4`,
      [fromMembershipId, workspaceId, limit, offset],
    );
    return rows;
  }

  /**
   * Workspace-level kudos aggregates for GET /team/kudos.
   * Returns top_givers (10), top_receivers (10), total_this_week, total_all_time.
   * Includes members regardless of status (past kudos visible — PRD §9.5).
   *
   * @example
   * const summary = await repo.getTeamSummary(workspaceId, weekStart);
   */
  async getTeamSummary(
    workspaceId: WorkspaceId,
    weekStart: Date,
  ): Promise<TeamKudosRaw | null> {
    const { rows } = await this.db.query<TeamKudosRaw>(
      `WITH
       week_kudos AS (
         SELECT * FROM kudos
         WHERE  workspace_id = $1::uuid AND created_at >= $2
       ),
       all_kudos AS (
         SELECT * FROM kudos WHERE workspace_id = $1::uuid
       ),
       top_givers AS (
         SELECT k.from_membership_id AS membership_id,
                u.display_name, u.avatar_url,
                COUNT(*)::int         AS kudos_given
         FROM   all_kudos k
         JOIN   memberships m ON m.id = k.from_membership_id
         JOIN   users       u ON u.id = m.user_id
         GROUP  BY k.from_membership_id, u.display_name, u.avatar_url
         ORDER  BY kudos_given DESC
         LIMIT  10
       ),
       top_receivers AS (
         SELECT k.to_membership_id AS membership_id,
                u.display_name, u.avatar_url,
                COUNT(*)::int        AS kudos_received
         FROM   all_kudos k
         JOIN   memberships m ON m.id = k.to_membership_id
         JOIN   users       u ON u.id = m.user_id
         GROUP  BY k.to_membership_id, u.display_name, u.avatar_url
         ORDER  BY kudos_received DESC
         LIMIT  10
       ),
       totals AS (
         SELECT (SELECT COUNT(*) FROM week_kudos) AS total_this_week,
                (SELECT COUNT(*) FROM all_kudos)  AS total_all_time
       )
       SELECT
         (SELECT json_agg(json_build_object(
                   'membership_id', g.membership_id, 'display_name', g.display_name,
                   'avatar_url', g.avatar_url, 'kudos_given', g.kudos_given
                 ) ORDER BY g.kudos_given DESC)
          FROM top_givers g)      AS top_givers,
         (SELECT json_agg(json_build_object(
                   'membership_id', r.membership_id, 'display_name', r.display_name,
                   'avatar_url', r.avatar_url, 'kudos_received', r.kudos_received
                 ) ORDER BY r.kudos_received DESC)
          FROM top_receivers r)   AS top_receivers,
         t.total_this_week,
         t.total_all_time
       FROM totals t`,
      [workspaceId, weekStart.toISOString()],
    );
    return rows[0] ?? null;
  }
}
