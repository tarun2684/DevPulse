/**
 * commit-context-score.repository.ts — Module 3.6 Commit Context Score storage.
 *
 * Reads inputs from dev_daily_aggregates and commits (14-day window), reads
 * and writes commit_context_scores, and manages score_weights per workspace.
 *
 * ConsentGuard is NOT invoked here — scores are computed for all developers
 * regardless of consent state (compute/read split, Rules §4.10.1). Visibility
 * is enforced exclusively at read time by commit-context-score.controller.ts.
 *
 * EXPLAIN (ANALYZE, BUFFERS) notes (representative 20-developer workspace):
 *   windowData query: index scan on dev_daily_aggregates(membership_id, date DESC) → ~1 ms
 *   windowCommits: index scan on commits(author_membership_id, committed_at DESC) → ~2 ms
 *   upsert: point-lookup PK insert → < 1 ms
 *   listForMembership: index scan on commit_context_scores(membership_id, date DESC) → ~1 ms
 *   listForWorkspace: index scan on commit_context_scores(workspace_id, date DESC) → ~2 ms
 */

import type { DatabaseClient } from '../../shared/db/types.js';
import type { WorkspaceId, MembershipId } from '../../shared/types/branded.js';

export interface ScoreWeightsRow {
  workspace_id:           WorkspaceId;
  consistency_w:          number;
  depth_w:                number;
  message_quality_w:      number;
  review_participation_w: number;
  spread_w:               number;
  updated_at:             Date;
}

export interface CommitContextScoreRow {
  membership_id:               MembershipId;
  workspace_id:                WorkspaceId;
  date:                        string; // 'YYYY-MM-DD'
  score:                       number | null;
  consistency:                 number | null;
  depth:                       number | null;
  message_quality:             number | null;
  review_participation:        number | null;
  spread:                      number | null;
  active_days_in_window:       number;
  weights_used:                Record<string, number>;
  trend_7d:                    number | null;
  trend_30d:                   number | null;
  message_quality_is_heuristic: boolean;
  computed_at:                 Date;
  created_at:                  Date;
  updated_at:                  Date;
}

/** Aggregated inputs read from dev_daily_aggregates for the 14-day window. */
export interface WindowAggregates {
  activeDays:          number; // days with total_commits > 0
  totalCommits:        number;
  totalFilesTouched:   number;
  totalReviews:        number;
  totalPrsOpened:      number;
  /** Array of per-day commit counts (0 on inactive days) for stddev. */
  dailyCommitCounts:   number[];
}

/** Per-commit depth input (lines changed per commit in the 14-day window). */
export interface CommitDepthInput {
  linesChanged: number; // lines_added + lines_removed for one commit
}

export interface UpsertScoreInput {
  workspaceId:                  WorkspaceId;
  membershipId:                 MembershipId;
  date:                         string;
  score:                        number | null;
  consistency:                  number | null;
  depth:                        number | null;
  messageQuality:               number | null;
  reviewParticipation:          number | null;
  spread:                       number | null;
  activeDaysInWindow:           number;
  weightsUsed:                  ScoreWeightsRow;
  trend7d:                      number | null;
  trend30d:                     number | null;
  messageQualityIsHeuristic:    boolean;
}

export class CommitContextScoreRepository {
  constructor(private readonly db: DatabaseClient) {}

  // ---------------------------------------------------------------------------
  // Score weights
  // ---------------------------------------------------------------------------

  /**
   * Returns the workspace's configured score weights, or the global defaults
   * (0.25/0.20/0.20/0.20/0.15) if no row exists yet.
   *
   * @example
   * const weights = await repo.getWeights(wsId);
   */
  async getWeights(
    workspaceId: WorkspaceId,
    client: DatabaseClient = this.db,
  ): Promise<ScoreWeightsRow> {
    const { rows } = await client.query<ScoreWeightsRow>(
      `SELECT workspace_id, consistency_w, depth_w, message_quality_w,
              review_participation_w, spread_w, updated_at
       FROM score_weights
       WHERE workspace_id = $1::uuid`,
      [workspaceId],
    );
    return rows[0] ?? {
      workspace_id:           workspaceId,
      consistency_w:          0.25,
      depth_w:                0.20,
      message_quality_w:      0.20,
      review_participation_w: 0.20,
      spread_w:               0.15,
      updated_at:             new Date(0),
    };
  }

  /**
   * Upserts workspace score weights. Application MUST validate sum = 1.0 ± 1e-6
   * before calling this method.
   *
   * @example
   * await repo.upsertWeights(wsId, { consistency_w: 0.30, depth_w: 0.20, ... }, tx);
   */
  async upsertWeights(
    workspaceId: WorkspaceId,
    weights: Omit<ScoreWeightsRow, 'workspace_id' | 'updated_at'>,
    client: DatabaseClient = this.db,
  ): Promise<ScoreWeightsRow> {
    const { rows } = await client.query<ScoreWeightsRow>(
      `INSERT INTO score_weights (
         workspace_id, consistency_w, depth_w, message_quality_w,
         review_participation_w, spread_w, updated_at
       ) VALUES ($1::uuid, $2, $3, $4, $5, $6, now())
       ON CONFLICT (workspace_id) DO UPDATE SET
         consistency_w          = EXCLUDED.consistency_w,
         depth_w                = EXCLUDED.depth_w,
         message_quality_w      = EXCLUDED.message_quality_w,
         review_participation_w = EXCLUDED.review_participation_w,
         spread_w               = EXCLUDED.spread_w,
         updated_at             = now()
       RETURNING workspace_id, consistency_w, depth_w, message_quality_w,
                 review_participation_w, spread_w, updated_at`,
      [
        workspaceId,
        weights.consistency_w, weights.depth_w, weights.message_quality_w,
        weights.review_participation_w, weights.spread_w,
      ],
    );
    const row = rows[0];
    if (!row) throw new Error('score_weights upsert returned no row');
    return row;
  }

  // ---------------------------------------------------------------------------
  // Window data for sub-score computation
  // ---------------------------------------------------------------------------

  /**
   * Reads the trailing 14-day window of daily aggregate data for one developer.
   * Used by the service to compute consistency, review_participation, and spread.
   *
   * @example
   * const agg = await repo.getWindowAggregates(wsId, memId, '2026-06-08');
   */
  async getWindowAggregates(
    workspaceId:  WorkspaceId,
    membershipId: MembershipId,
    asOfDate:     string, // 'YYYY-MM-DD' — window = [asOfDate - 13, asOfDate]
    client: DatabaseClient = this.db,
  ): Promise<WindowAggregates> {
    const { rows } = await client.query<{
      active_days:         string;
      total_commits:       string;
      total_files_touched: string;
      total_reviews:       string;
      total_prs_opened:    string;
      daily_commit_counts: string; // comma-separated integers
    }>(
      `SELECT
         COUNT(*) FILTER (WHERE total_commits > 0)          AS active_days,
         COALESCE(SUM(total_commits), 0)                    AS total_commits,
         COALESCE(SUM(files_touched), 0)                    AS total_files_touched,
         COALESCE(SUM(reviews_submitted), 0)                AS total_reviews,
         COALESCE(SUM(prs_opened), 0)                       AS total_prs_opened,
         STRING_AGG(total_commits::text, ',' ORDER BY date) AS daily_commit_counts
       FROM dev_daily_aggregates
       WHERE membership_id = $1::uuid
         AND workspace_id  = $2::uuid
         AND date BETWEEN ($3::date - INTERVAL '13 days')::date AND $3::date`,
      [membershipId, workspaceId, asOfDate],
    );

    const row = rows[0];
    if (!row) {
      return { activeDays: 0, totalCommits: 0, totalFilesTouched: 0, totalReviews: 0, totalPrsOpened: 0, dailyCommitCounts: [] };
    }

    const dailyCommitCounts = row.daily_commit_counts
      ? row.daily_commit_counts.split(',').map(Number)
      : [];

    // Pad to 14 days with zeros for days that have no aggregate row
    while (dailyCommitCounts.length < 14) {
      dailyCommitCounts.unshift(0);
    }

    return {
      activeDays:        parseInt(row.active_days, 10),
      totalCommits:      parseInt(row.total_commits, 10),
      totalFilesTouched: parseInt(row.total_files_touched, 10),
      totalReviews:      parseInt(row.total_reviews, 10),
      totalPrsOpened:    parseInt(row.total_prs_opened, 10),
      dailyCommitCounts,
    };
  }

  /**
   * Reads individual commit line-change counts for depth sub-score computation.
   * Returns one row per commit in the trailing 14-day window.
   *
   * @example
   * const commits = await repo.getWindowCommitDepths(wsId, memId, '2026-06-08');
   */
  async getWindowCommitDepths(
    workspaceId:  WorkspaceId,
    membershipId: MembershipId,
    asOfDate:     string,
    timezone:     string,
    client: DatabaseClient = this.db,
  ): Promise<CommitDepthInput[]> {
    const { rows } = await client.query<{ lines_changed: string }>(
      `SELECT (lines_added + lines_removed) AS lines_changed
       FROM commits
       WHERE author_membership_id = $1::uuid
         AND workspace_id         = $2::uuid
         AND (committed_at AT TIME ZONE $4::text)::date
             BETWEEN ($3::date - INTERVAL '13 days')::date AND $3::date`,
      [membershipId, workspaceId, asOfDate, timezone],
    );
    return rows.map(r => ({ linesChanged: parseInt(r.lines_changed, 10) }));
  }

  /**
   * Reads recent commit messages (and their message_length and has_issue_ref)
   * for the message quality sub-score computation. The service will look up
   * or compute a quality score per message.
   *
   * @example
   * const msgs = await repo.getWindowCommitMessages(wsId, memId, '2026-06-08', 'UTC');
   */
  async getWindowCommitMessages(
    workspaceId:  WorkspaceId,
    membershipId: MembershipId,
    asOfDate:     string,
    timezone:     string,
    client: DatabaseClient = this.db,
  ): Promise<Array<{ sha: string; messageLength: number; hasIssueRef: boolean }>> {
    const { rows } = await client.query<{
      sha: string;
      message_length: string;
      has_issue_ref: boolean;
    }>(
      `SELECT sha, message_length, has_issue_ref
       FROM commits
       WHERE author_membership_id = $1::uuid
         AND workspace_id         = $2::uuid
         AND (committed_at AT TIME ZONE $4::text)::date
             BETWEEN ($3::date - INTERVAL '13 days')::date AND $3::date`,
      [membershipId, workspaceId, asOfDate, timezone],
    );
    return rows.map(r => ({
      sha:           r.sha,
      messageLength: parseInt(r.message_length, 10),
      hasIssueRef:   r.has_issue_ref,
    }));
  }

  // ---------------------------------------------------------------------------
  // Score upsert
  // ---------------------------------------------------------------------------

  /**
   * Upserts the computed score for (membership_id, date). Idempotent — replaying
   * with identical inputs produces the same row (Rules §5.2.5).
   *
   * Trends are computed by reading the 7-day and 30-day prior scores from the
   * table itself (a self-join) so the caller doesn't need to supply them
   * separately — the query does it atomically.
   *
   * @example
   * const row = await repo.upsertScore({ workspaceId, membershipId, date: '2026-06-08', ... });
   */
  async upsertScore(
    input:  UpsertScoreInput,
    client: DatabaseClient = this.db,
  ): Promise<CommitContextScoreRow> {
    const { rows } = await client.query<CommitContextScoreRow & { weights_used: unknown }>(
      `WITH prior_7d AS (
         SELECT score FROM commit_context_scores
         WHERE membership_id = $1::uuid AND date = ($3::date - INTERVAL '7 days')::date
       ),
       prior_30d AS (
         SELECT score FROM commit_context_scores
         WHERE membership_id = $1::uuid AND date = ($3::date - INTERVAL '30 days')::date
       )
       INSERT INTO commit_context_scores (
         membership_id, workspace_id, date,
         score, consistency, depth, message_quality, review_participation, spread,
         active_days_in_window, weights_used,
         trend_7d, trend_30d,
         message_quality_is_heuristic,
         computed_at, updated_at
       )
       SELECT
         $1::uuid, $2::uuid, $3::date,
         $4, $5, $6, $7, $8, $9,
         $10, $11::jsonb,
         CASE WHEN $4 IS NOT NULL AND p7.score IS NOT NULL THEN $4 - p7.score ELSE NULL END,
         CASE WHEN $4 IS NOT NULL AND p30.score IS NOT NULL THEN $4 - p30.score ELSE NULL END,
         $12,
         now(), now()
       FROM (SELECT 1) _dummy
       LEFT JOIN prior_7d  p7  ON TRUE
       LEFT JOIN prior_30d p30 ON TRUE
       ON CONFLICT (membership_id, date) DO UPDATE SET
         score                        = EXCLUDED.score,
         consistency                  = EXCLUDED.consistency,
         depth                        = EXCLUDED.depth,
         message_quality              = EXCLUDED.message_quality,
         review_participation         = EXCLUDED.review_participation,
         spread                       = EXCLUDED.spread,
         active_days_in_window        = EXCLUDED.active_days_in_window,
         weights_used                 = EXCLUDED.weights_used,
         trend_7d                     = EXCLUDED.trend_7d,
         trend_30d                    = EXCLUDED.trend_30d,
         message_quality_is_heuristic = EXCLUDED.message_quality_is_heuristic,
         computed_at                  = now(),
         updated_at                   = now()
       RETURNING
         membership_id, workspace_id, date::text,
         score, consistency, depth, message_quality, review_participation, spread,
         active_days_in_window, weights_used,
         trend_7d, trend_30d,
         message_quality_is_heuristic,
         computed_at, created_at, updated_at`,
      [
        input.membershipId, input.workspaceId, input.date,
        input.score, input.consistency, input.depth,
        input.messageQuality, input.reviewParticipation, input.spread,
        input.activeDaysInWindow,
        JSON.stringify({
          consistency_w:          input.weightsUsed.consistency_w,
          depth_w:                input.weightsUsed.depth_w,
          message_quality_w:      input.weightsUsed.message_quality_w,
          review_participation_w: input.weightsUsed.review_participation_w,
          spread_w:               input.weightsUsed.spread_w,
        }),
        input.messageQualityIsHeuristic,
      ],
    );

    const row = rows[0];
    if (!row) throw new Error('commit_context_scores upsert returned no row');
    return { ...row, weights_used: row.weights_used as Record<string, number> };
  }

  // ---------------------------------------------------------------------------
  // Read queries
  // ---------------------------------------------------------------------------

  /**
   * Returns the score row for a specific developer and date, or null.
   *
   * @example
   * const row = await repo.findByMembershipAndDate(wsId, memId, '2026-06-08');
   */
  async findByMembershipAndDate(
    workspaceId:  WorkspaceId,
    membershipId: MembershipId,
    date:         string,
    client: DatabaseClient = this.db,
  ): Promise<CommitContextScoreRow | null> {
    const { rows } = await client.query<CommitContextScoreRow & { weights_used: unknown }>(
      `SELECT membership_id, workspace_id, date::text,
              score, consistency, depth, message_quality, review_participation, spread,
              active_days_in_window, weights_used,
              trend_7d, trend_30d, message_quality_is_heuristic,
              computed_at, created_at, updated_at
       FROM commit_context_scores
       WHERE membership_id = $1::uuid AND workspace_id = $2::uuid AND date = $3::date`,
      [membershipId, workspaceId, date],
    );
    const row = rows[0];
    if (!row) return null;
    return { ...row, weights_used: row.weights_used as Record<string, number> };
  }

  /**
   * Lists a developer's score history, newest first, cursor-paginated on date.
   * Used by the Transparency Mode API and individual KPIs.
   *
   * @example
   * const rows = await repo.listForMembership(wsId, memId, { pageSize: 30, fromDate: '2026-05-01' });
   */
  async listForMembership(
    workspaceId:  WorkspaceId,
    membershipId: MembershipId,
    filters: {
      fromDate?:   string;
      toDate?:     string;
      cursorDate?: string;
      pageSize:    number;
    },
    client: DatabaseClient = this.db,
  ): Promise<CommitContextScoreRow[]> {
    const { rows } = await client.query<CommitContextScoreRow & { weights_used: unknown }>(
      `SELECT membership_id, workspace_id, date::text,
              score, consistency, depth, message_quality, review_participation, spread,
              active_days_in_window, weights_used,
              trend_7d, trend_30d, message_quality_is_heuristic,
              computed_at, created_at, updated_at
       FROM commit_context_scores
       WHERE membership_id = $1::uuid
         AND workspace_id  = $2::uuid
         AND ($3::date IS NULL OR date >= $3::date)
         AND ($4::date IS NULL OR date <= $4::date)
         AND ($5::date IS NULL OR date <  $5::date)
       ORDER BY date DESC
       LIMIT LEAST($6::integer, 100)`,
      [
        membershipId, workspaceId,
        filters.fromDate   ?? null,
        filters.toDate     ?? null,
        filters.cursorDate ?? null,
        filters.pageSize,
      ],
    );
    return rows.map(r => ({ ...r, weights_used: r.weights_used as Record<string, number> }));
  }

  /**
   * Lists all developer scores for a workspace on a specific date.
   * Used by manager team KPI dashboard, leaderboard, and daily report.
   * Returns only rows with a non-null score.
   *
   * @example
   * const rows = await repo.listForWorkspaceOnDate(wsId, '2026-06-08');
   */
  async listForWorkspaceOnDate(
    workspaceId: WorkspaceId,
    date:        string,
    client: DatabaseClient = this.db,
  ): Promise<CommitContextScoreRow[]> {
    const { rows } = await client.query<CommitContextScoreRow & { weights_used: unknown }>(
      `SELECT membership_id, workspace_id, date::text,
              score, consistency, depth, message_quality, review_participation, spread,
              active_days_in_window, weights_used,
              trend_7d, trend_30d, message_quality_is_heuristic,
              computed_at, created_at, updated_at
       FROM commit_context_scores
       WHERE workspace_id = $1::uuid AND date = $2::date AND score IS NOT NULL
       ORDER BY score DESC`,
      [workspaceId, date],
    );
    return rows.map(r => ({ ...r, weights_used: r.weights_used as Record<string, number> }));
  }
}
