/**
 * personal-dashboard.repository.ts — Module 9.1 Developer Personal Dashboard.
 *
 * All queries are keyed on membership_id derived from the authenticated session.
 * No ConsentGuard is invoked here: developer viewing their own data is
 * inherently authorised (PRD §9, Rules §4 — viewer === subject always returns
 * 'full' from the guard, but for /me/* endpoints the controller has already
 * verified req.user.id === membership.user_id before touching this layer).
 *
 * Rules §3.8   — named exports only.
 * Rules §5.2.7 — CTEs combine reads; no N+1 in production paths.
 * Rules §5.7   — no source code content.
 * Rules §10.3  — reads from pre-computed aggregate tables, never raw_events.
 */

import type { DatabaseClient } from '../../shared/db/types.js';
import type { MembershipId, WorkspaceId } from '../../shared/types/branded.js';

// ---------------------------------------------------------------------------
// Types returned by each query
// ---------------------------------------------------------------------------

export interface MembershipRow {
  membership_id:        MembershipId;
  workspace_id:         WorkspaceId;
  user_id:              string;
  role:                 string;
  status:               string;
  workspace_timezone:   string;
}

export interface SummaryCardsRow {
  commits_this_week: number;
  lines_added:       number;
  lines_removed:     number;
  lines_changed:     number;
  commits_in_range:  number;
  current_streak:    number;
}

export interface CommitContextScoreRow {
  score:                        number | null;
  consistency:                  number | null;
  depth:                        number | null;
  message_quality:              number | null;
  review_participation:         number | null;
  spread:                       number | null;
  active_days_in_window:        number;
  weights_used:                 Record<string, number>;
  trend_7d:                     number | null;
  trend_30d:                    number | null;
  message_quality_is_heuristic: boolean;
  score_date:                   string | null;
  computed_at:                  Date | null;
}

export interface HeatmapRow {
  date:         string; // 'YYYY-MM-DD'
  commit_count: number;
}

export interface PrActivityRow {
  prs_opened:    number;
  prs_merged:    number;
  prs_reviewed:  number;
  comments_made: number;
}

export interface IntentBreakdownRow {
  feature:       number;
  bugfix:        number;
  refactor:      number;
  test:          number;
  docs:          number;
  chore:         number;
  unclassified:  number;
  total_commits: number;
}

export interface MostActiveRow {
  busiest_day:              string | null;
  most_active_project_id:   string | null;
}

// ---------------------------------------------------------------------------
// Repository class
// ---------------------------------------------------------------------------

export class PersonalDashboardRepository {
  constructor(private readonly db: DatabaseClient) {}

  /**
   * Resolves the caller's active membership in the workspace.
   * Returns null when the user has no active membership (controller → 404).
   *
   * Called BEFORE any data query — establishes the membership_id that all
   * subsequent queries are keyed on. The /me endpoint never accepts a
   * membershipId parameter from the request (task spec / PRD §9 privacy model).
   *
   * @example
   * const m = await repo.findMembership(userId, workspaceId);
   * if (!m) throw new AppError('MEMBERSHIP_NOT_FOUND');
   */
  async findMembership(
    userId:      string,
    workspaceId: WorkspaceId,
  ): Promise<MembershipRow | null> {
    const { rows } = await this.db.query<MembershipRow>(
      `SELECT
         m.id           AS membership_id,
         m.workspace_id,
         m.user_id,
         m.role,
         m.status,
         w.timezone     AS workspace_timezone
       FROM memberships m
       INNER JOIN workspaces w ON w.id = m.workspace_id
       WHERE m.user_id      = $1::uuid
         AND m.workspace_id = $2::uuid
         AND m.status       = 'active'
         AND w.deleted_at   IS NULL`,
      [userId, workspaceId],
    );
    return rows[0] ?? null;
  }

  /**
   * Summary card values: commits_this_week, lines_changed, current_streak,
   * and commits_in_range over the requested date range.
   *
   * @example
   * const cards = await repo.getSummaryCards(membershipId, '2026-06-25', '2026-07-02');
   */
  async getSummaryCards(
    membershipId: MembershipId,
    rangeFrom:    string, // 'YYYY-MM-DD'
    rangeTo:      string, // 'YYYY-MM-DD'
  ): Promise<SummaryCardsRow> {
    const { rows } = await this.db.query<SummaryCardsRow>(
      `WITH
       range_totals AS (
         SELECT
           COALESCE(SUM(lines_added), 0)                     AS lines_added,
           COALESCE(SUM(lines_removed), 0)                   AS lines_removed,
           COALESCE(SUM(lines_added + lines_removed), 0)     AS lines_changed,
           COALESCE(SUM(total_commits), 0)                   AS commits_in_range
         FROM dev_daily_aggregates
         WHERE membership_id = $1::uuid
           AND date BETWEEN $2::date AND $3::date
       ),
       week_commits AS (
         SELECT COALESCE(SUM(total_commits), 0) AS commits_this_week
         FROM dev_daily_aggregates
         WHERE membership_id = $1::uuid
           AND date >= date_trunc('week', CURRENT_DATE)::date
       ),
       latest_week AS (
         SELECT streak_count
         FROM dev_weekly_aggregates
         WHERE membership_id = $1::uuid
         ORDER BY week_start DESC
         LIMIT 1
       )
       SELECT
         wc.commits_this_week,
         rt.lines_added,
         rt.lines_removed,
         rt.lines_changed,
         rt.commits_in_range,
         COALESCE(lw.streak_count, 0) AS current_streak
       FROM range_totals   rt
       CROSS JOIN week_commits wc
       LEFT  JOIN latest_week  lw ON TRUE`,
      [membershipId, rangeFrom, rangeTo],
    );
    // COALESCE guarantees a row — this is always non-null.
    return rows[0]!;
  }

  /**
   * Latest Commit Context Score row for the developer (most recent date ≤ today).
   * Returns null when no score has been computed yet (new developer, < 3 active days).
   *
   * Sub-score breakdown is always included — developer is always authorised to
   * see their own full breakdown (Transparency Mode default, PRD §9.1/§9.3).
   *
   * @example
   * const score = await repo.getLatestScore(membershipId, '2026-07-02');
   */
  async getLatestScore(
    membershipId: MembershipId,
    asOfDate:     string, // 'YYYY-MM-DD'
  ): Promise<CommitContextScoreRow | null> {
    const { rows } = await this.db.query<CommitContextScoreRow>(
      `SELECT
         score,
         consistency,
         depth,
         message_quality,
         review_participation,
         spread,
         active_days_in_window,
         weights_used,
         trend_7d,
         trend_30d,
         message_quality_is_heuristic,
         date::text         AS score_date,
         computed_at
       FROM commit_context_scores
       WHERE membership_id = $1::uuid
         AND date          <= $2::date
       ORDER BY date DESC
       LIMIT 1`,
      [membershipId, asOfDate],
    );
    return rows[0] ?? null;
  }

  /**
   * Warm-path heatmap cache read (activity_heatmap_cache, migration 0051).
   * Returns null on cache-miss or when the cached row has expired.
   *
   * @example
   * const cached = await repo.getCachedHeatmap(membershipId, '2026-07-02');
   * if (cached) return cached; // skip DB scan
   */
  async getCachedHeatmap(
    membershipId: MembershipId,
    asOfDate:     string, // 'YYYY-MM-DD'
  ): Promise<Array<{ date: string; commit_count: number }> | null> {
    const { rows } = await this.db.query<{ cache_payload: Array<{ date: string; commit_count: number }> }>(
      `SELECT cache_payload
       FROM activity_heatmap_cache
       WHERE membership_id = $1::uuid
         AND as_of_date    = $2::date
         AND expires_at    > now()`,
      [membershipId, asOfDate],
    );
    return rows[0]?.cache_payload ?? null;
  }

  /**
   * 90-day GitHub-style activity heatmap from dev_daily_aggregates.
   * Only returns rows with activity (commit_count > 0).
   * The service layer pads with zero-count days to guarantee exactly 90 entries.
   *
   * @example
   * const rows = await repo.getHeatmapRows(membershipId, '2026-07-02');
   */
  async getHeatmapRows(
    membershipId: MembershipId,
    asOfDate:     string, // 'YYYY-MM-DD'
  ): Promise<HeatmapRow[]> {
    const { rows } = await this.db.query<HeatmapRow>(
      `SELECT
         date::text      AS date,
         total_commits   AS commit_count
       FROM dev_daily_aggregates
       WHERE membership_id = $1::uuid
         AND date BETWEEN ($2::date - INTERVAL '89 days')::date AND $2::date
         AND total_commits > 0
       ORDER BY date ASC`,
      [membershipId, asOfDate],
    );
    return rows;
  }

  /**
   * Writes the 90-day heatmap to the warm-path cache.
   * Call this AFTER computing the fresh heatmap so subsequent requests
   * within the 1-hour warm-cache TTL skip the full range scan.
   *
   * @example
   * await repo.upsertHeatmapCache(membershipId, workspaceId, '2026-07-02', payload);
   */
  async upsertHeatmapCache(
    membershipId:  MembershipId,
    workspaceId:   WorkspaceId,
    asOfDate:      string,
    payload:       Array<{ date: string; commit_count: number }>,
    client:        DatabaseClient = this.db,
  ): Promise<void> {
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000); // +1 hour
    await client.query(
      `INSERT INTO activity_heatmap_cache
         (membership_id, workspace_id, as_of_date, cache_payload, expires_at, updated_at)
       VALUES ($1::uuid, $2::uuid, $3::date, $4::jsonb, $5::timestamptz, now())
       ON CONFLICT (membership_id, as_of_date) DO UPDATE
         SET cache_payload = EXCLUDED.cache_payload,
             expires_at    = EXCLUDED.expires_at,
             updated_at    = now()`,
      [membershipId, workspaceId, asOfDate, JSON.stringify(payload), expiresAt],
    );
  }

  /**
   * Per-day commit counts over the requested range for the daily activity chart.
   * Only returns rows with activity; service pads with zeros.
   *
   * @example
   * const rows = await repo.getDailyChart(membershipId, '2026-06-25', '2026-07-02');
   */
  async getDailyChart(
    membershipId: MembershipId,
    rangeFrom:    string,
    rangeTo:      string,
  ): Promise<HeatmapRow[]> {
    const { rows } = await this.db.query<HeatmapRow>(
      `SELECT
         date::text    AS date,
         total_commits AS commit_count
       FROM dev_daily_aggregates
       WHERE membership_id = $1::uuid
         AND date BETWEEN $2::date AND $3::date
       ORDER BY date ASC`,
      [membershipId, rangeFrom, rangeTo],
    );
    return rows;
  }

  /**
   * PR, review, and comment activity totals over the requested range.
   *
   * @example
   * const pr = await repo.getPrActivity(membershipId, '2026-06-25', '2026-07-02');
   */
  async getPrActivity(
    membershipId: MembershipId,
    rangeFrom:    string,
    rangeTo:      string,
  ): Promise<PrActivityRow> {
    const { rows } = await this.db.query<PrActivityRow>(
      `SELECT
         COALESCE(SUM(prs_opened),        0) AS prs_opened,
         COALESCE(SUM(prs_merged),        0) AS prs_merged,
         COALESCE(SUM(reviews_submitted), 0) AS prs_reviewed,
         COALESCE(SUM(comments_made),     0) AS comments_made
       FROM dev_daily_aggregates
       WHERE membership_id = $1::uuid
         AND date BETWEEN $2::date AND $3::date`,
      [membershipId, rangeFrom, rangeTo],
    );
    return rows[0]!;
  }

  /**
   * Commit intent distribution (raw counts) over the requested range.
   *
   * @example
   * const intent = await repo.getIntentBreakdown(membershipId, '2026-06-25', '2026-07-02');
   */
  async getIntentBreakdown(
    membershipId: MembershipId,
    rangeFrom:    string,
    rangeTo:      string,
  ): Promise<IntentBreakdownRow> {
    const { rows } = await this.db.query<IntentBreakdownRow>(
      `SELECT
         COALESCE(SUM((intent_distribution->>'feature')::int),      0) AS feature,
         COALESCE(SUM((intent_distribution->>'bugfix')::int),       0) AS bugfix,
         COALESCE(SUM((intent_distribution->>'refactor')::int),     0) AS refactor,
         COALESCE(SUM((intent_distribution->>'test')::int),         0) AS test,
         COALESCE(SUM((intent_distribution->>'docs')::int),         0) AS docs,
         COALESCE(SUM((intent_distribution->>'chore')::int),        0) AS chore,
         COALESCE(SUM((intent_distribution->>'unclassified')::int), 0) AS unclassified,
         COALESCE(SUM(total_commits), 0)                               AS total_commits
       FROM dev_daily_aggregates
       WHERE membership_id = $1::uuid
         AND date BETWEEN $2::date AND $3::date`,
      [membershipId, rangeFrom, rangeTo],
    );
    return rows[0]!;
  }

  /**
   * Most-active project and busiest day for the requested range.
   *
   * @example
   * const meta = await repo.getMostActiveAndBusiest(membershipId, '2026-06-25', '2026-07-02');
   */
  async getMostActiveAndBusiest(
    membershipId: MembershipId,
    rangeFrom:    string,
    rangeTo:      string,
  ): Promise<MostActiveRow> {
    const { rows } = await this.db.query<MostActiveRow>(
      `WITH
       busiest AS (
         SELECT date::text AS date
         FROM dev_daily_aggregates
         WHERE membership_id = $1::uuid
           AND date BETWEEN $2::date AND $3::date
           AND total_commits > 0
         ORDER BY total_commits DESC, date DESC
         LIMIT 1
       ),
       top_project AS (
         SELECT most_active_project_id
         FROM dev_weekly_aggregates
         WHERE membership_id = $1::uuid
           AND week_start    BETWEEN $2::date AND $3::date
           AND most_active_project_id IS NOT NULL
         GROUP BY most_active_project_id
         ORDER BY COUNT(*) DESC
         LIMIT 1
       )
       SELECT
         b.date                              AS busiest_day,
         tp.most_active_project_id::text     AS most_active_project_id
       FROM (SELECT 1 AS key) dummy
       LEFT JOIN busiest      b  ON TRUE
       LEFT JOIN top_project  tp ON TRUE`,
      [membershipId, rangeFrom, rangeTo],
    );
    return rows[0] ?? { busiest_day: null, most_active_project_id: null };
  }
}
