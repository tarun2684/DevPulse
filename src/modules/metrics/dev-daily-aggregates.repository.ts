/**
 * dev-daily-aggregates.repository.ts — Module 3.2 Developer Daily Aggregates.
 *
 * Computes and persists per-membership, per-local-date rollups from raw
 * normalized activity (commits, PRs, reviews, comments). Single CTE-based
 * query per (membership, date) — Rules §5.2.7 (combine N reads into one,
 * avoid N+1) and §10.3 (pre-compute heavy aggregates, store them).
 *
 * Idempotent via UPSERT (Rules §5.2.5): replaying the same job recomputes
 * from source tables and overwrites — true idempotency, not dedup-guarding.
 *
 * Computed for ALL developers regardless of consent state (PRD §3.2 / task
 * spec) — visibility is enforced at READ time by the controller via
 * ConsentGuard, never at compute time (Rules §4.10.1: restrictive by default
 * applies to *exposure*, not to whether the system is permitted to compute).
 */

import type { DatabaseClient }   from '../../shared/db/types.js';
import type { WorkspaceId, MembershipId } from '../../shared/types/branded.js';

export interface DevDailyAggregateRow {
  membership_id:             MembershipId;
  workspace_id:              WorkspaceId;
  date:                      string; // 'YYYY-MM-DD'
  total_commits:             number;
  lines_added:               number;
  lines_removed:             number;
  files_touched:             number;
  repos_touched:             number;
  projects_touched:          number;
  first_commit_at:           Date | null;
  last_commit_at:            Date | null;
  prs_opened:                number;
  prs_merged:                number;
  reviews_submitted:         number;
  comments_made:             number;
  avg_commit_message_length: number | null;
  intent_distribution:       Record<string, number>;
  computed_at:               Date;
  created_at:                Date;
  updated_at:                Date;
}

export interface RecomputeDailyAggregateInput {
  workspaceId:  WorkspaceId;
  membershipId: MembershipId;
  /** Workspace-local calendar date, 'YYYY-MM-DD'. */
  date:         string;
  /**
   * IANA timezone of the workspace (e.g. 'America/New_York'). Required to
   * bucket PR/review/comment timestamps onto the same local-date grid as
   * `normalized_events.occurred_local_date` (which is precomputed at the
   * application layer using this same timezone — Rules §3.4 single source
   * of truth for "local day" boundaries).
   */
  timezone:     string;
}

export class DevDailyAggregatesRepository {
  constructor(private readonly db: DatabaseClient) {}

  /**
   * Recomputes the full daily aggregate for one (membership, date) from
   * source tables and UPSERTs the result. Returns the persisted row.
   *
   * Commits are bucketed via the precomputed `normalized_events
   * .occurred_local_date` (joined through `commits.normalized_event_id`,
   * which is NOT NULL). PRs/reviews/comments link to `normalized_events`
   * via a *nullable* FK, so — to avoid silently dropping rows whose link
   * is NULL — those are bucketed by converting their own platform
   * timestamps (`opened_at`/`merged_at`/`submitted_at`/`commented_at`)
   * through the workspace's IANA timezone with `AT TIME ZONE`, which is
   * the same conversion the application layer used to precompute
   * `occurred_local_date` — keeping both bucketings aligned at day edges.
   *
   * @example
   * const row = await repo.recompute({
   *   workspaceId: wsId, membershipId: memId, date: '2026-06-03',
   *   timezone: 'America/New_York',
   * }, tx);
   */
  async recompute(
    input:  RecomputeDailyAggregateInput,
    client: DatabaseClient = this.db,
  ): Promise<DevDailyAggregateRow> {
    const { rows } = await client.query<DevDailyAggregateRow & { intent_distribution: unknown }>(
      `WITH
       -- Commits authored by this membership on this local date.
       day_commits AS (
         SELECT c.*
         FROM commits c
         JOIN normalized_events ne ON ne.id = c.normalized_event_id
         WHERE c.workspace_id          = $1::uuid
           AND c.author_membership_id  = $2::uuid
           AND ne.occurred_local_date  = $3::date
       ),
       commit_stats AS (
         SELECT
           COUNT(*)::int                                   AS total_commits,
           COALESCE(SUM(lines_added), 0)::int              AS lines_added,
           COALESCE(SUM(lines_removed), 0)::int            AS lines_removed,
           COALESCE(SUM(files_added + files_modified
                        + files_deleted + files_renamed), 0)::int AS files_touched,
           COUNT(DISTINCT repository_id)::int              AS repos_touched,
           MIN(committed_at)                               AS first_commit_at,
           MAX(committed_at)                               AS last_commit_at,
           AVG(message_length)::real                       AS avg_commit_message_length
         FROM day_commits
       ),
       -- Distinct projects reached transitively via repos touched today.
       project_stats AS (
         SELECT COUNT(DISTINCT pr.project_id)::int AS projects_touched
         FROM day_commits dc
         JOIN project_repos pr ON pr.repository_id = dc.repository_id
       ),
       -- Intent distribution — counts per category; unclassified commits
       -- (NULL intent_tag — not yet processed by ingestion.classify) are
       -- bucketed under 'unclassified' so the day's commit count always
       -- reconciles against the sum of distribution values.
       intent_counts AS (
         SELECT COALESCE(intent_tag, 'unclassified') AS tag, COUNT(*)::int AS n
         FROM day_commits
         GROUP BY COALESCE(intent_tag, 'unclassified')
       ),
       intent_json AS (
         SELECT COALESCE(jsonb_object_agg(tag, n), '{}'::jsonb) AS distribution
         FROM intent_counts
       ),
       -- PRs opened by this membership, bucketed by the workspace-local
       -- calendar date of opened_at (converted with the same IANA
       -- timezone used to precompute normalized_events.occurred_local_date,
       -- so the two bucketings agree at day boundaries).
       pr_opened_stats AS (
         SELECT COUNT(*)::int AS prs_opened
         FROM pull_requests p
         WHERE p.workspace_id          = $1::uuid
           AND p.author_membership_id  = $2::uuid
           AND (p.opened_at AT TIME ZONE $4::text)::date = $3::date
       ),
       -- PRs merged that this membership authored, bucketed by merge date.
       pr_merged_stats AS (
         SELECT COUNT(*)::int AS prs_merged
         FROM pull_requests p
         WHERE p.workspace_id          = $1::uuid
           AND p.author_membership_id  = $2::uuid
           AND p.merged_at IS NOT NULL
           AND (p.merged_at AT TIME ZONE $4::text)::date = $3::date
       ),
       -- Reviews submitted by this membership on this local date.
       review_stats AS (
         SELECT COUNT(*)::int AS reviews_submitted
         FROM pr_reviews rv
         WHERE rv.workspace_id            = $1::uuid
           AND rv.reviewer_membership_id  = $2::uuid
           AND (rv.submitted_at AT TIME ZONE $4::text)::date = $3::date
       ),
       -- Comments made by this membership on this local date.
       comment_stats AS (
         SELECT COUNT(*)::int AS comments_made
         FROM pr_comments cm
         WHERE cm.workspace_id              = $1::uuid
           AND cm.commenter_membership_id   = $2::uuid
           AND (cm.commented_at AT TIME ZONE $4::text)::date = $3::date
       )
       INSERT INTO dev_daily_aggregates (
         membership_id, workspace_id, date,
         total_commits, lines_added, lines_removed, files_touched,
         repos_touched, projects_touched,
         first_commit_at, last_commit_at,
         prs_opened, prs_merged, reviews_submitted, comments_made,
         avg_commit_message_length, intent_distribution,
         computed_at, updated_at
       )
       SELECT
         $2::uuid, $1::uuid, $3::date,
         cs.total_commits, cs.lines_added, cs.lines_removed, cs.files_touched,
         cs.repos_touched, ps.projects_touched,
         cs.first_commit_at, cs.last_commit_at,
         pos.prs_opened, pms.prs_merged, rs.reviews_submitted, cms.comments_made,
         cs.avg_commit_message_length, ij.distribution,
         now(), now()
       FROM commit_stats cs, project_stats ps, pr_opened_stats pos,
            pr_merged_stats pms, review_stats rs, comment_stats cms, intent_json ij
       ON CONFLICT (membership_id, date) DO UPDATE SET
         total_commits             = EXCLUDED.total_commits,
         lines_added               = EXCLUDED.lines_added,
         lines_removed             = EXCLUDED.lines_removed,
         files_touched             = EXCLUDED.files_touched,
         repos_touched             = EXCLUDED.repos_touched,
         projects_touched          = EXCLUDED.projects_touched,
         first_commit_at           = EXCLUDED.first_commit_at,
         last_commit_at            = EXCLUDED.last_commit_at,
         prs_opened                = EXCLUDED.prs_opened,
         prs_merged                = EXCLUDED.prs_merged,
         reviews_submitted         = EXCLUDED.reviews_submitted,
         comments_made             = EXCLUDED.comments_made,
         avg_commit_message_length = EXCLUDED.avg_commit_message_length,
         intent_distribution       = EXCLUDED.intent_distribution,
         computed_at               = now(),
         updated_at                = now()
       RETURNING membership_id, workspace_id, date::text,
                 total_commits, lines_added, lines_removed, files_touched,
                 repos_touched, projects_touched,
                 first_commit_at, last_commit_at,
                 prs_opened, prs_merged, reviews_submitted, comments_made,
                 avg_commit_message_length, intent_distribution,
                 computed_at, created_at, updated_at`,
      [input.workspaceId, input.membershipId, input.date, input.timezone],
    );

    const row = rows[0];
    if (!row) {
      throw new Error('dev_daily_aggregates upsert returned no row — invariant violation');
    }
    return { ...row, intent_distribution: row.intent_distribution as Record<string, number> };
  }

  /**
   * Fetches a single day's aggregate for a membership, or null if not yet computed.
   *
   * @example
   * const row = await repo.findByMembershipAndDate(wsId, memId, '2026-06-03');
   */
  async findByMembershipAndDate(
    workspaceId:  WorkspaceId,
    membershipId: MembershipId,
    date:         string,
    client: DatabaseClient = this.db,
  ): Promise<DevDailyAggregateRow | null> {
    const { rows } = await client.query<DevDailyAggregateRow & { intent_distribution: unknown }>(
      `SELECT membership_id, workspace_id, date::text,
              total_commits, lines_added, lines_removed, files_touched,
              repos_touched, projects_touched,
              first_commit_at, last_commit_at,
              prs_opened, prs_merged, reviews_submitted, comments_made,
              avg_commit_message_length, intent_distribution,
              computed_at, created_at, updated_at
       FROM dev_daily_aggregates
       WHERE workspace_id = $1::uuid AND membership_id = $2::uuid AND date = $3::date`,
      [workspaceId, membershipId, date],
    );
    const row = rows[0];
    if (!row) return null;
    return { ...row, intent_distribution: row.intent_distribution as Record<string, number> };
  }

  /**
   * Lists daily aggregates for one membership over an inclusive date range,
   * newest first, cursor-paginated on `date`.
   *
   * @example
   * const rows = await repo.listForMembership(wsId, memId, {
   *   fromDate: '2026-06-01', toDate: '2026-06-07', cursorDate: undefined, pageSize: 8,
   * });
   */
  async listForMembership(
    workspaceId:  WorkspaceId,
    membershipId: MembershipId,
    filters: {
      fromDate?:    string;
      toDate?:      string;
      cursorDate?:  string;
      pageSize:     number;
    },
    client: DatabaseClient = this.db,
  ): Promise<DevDailyAggregateRow[]> {
    const { rows } = await client.query<DevDailyAggregateRow & { intent_distribution: unknown }>(
      `SELECT membership_id, workspace_id, date::text,
              total_commits, lines_added, lines_removed, files_touched,
              repos_touched, projects_touched,
              first_commit_at, last_commit_at,
              prs_opened, prs_merged, reviews_submitted, comments_made,
              avg_commit_message_length, intent_distribution,
              computed_at, created_at, updated_at
       FROM dev_daily_aggregates
       WHERE workspace_id          = $1::uuid
         AND membership_id         = $2::uuid
         AND ($3::date IS NULL     OR date >= $3::date)
         AND ($4::date IS NULL     OR date <= $4::date)
         AND ($5::date IS NULL     OR date <  $5::date)
       ORDER BY date DESC
       LIMIT LEAST($6::integer, 100)`,
      [
        workspaceId, membershipId,
        filters.fromDate   ?? null,
        filters.toDate     ?? null,
        filters.cursorDate ?? null,
        filters.pageSize,
      ],
    );
    return rows.map(row => ({ ...row, intent_distribution: row.intent_distribution as Record<string, number> }));
  }

  /**
   * Aggregate-only summary for a membership over a date range — used when
   * ConsentGuard returns 'aggregate_only' (Rules §4.3: combined metrics,
   * no name, no per-day breakdown).
   *
   * @example
   * const s = await repo.summarizeForMembership(wsId, memId, { fromDate: '2026-06-01', toDate: '2026-06-07' });
   */
  async summarizeForMembership(
    workspaceId:  WorkspaceId,
    membershipId: MembershipId,
    filters: { fromDate?: string; toDate?: string },
    client: DatabaseClient = this.db,
  ): Promise<{ activeDays: number; totalCommits: number; linesAdded: number; linesRemoved: number }> {
    const { rows } = await client.query<{
      active_days: string; total_commits: string; lines_added: string; lines_removed: string;
    }>(
      `SELECT COUNT(*) FILTER (WHERE total_commits > 0)::text AS active_days,
              COALESCE(SUM(total_commits), 0)::text           AS total_commits,
              COALESCE(SUM(lines_added), 0)::text             AS lines_added,
              COALESCE(SUM(lines_removed), 0)::text           AS lines_removed
       FROM dev_daily_aggregates
       WHERE workspace_id      = $1::uuid
         AND membership_id     = $2::uuid
         AND ($3::date IS NULL OR date >= $3::date)
         AND ($4::date IS NULL OR date <= $4::date)`,
      [workspaceId, membershipId, filters.fromDate ?? null, filters.toDate ?? null],
    );
    const row = rows[0];
    return {
      activeDays:   row ? Number(row.active_days)   : 0,
      totalCommits: row ? Number(row.total_commits) : 0,
      linesAdded:   row ? Number(row.lines_added)   : 0,
      linesRemoved: row ? Number(row.lines_removed) : 0,
    };
  }

  /**
   * Counts late-night (commit_hour < 6 or >= 22) and weekend (commit_dow
   * IN (6,7), ISO Saturday/Sunday) commits over an inclusive date range, for
   * the "pattern" developer insight category (PRD §4.3). `commit_hour` and
   * `commit_dow` on the `commits` table are precomputed in workspace-local
   * time at ingestion (Module 2.2). Bucketed by
   * `normalized_events.occurred_local_date` to stay aligned with the same
   * workspace-local date grid used by `dev_daily_aggregates`.
   *
   * @example
   * const stats = await repo.getLateNightWeekendStats(wsId, memId, '2026-05-30', '2026-06-12');
   */
  async getLateNightWeekendStats(
    workspaceId:  WorkspaceId,
    membershipId: MembershipId,
    fromDate:     string,
    toDate:       string,
    client: DatabaseClient = this.db,
  ): Promise<{ lateNightCommits: number; weekendCommits: number; totalCommits: number }> {
    const { rows } = await client.query<{ late_night: string; weekend: string; total: string }>(
      `SELECT
         COUNT(*) FILTER (WHERE c.commit_hour < 6 OR c.commit_hour >= 22)::text AS late_night,
         COUNT(*) FILTER (WHERE c.commit_dow IN (6, 7))::text                   AS weekend,
         COUNT(*)::text                                                         AS total
       FROM commits c
       JOIN normalized_events ne ON ne.id = c.normalized_event_id
       WHERE c.workspace_id         = $1::uuid
         AND c.author_membership_id = $2::uuid
         AND ne.occurred_local_date BETWEEN $3::date AND $4::date`,
      [workspaceId, membershipId, fromDate, toDate],
    );
    const row = rows[0];
    return {
      lateNightCommits: row ? Number(row.late_night) : 0,
      weekendCommits:   row ? Number(row.weekend)     : 0,
      totalCommits:     row ? Number(row.total)       : 0,
    };
  }
}
