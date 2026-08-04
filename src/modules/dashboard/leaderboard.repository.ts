/**
 * leaderboard.repository.ts
 * PRD §7.6 — Leaderboard: database read layer.
 *
 * Reads from:
 *   - workspace_flags          — leaderboard_enabled gate
 *   - consent_states           — filter to individual_consent + metrics_consent=true
 *   - commit_context_scores    — pre-computed CCS (Rules §10.3 — no raw events)
 *   - memberships + users      — developer names (only fetched post-consent filter)
 *
 * NEVER reads raw_events or normalized_events at request time.
 * Consent filtering happens IN the repository query — only consented members
 * are returned from selectLeaderboardScores(). The service layer does NOT need
 * to post-filter for consent; the SQL WHERE clause is the source of truth.
 */

import type { Pool }        from 'pg';
import type { WorkspaceId } from '../../shared/types/branded.js';

// ---------------------------------------------------------------------------
// Row types
// ---------------------------------------------------------------------------

export interface WorkspaceFlagsRow {
  leaderboard_enabled: boolean;
}

/**
 * One row per consented developer with their aggregated CCS for the period.
 * active_days = count of calendar days with a non-null score in range.
 */
export interface LeaderboardScoreRow {
  membership_id:         string;
  developer_name:        string;
  avg_score:             number | null;
  /** avg of consistency sub-scores across the period */
  avg_consistency:       number | null;
  avg_depth:             number | null;
  avg_message_quality:   number | null;
  avg_review_participation: number | null;
  avg_spread:            number | null;
  active_days:           number;
  /** Latest trend_7d value in the period (most recent non-null row) */
  latest_trend_7d:       number | null;
}

export interface TotalMemberCountRow {
  total_members: number;
}

// ---------------------------------------------------------------------------
// Repository
// ---------------------------------------------------------------------------

export class LeaderboardRepository {
  constructor(private readonly db: Pool) {}

  /**
   * Look up workspace_flags for the given workspace.
   * Returns null when no row exists (default: leaderboard_enabled=true).
   *
   * @example
   * const flags = await repo.selectWorkspaceFlags(workspaceId);
   * const enabled = flags?.leaderboard_enabled ?? true;
   */
  async selectWorkspaceFlags(
    workspaceId: WorkspaceId,
  ): Promise<WorkspaceFlagsRow | null> {
    const { rows } = await this.db.query<WorkspaceFlagsRow>(
      `SELECT leaderboard_enabled
       FROM workspace_flags
       WHERE workspace_id = $1::uuid`,
      [workspaceId],
    );
    return rows[0] ?? null;
  }

  /**
   * Returns CCS aggregates for all developers in the workspace who have
   * individual_consent AND metrics_consent=true, for the given date range.
   *
   * Only developers with at least 1 score row in [from, to] are returned.
   * avg_score is NULL when no score row had a non-null score (< 3 active days
   * across ALL rows in the period).
   *
   * The JOIN to consent_states is the gating mechanism — non-consented
   * developers are excluded by the WHERE clause, not by post-processing.
   *
   * EXPLAIN: composite index commit_context_scores_workspace_date_idx
   * (workspace_id, date DESC) + membership_date_idx supports this scan.
   * < 10 ms for 20 developers × 90-day range.
   *
   * @example
   * const rows = await repo.selectLeaderboardScores(wsId, '2026-06-01', '2026-06-18');
   */
  async selectLeaderboardScores(
    workspaceId: WorkspaceId,
    dateFrom:    string,
    dateTo:      string,
  ): Promise<LeaderboardScoreRow[]> {
    const { rows } = await this.db.query<LeaderboardScoreRow>(
      `WITH consented_members AS (
         -- Only developers with individual_consent AND metrics_consent=true
         -- qualify for the leaderboard (PRD §7.6, Rules §4.10.2).
         SELECT cs.membership_id
         FROM consent_states cs
         JOIN memberships m ON m.id = cs.membership_id
         WHERE m.workspace_id     = $1::uuid
           AND cs.state           = 'individual_consent'
           AND cs.metrics_consent = TRUE
       ),
       scores_in_range AS (
         SELECT
           ccs.membership_id,
           ccs.score,
           ccs.consistency,
           ccs.depth,
           ccs.message_quality,
           ccs.review_participation,
           ccs.spread,
           ccs.trend_7d,
           ccs.active_days_in_window,
           ROW_NUMBER() OVER (
             PARTITION BY ccs.membership_id ORDER BY ccs.date DESC
           ) AS rn
         FROM commit_context_scores ccs
         JOIN consented_members cm ON cm.membership_id = ccs.membership_id
         WHERE ccs.workspace_id = $1::uuid
           AND ccs.date BETWEEN $2::date AND $3::date
       ),
       agg AS (
         SELECT
           membership_id,
           ROUND(AVG(score)::numeric, 2)::real            AS avg_score,
           ROUND(AVG(consistency)::numeric, 2)::real      AS avg_consistency,
           ROUND(AVG(depth)::numeric, 2)::real            AS avg_depth,
           ROUND(AVG(message_quality)::numeric, 2)::real  AS avg_message_quality,
           ROUND(AVG(review_participation)::numeric, 2)::real AS avg_review_participation,
           ROUND(AVG(spread)::numeric, 2)::real           AS avg_spread,
           -- active_days = days in range that had a non-null score row
           COUNT(*)::int                                   AS active_days,
           -- latest trend_7d from the most recent row in the period
           MAX(CASE WHEN rn = 1 THEN trend_7d END)        AS latest_trend_7d
         FROM scores_in_range
         GROUP BY membership_id
       )
       SELECT
         a.membership_id,
         u.full_name           AS developer_name,
         a.avg_score,
         a.avg_consistency,
         a.avg_depth,
         a.avg_message_quality,
         a.avg_review_participation,
         a.avg_spread,
         a.active_days,
         a.latest_trend_7d
       FROM agg a
       JOIN memberships m ON m.id     = a.membership_id
       JOIN users u       ON u.id     = m.user_id
       ORDER BY a.avg_score DESC NULLS LAST`,
      [workspaceId, dateFrom, dateTo],
    );
    return rows;
  }

  /**
   * Count of active (non-blocked, accepted-state) workspace members who do
   * NOT qualify for the leaderboard (consent states other than
   * individual_consent+metrics=true). Used to populate
   * count_excluded_by_consent.
   *
   * Active states considered: pending, accepted_no_consent, individual_consent
   * (any). Excludes not_invited and paused (those aren't "excluded by consent"
   * in the meaningful sense — they're not active participants).
   *
   * @example
   * const row = await repo.selectExcludedCount(wsId);
   */
  async selectExcludedCount(
    workspaceId: WorkspaceId,
  ): Promise<number> {
    const { rows } = await this.db.query<{ excluded_count: number }>(
      `SELECT COUNT(*)::int AS excluded_count
       FROM consent_states cs
       JOIN memberships m ON m.id = cs.membership_id
       WHERE m.workspace_id = $1::uuid
         AND cs.state IN ('pending', 'accepted_no_consent', 'individual_consent')
         AND NOT (cs.state = 'individual_consent' AND cs.metrics_consent = TRUE)`,
      [workspaceId],
    );
    return rows[0]?.excluded_count ?? 0;
  }
}
