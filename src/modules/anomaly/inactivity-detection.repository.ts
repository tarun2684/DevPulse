/**
 * inactivity-detection.repository.ts — Module 8.1 Inactivity Detection.
 *
 * Reads source data for the anomaly.inactivity worker: active developer
 * memberships and their per-day activity flags from dev_daily_aggregates
 * (Module 3.2, migration 0019). Writes the idempotency ledger row
 * (migration 0048).
 *
 * "Activity" for suppression purposes (PRD §8.1) is commits > 0 OR
 * prs_opened > 0 OR prs_merged > 0 OR reviews_submitted > 0 OR
 * comments_made > 0 — any of these on a given day means the developer is
 * "still active" that day and inactivity must not be flagged for it, even
 * though the PRD frames the headline rule as "zero commits". A day with NO
 * dev_daily_aggregates row at all is treated as zero activity on every
 * dimension (the worker is computed for ALL developers regardless of
 * consent, Rules §4.10.1 — but a developer who did nothing has no row,
 * since dev_daily_aggregates is populated by the metrics.recompute_daily
 * worker only for days with at least one event in any source table; the
 * LEFT JOIN below makes the absence of a row equivalent to all-zero).
 */

import type { DatabaseClient } from '../../shared/db/types.js';
import type { WorkspaceId, MembershipId } from '../../shared/types/branded.js';

export interface ActiveDeveloperRow {
  membership_id: MembershipId;
  full_name:     string;
}

/** One day's activity flag for a membership, used to walk backward from check_date. */
export interface DailyActivityRow {
  date:       string; // 'YYYY-MM-DD'
  has_commit_activity:    boolean;
  has_other_activity:     boolean; // PR opened/merged, review submitted, or comment made
}

export class InactivityDetectionRepository {
  constructor(private readonly db: DatabaseClient) {}

  /**
   * All active developer memberships in the workspace — the population the
   * anomaly.inactivity worker iterates over. Role is restricted to
   * 'developer' per PRD §8.1 (managers/admins are not subject to inactivity
   * detection); status='active' excludes invited/removed memberships.
   *
   * @example
   * const devs = await repo.listActiveDevelopers(wsId);
   */
  async listActiveDevelopers(workspaceId: WorkspaceId, client: DatabaseClient = this.db): Promise<ActiveDeveloperRow[]> {
    const { rows } = await client.query<ActiveDeveloperRow>(
      `SELECT m.id AS membership_id, u.full_name
       FROM memberships m
       JOIN users u ON u.id = m.user_id
       WHERE m.workspace_id = $1::uuid
         AND m.role         = 'developer'
         AND m.status       = 'active'
       ORDER BY m.id ASC`,
      [workspaceId],
    );
    return rows;
  }

  /**
   * Per-day activity flags for one membership over
   * [fromDate, toDate] inclusive, newest first. Days with no
   * dev_daily_aggregates row are NOT returned by this query — the caller
   * (InactivityDetectionService) MUST treat any date in the requested range
   * that is absent from the result as all-zero activity (see module header
   * comment) when walking backward day-by-day.
   *
   * @example
   * const rows = await repo.findActivityRange(membershipId, '2026-06-10', '2026-06-19');
   */
  async findActivityRange(
    membershipId: MembershipId,
    fromDate: string,
    toDate: string,
    client: DatabaseClient = this.db,
  ): Promise<DailyActivityRow[]> {
    const { rows } = await client.query<DailyActivityRow>(
      `SELECT date::text AS date,
              (total_commits > 0) AS has_commit_activity,
              (prs_opened > 0 OR prs_merged > 0 OR reviews_submitted > 0 OR comments_made > 0) AS has_other_activity
       FROM dev_daily_aggregates
       WHERE membership_id = $1::uuid
         AND date BETWEEN $2::date AND $3::date
       ORDER BY date DESC`,
      [membershipId, fromDate, toDate],
    );
    return rows;
  }

  /**
   * The most recent date (any date, not just working days) on which the
   * developer had any commit, PR, review, or comment activity — used to
   * populate anomalies.detail.last_active_date. Returns null if the
   * developer has never had an activity row (e.g. brand-new member).
   *
   * @example
   * const lastActive = await repo.findLastActiveDate(membershipId);
   * // => '2026-06-17' | null
   */
  async findLastActiveDate(membershipId: MembershipId, client: DatabaseClient = this.db): Promise<string | null> {
    const { rows } = await client.query<{ date: string }>(
      `SELECT date::text AS date
       FROM dev_daily_aggregates
       WHERE membership_id = $1::uuid
         AND (total_commits > 0 OR prs_opened > 0 OR prs_merged > 0
              OR reviews_submitted > 0 OR comments_made > 0)
       ORDER BY date DESC
       LIMIT 1`,
      [membershipId],
    );
    return rows[0]?.date ?? null;
  }

  /**
   * Idempotent UPSERT into inactivity_detection_runs (migration 0048) —
   * replaying the same (workspace, membership, check_date) job is a no-op
   * side-effect-wise (Rules §5.2.5, §12.3).
   *
   * @example
   * await repo.recordRun({ workspaceId, membershipId, checkDate: '2026-06-19', flagged: true, anomalyId });
   */
  async recordRun(
    input: { workspaceId: WorkspaceId; membershipId: MembershipId; checkDate: string; flagged: boolean; anomalyId?: string },
    client: DatabaseClient = this.db,
  ): Promise<void> {
    await client.query(
      `INSERT INTO inactivity_detection_runs (workspace_id, membership_id, check_date, flagged, anomaly_id)
       VALUES ($1::uuid, $2::uuid, $3::date, $4::boolean, $5::uuid)
       ON CONFLICT (workspace_id, membership_id, check_date) DO UPDATE SET
         flagged    = $4::boolean,
         anomaly_id = $5::uuid`,
      [input.workspaceId, input.membershipId, input.checkDate, input.flagged, input.anomalyId ?? null],
    );
  }

  /**
   * Whether a run already exists for (workspace, membership, check_date) —
   * lets the service skip re-evaluation entirely on a pure job replay
   * (Rules §12.3).
   *
   * @example
   * const already = await repo.hasRun(wsId, membershipId, '2026-06-19');
   */
  async hasRun(workspaceId: WorkspaceId, membershipId: MembershipId, checkDate: string, client: DatabaseClient = this.db): Promise<boolean> {
    const { rows } = await client.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM inactivity_detection_runs
         WHERE workspace_id = $1::uuid AND membership_id = $2::uuid AND check_date = $3::date
       ) AS exists`,
      [workspaceId, membershipId, checkDate],
    );
    return rows[0]?.exists ?? false;
  }
}
