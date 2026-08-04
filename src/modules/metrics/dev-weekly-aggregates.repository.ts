/**
 * dev-weekly-aggregates.repository.ts — Module 3.3 Developer Weekly Aggregates.
 *
 * Rolls up a developer's seven dev_daily_aggregates rows for an ISO week
 * (Monday-start, workspace-local) into one persisted record (Rules §10.3:
 * pre-compute heavy aggregates; §5.2.5 idempotent UPSERT).
 *
 * Computed for ALL developers regardless of consent state — visibility is
 * enforced at READ time only (mirrors Module 3.2's compute/read split,
 * Rules §4.10.1 governs exposure, not internal compute).
 *
 * ## Consistency score (0-100)
 * Measures how evenly commits were spread across the 7 calendar days:
 *
 *   consistency_score = 100 * (1 - min(1, stddev_pop(daily_commits) / mean(daily_commits)))
 *
 * computed over the 7 days' total_commits values (zeros included for inactive
 * days — silence IS the signal being penalised). Special cases:
 *   - mean == 0 (zero commits all week)         → 0  (nothing to be consistent about)
 *   - active_days <= 1 (can't measure spread)   → 0
 * A perfectly even week (same commit count every day) scores 100; a
 * burst-then-silence week (all commits on one day) scores near 0.
 *
 * ## Streak count
 * "Consecutive active days as of the end of this week, including carry-over
 * from prior weeks." An active day = total_commits > 0 OR any PR/review/
 * comment activity that day. Holidays (holiday_calendar) and approved leave
 * (leave_entries) are *skipped* — neither break nor extend the streak; the
 * walk simply continues past them. The walk starts at the last day of this
 * week (week_start + 6) and proceeds backward one calendar day at a time
 * until it hits a non-skippable day with zero activity.
 */

import type { DatabaseClient } from '../../shared/db/types.js';
import type { WorkspaceId, MembershipId } from '../../shared/types/branded.js';

export interface DevWeeklyAggregateRow {
  membership_id:             MembershipId;
  workspace_id:              WorkspaceId;
  week_start:                string; // 'YYYY-MM-DD' (Monday)
  total_commits:             number;
  lines_added:               number;
  lines_removed:             number;
  files_touched:             number;
  prs_opened:                number;
  prs_merged:                number;
  reviews_submitted:         number;
  comments_made:             number;
  repos_touched:             number;
  projects_touched:          number;
  active_days:               number;
  avg_commit_message_length: number | null;
  avg_daily_commits:         number;
  consistency_score:         number | null;
  busiest_day:               string | null;
  most_active_repository_id: string | null;
  most_active_project_id:    string | null;
  streak_count:              number;
  intent_distribution:       Record<string, number>;
  computed_at:               Date;
  created_at:                Date;
  updated_at:                Date;
}

export interface RecomputeWeeklyAggregateInput {
  workspaceId:  WorkspaceId;
  membershipId: MembershipId;
  /** Monday of the ISO week, workspace-local, 'YYYY-MM-DD'. */
  weekStart:    string;
  /** IANA timezone of the workspace — used for local-date bucketing of repo/project breadth. */
  timezone:     string;
}

export class DevWeeklyAggregatesRepository {
  constructor(private readonly db: DatabaseClient) {}

  /**
   * Recomputes the full weekly aggregate for one (membership, week_start)
   * from `dev_daily_aggregates` plus source tables, and UPSERTs the result.
   *
   * @example
   * const row = await repo.recompute({
   *   workspaceId: wsId, membershipId: memId,
   *   weekStart: '2026-06-01', timezone: 'America/New_York',
   * }, tx);
   */
  async recompute(
    input:  RecomputeWeeklyAggregateInput,
    client: DatabaseClient = this.db,
  ): Promise<DevWeeklyAggregateRow> {
    const { rows } = await client.query<DevWeeklyAggregateRow & { intent_distribution: unknown }>(
      `WITH week_bounds AS (
         SELECT $3::date AS week_start, ($3::date + 6) AS week_end
       ),
       -- The 7 daily rows for this membership in this week (may be fewer
       -- than 7 if the membership didn't exist for the full week — sums
       -- and averages naturally degrade gracefully).
       daily AS (
         SELECT d.*
         FROM dev_daily_aggregates d, week_bounds wb
         WHERE d.workspace_id  = $1::uuid
           AND d.membership_id = $2::uuid
           AND d.date BETWEEN wb.week_start AND wb.week_end
       ),
       sums AS (
         SELECT
           COALESCE(SUM(total_commits), 0)::int     AS total_commits,
           COALESCE(SUM(lines_added), 0)::int       AS lines_added,
           COALESCE(SUM(lines_removed), 0)::int     AS lines_removed,
           COALESCE(SUM(files_touched), 0)::int     AS files_touched,
           COALESCE(SUM(prs_opened), 0)::int        AS prs_opened,
           COALESCE(SUM(prs_merged), 0)::int        AS prs_merged,
           COALESCE(SUM(reviews_submitted), 0)::int AS reviews_submitted,
           COALESCE(SUM(comments_made), 0)::int     AS comments_made,
           COUNT(*) FILTER (WHERE total_commits > 0
                             OR prs_opened > 0 OR prs_merged > 0
                             OR reviews_submitted > 0 OR comments_made > 0)::smallint AS active_days,
           AVG(NULLIF(total_commits, 0))::real      AS avg_msg_denominator_unused,
           AVG(avg_commit_message_length) FILTER (WHERE total_commits > 0)::real AS avg_commit_message_length,
           AVG(total_commits)::real                 AS avg_daily_commits,
           -- Consistency: population stddev / mean over the 7 days' commit counts.
           AVG(total_commits)::float8               AS commits_mean,
           STDDEV_POP(total_commits)::float8        AS commits_stddev
         FROM daily
       ),
       -- Distinct repos/projects touched anywhere in the week — recomputed
       -- from raw commits (daily breadth figures can't be unioned without
       -- double counting overlaps).
       week_commits AS (
         SELECT c.*
         FROM commits c
         JOIN normalized_events ne ON ne.id = c.normalized_event_id
         JOIN week_bounds wb ON true
         WHERE c.workspace_id         = $1::uuid
           AND c.author_membership_id = $2::uuid
           AND ne.occurred_local_date BETWEEN wb.week_start AND wb.week_end
       ),
       breadth AS (
         SELECT
           COUNT(DISTINCT wc.repository_id)::smallint AS repos_touched,
           COUNT(DISTINCT pr.project_id)::smallint    AS projects_touched
         FROM week_commits wc
         LEFT JOIN project_repos pr ON pr.repository_id = wc.repository_id
       ),
       -- Busiest local date this week, by commit count.
       busiest AS (
         SELECT date AS busiest_day
         FROM daily
         WHERE total_commits > 0
         ORDER BY total_commits DESC, date ASC
         LIMIT 1
       ),
       -- Most-active repository this week, by commit count (ties broken by id for determinism).
       most_active_repo AS (
         SELECT repository_id
         FROM week_commits
         GROUP BY repository_id
         ORDER BY COUNT(*) DESC, repository_id ASC
         LIMIT 1
       ),
       -- Most-active project this week, by commit count attributed through repo->project.
       most_active_project AS (
         SELECT pr.project_id
         FROM week_commits wc
         JOIN project_repos pr ON pr.repository_id = wc.repository_id
         GROUP BY pr.project_id
         ORDER BY COUNT(*) DESC, pr.project_id ASC
         LIMIT 1
       ),
       -- Sum each day's intent_distribution JSONB into one weekly map.
       intent_pairs AS (
         SELECT key, SUM(value::int)::int AS n
         FROM daily, jsonb_each_text(daily.intent_distribution)
         GROUP BY key
       ),
       intent_json AS (
         SELECT COALESCE(jsonb_object_agg(key, n), '{}'::jsonb) AS distribution
         FROM intent_pairs
       )
       INSERT INTO dev_weekly_aggregates (
         membership_id, workspace_id, week_start,
         total_commits, lines_added, lines_removed, files_touched,
         prs_opened, prs_merged, reviews_submitted, comments_made,
         repos_touched, projects_touched, active_days,
         avg_commit_message_length, avg_daily_commits, consistency_score,
         busiest_day, most_active_repository_id, most_active_project_id,
         streak_count, intent_distribution,
         computed_at, updated_at
       )
       SELECT
         $2::uuid, $1::uuid, $3::date,
         s.total_commits, s.lines_added, s.lines_removed, s.files_touched,
         s.prs_opened, s.prs_merged, s.reviews_submitted, s.comments_made,
         b.repos_touched, b.projects_touched, s.active_days,
         s.avg_commit_message_length, COALESCE(s.avg_daily_commits, 0),
         CASE
           WHEN s.active_days <= 1 OR s.commits_mean IS NULL OR s.commits_mean = 0 THEN 0
           ELSE 100 * (1 - LEAST(1.0, s.commits_stddev / s.commits_mean))
         END,
         bd.busiest_day, mar.repository_id, map.project_id,
         $4::smallint, ij.distribution,
         now(), now()
       FROM sums s, breadth b, intent_json ij
       LEFT JOIN busiest bd            ON true
       LEFT JOIN most_active_repo mar  ON true
       LEFT JOIN most_active_project map ON true
       ON CONFLICT (membership_id, week_start) DO UPDATE SET
         total_commits             = EXCLUDED.total_commits,
         lines_added               = EXCLUDED.lines_added,
         lines_removed             = EXCLUDED.lines_removed,
         files_touched             = EXCLUDED.files_touched,
         prs_opened                = EXCLUDED.prs_opened,
         prs_merged                = EXCLUDED.prs_merged,
         reviews_submitted         = EXCLUDED.reviews_submitted,
         comments_made             = EXCLUDED.comments_made,
         repos_touched             = EXCLUDED.repos_touched,
         projects_touched          = EXCLUDED.projects_touched,
         active_days               = EXCLUDED.active_days,
         avg_commit_message_length = EXCLUDED.avg_commit_message_length,
         avg_daily_commits         = EXCLUDED.avg_daily_commits,
         consistency_score         = EXCLUDED.consistency_score,
         busiest_day               = EXCLUDED.busiest_day,
         most_active_repository_id = EXCLUDED.most_active_repository_id,
         most_active_project_id    = EXCLUDED.most_active_project_id,
         streak_count              = EXCLUDED.streak_count,
         intent_distribution       = EXCLUDED.intent_distribution,
         computed_at               = now(),
         updated_at                = now()
       RETURNING membership_id, workspace_id, week_start::text,
                 total_commits, lines_added, lines_removed, files_touched,
                 prs_opened, prs_merged, reviews_submitted, comments_made,
                 repos_touched, projects_touched, active_days,
                 avg_commit_message_length, avg_daily_commits, consistency_score,
                 busiest_day::text, most_active_repository_id::text, most_active_project_id::text,
                 streak_count, intent_distribution,
                 computed_at, created_at, updated_at`,
      [
        input.workspaceId,
        input.membershipId,
        input.weekStart,
        await this.computeStreak(input, client),
      ],
    );

    const row = rows[0];
    if (!row) {
      throw new Error('dev_weekly_aggregates upsert returned no row — invariant violation');
    }
    return { ...row, intent_distribution: row.intent_distribution as Record<string, number> };
  }

  /**
   * Walks backward one calendar day at a time from `weekStart + 6`, counting
   * consecutive "active or skippable" days, and stops at the first day that
   * is genuinely inactive (no commits/PRs/reviews/comments AND not a holiday
   * AND not covered by approved leave). Holidays and leave neither extend
   * nor break the count — they're transparent to the walk.
   *
   * Bounded to 180 days of lookback to guarantee termination — a streak
   * longer than that is not realistically meaningful and would indicate a
   * data anomaly rather than a true streak.
   */
  private async computeStreak(
    input:  RecomputeWeeklyAggregateInput,
    client: DatabaseClient,
  ): Promise<number> {
    const MAX_LOOKBACK_DAYS = 180;
    const { rows } = await client.query<{ active_date: string }>(
      `SELECT date::text AS active_date
       FROM dev_daily_aggregates
       WHERE workspace_id  = $1::uuid
         AND membership_id = $2::uuid
         AND date BETWEEN ($3::date + 6 - $4::int) AND ($3::date + 6)
         AND (total_commits > 0 OR prs_opened > 0 OR prs_merged > 0
              OR reviews_submitted > 0 OR comments_made > 0)`,
      [input.workspaceId, input.membershipId, input.weekStart, MAX_LOOKBACK_DAYS],
    );
    const activeDates = new Set(rows.map(r => r.active_date));

    const { rows: skipRows } = await client.query<{ skip_date: string }>(
      `SELECT date::text AS skip_date FROM (
         SELECT date FROM holiday_calendar
         WHERE workspace_id = $1::uuid
           AND date BETWEEN ($3::date + 6 - $4::int) AND ($3::date + 6)
         UNION
         SELECT generate_series(start_date, end_date, '1 day')::date AS date
         FROM leave_entries
         WHERE membership_id = $2::uuid
           AND start_date <= ($3::date + 6)
           AND end_date   >= ($3::date + 6 - $4::int)
       ) skippable
       WHERE date BETWEEN ($3::date + 6 - $4::int) AND ($3::date + 6)`,
      [input.workspaceId, input.membershipId, input.weekStart, MAX_LOOKBACK_DAYS],
    );
    const skippableDates = new Set(skipRows.map(r => r.skip_date));

    const weekEnd = addDays(input.weekStart, 6);
    let streak = 0;
    let cursor = weekEnd;
    for (let i = 0; i < MAX_LOOKBACK_DAYS; i++) {
      if (activeDates.has(cursor)) {
        streak += 1;
      } else if (!skippableDates.has(cursor)) {
        break;
      }
      // Active or skippable — continue walking backward either way.
      cursor = addDays(cursor, -1);
    }
    return streak;
  }

  /**
   * @example
   * const row = await repo.findByMembershipAndWeek(wsId, memId, '2026-06-01');
   */
  async findByMembershipAndWeek(
    workspaceId:  WorkspaceId,
    membershipId: MembershipId,
    weekStart:    string,
    client: DatabaseClient = this.db,
  ): Promise<DevWeeklyAggregateRow | null> {
    const { rows } = await client.query<DevWeeklyAggregateRow & { intent_distribution: unknown }>(
      `SELECT membership_id, workspace_id, week_start::text,
              total_commits, lines_added, lines_removed, files_touched,
              prs_opened, prs_merged, reviews_submitted, comments_made,
              repos_touched, projects_touched, active_days,
              avg_commit_message_length, avg_daily_commits, consistency_score,
              busiest_day::text, most_active_repository_id::text, most_active_project_id::text,
              streak_count, intent_distribution,
              computed_at, created_at, updated_at
       FROM dev_weekly_aggregates
       WHERE workspace_id = $1::uuid AND membership_id = $2::uuid AND week_start = $3::date`,
      [workspaceId, membershipId, weekStart],
    );
    const row = rows[0];
    if (!row) return null;
    return { ...row, intent_distribution: row.intent_distribution as Record<string, number> };
  }

  /**
   * Lists weekly aggregates for one membership, newest first, cursor-paginated on `week_start`.
   *
   * @example
   * const rows = await repo.listForMembership(wsId, memId, {
   *   fromWeek: '2026-05-04', toWeek: '2026-06-01', cursorWeekStart: undefined, pageSize: 8,
   * });
   */
  async listForMembership(
    workspaceId:  WorkspaceId,
    membershipId: MembershipId,
    filters: {
      fromWeek?:        string;
      toWeek?:          string;
      cursorWeekStart?: string;
      pageSize:         number;
    },
    client: DatabaseClient = this.db,
  ): Promise<DevWeeklyAggregateRow[]> {
    const { rows } = await client.query<DevWeeklyAggregateRow & { intent_distribution: unknown }>(
      `SELECT membership_id, workspace_id, week_start::text,
              total_commits, lines_added, lines_removed, files_touched,
              prs_opened, prs_merged, reviews_submitted, comments_made,
              repos_touched, projects_touched, active_days,
              avg_commit_message_length, avg_daily_commits, consistency_score,
              busiest_day::text, most_active_repository_id::text, most_active_project_id::text,
              streak_count, intent_distribution,
              computed_at, created_at, updated_at
       FROM dev_weekly_aggregates
       WHERE workspace_id              = $1::uuid
         AND membership_id             = $2::uuid
         AND ($3::date IS NULL         OR week_start >= $3::date)
         AND ($4::date IS NULL         OR week_start <= $4::date)
         AND ($5::date IS NULL         OR week_start <  $5::date)
       ORDER BY week_start DESC
       LIMIT LEAST($6::integer, 100)`,
      [
        workspaceId, membershipId,
        filters.fromWeek        ?? null,
        filters.toWeek          ?? null,
        filters.cursorWeekStart ?? null,
        filters.pageSize,
      ],
    );
    return rows.map(row => ({ ...row, intent_distribution: row.intent_distribution as Record<string, number> }));
  }

  /**
   * Aggregate-only summary for a membership over a week range — used when
   * ConsentGuard returns 'aggregate_only' (Rules §4.3).
   *
   * @example
   * const s = await repo.summarizeForMembership(wsId, memId, { fromWeek: '2026-05-04', toWeek: '2026-06-01' });
   */
  async summarizeForMembership(
    workspaceId:  WorkspaceId,
    membershipId: MembershipId,
    filters: { fromWeek?: string; toWeek?: string },
    client: DatabaseClient = this.db,
  ): Promise<{ activeWeeks: number; totalCommits: number; linesAdded: number; linesRemoved: number }> {
    const { rows } = await client.query<{
      active_weeks: string; total_commits: string; lines_added: string; lines_removed: string;
    }>(
      `SELECT COUNT(*) FILTER (WHERE total_commits > 0)::text AS active_weeks,
              COALESCE(SUM(total_commits), 0)::text           AS total_commits,
              COALESCE(SUM(lines_added), 0)::text             AS lines_added,
              COALESCE(SUM(lines_removed), 0)::text           AS lines_removed
       FROM dev_weekly_aggregates
       WHERE workspace_id      = $1::uuid
         AND membership_id     = $2::uuid
         AND ($3::date IS NULL OR week_start >= $3::date)
         AND ($4::date IS NULL OR week_start <= $4::date)`,
      [workspaceId, membershipId, filters.fromWeek ?? null, filters.toWeek ?? null],
    );
    const row = rows[0];
    return {
      activeWeeks:  row ? Number(row.active_weeks)  : 0,
      totalCommits: row ? Number(row.total_commits) : 0,
      linesAdded:   row ? Number(row.lines_added)   : 0,
      linesRemoved: row ? Number(row.lines_removed) : 0,
    };
  }
}

/** Adds (or subtracts, with a negative `days`) whole days to a 'YYYY-MM-DD' date string. */
function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const dt = new Date(Date.UTC(y as number, (m as number) - 1, (d as number) + days));
  return dt.toISOString().slice(0, 10);
}
