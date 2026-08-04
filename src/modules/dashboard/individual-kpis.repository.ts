/**
 * individual-kpis.repository.ts
 * PRD §7.3 — Individual KPI dashboard: database read layer.
 *
 * All queries read from pre-computed aggregates (Rules §10.3):
 *   dev_daily_aggregates  — commit frequency, lines changed, intent
 *   dev_weekly_aggregates — consistency_score, streak_count, busiest_project_id
 *   commit_context_scores — score trend + sub-score breakdown
 *   normalized_events     — active-hours heatmap (hour_of_day × day_of_week)
 *   pull_requests         — prs_authored count
 *   pr_reviews            — prs_reviewed count
 *   memberships + users   — developer name
 *
 * CONSENT IS NOT CHECKED HERE.  The service layer holds ConsentGuard and calls
 * assertCanView() before any individual-data query is issued.
 *
 * Repository methods that return named individual data require a `CheckedConsent`
 * parameter at the type level so the compiler refuses calls that skip the guard
 * (Rules §4.2.3).
 */

import type { Pool }          from 'pg';
import type { MembershipId, WorkspaceId, CheckedConsent } from '../../shared/types/branded.js';
import type {
  CcsPoint,
  CcsSubScores,
  CommitFrequencyPoint,
  LinesChangedPoint,
  HeatmapCell,
} from './individual-kpis.schemas.js';

// ---------------------------------------------------------------------------
// Row types (internal — not exported, callers use schema types)
// ---------------------------------------------------------------------------

interface DailyAggRow {
  date:               string;
  commits:            number;
  lines_added:        number;
  lines_removed:      number;
  intent_distribution: Record<string, string>;
}

interface WeeklyAggRow {
  week_start:         string;
  consistency_score:  number | null;
  streak_count:       number;
  busiest_project_id: string | null;
}

interface CcsRow {
  date:                 string;
  score:                number | null;
  consistency:          number | null;
  depth:                number | null;
  message_quality:      number | null;
  review_participation: number | null;
  spread:               number | null;
  trend_7d:             number | null;
  trend_30d:            number | null;
  weights_used:         Record<string, number>;
}

interface HeatmapRow {
  day_of_week:  number;
  hour_of_day:  number;
  commit_count: number;
}

interface PrCountRow {
  prs_authored: number;
  prs_reviewed: number;
}

interface DeveloperNameRow {
  full_name: string;
}

// ---------------------------------------------------------------------------
// Repository
// ---------------------------------------------------------------------------

export class IndividualKpisRepository {
  constructor(private readonly db: Pool) {}

  /**
   * Fetch developer's full name.
   * Requires CheckedConsent — the compiler prevents skipping the guard.
   *
   * @example
   * const name = await repo.selectDeveloperName(membershipId, checked);
   */
  async selectDeveloperName(
    membershipId: MembershipId,
    _checked:     CheckedConsent,
  ): Promise<string> {
    const { rows } = await this.db.query<DeveloperNameRow>(
      `SELECT u.full_name
       FROM memberships m
       JOIN users u ON u.id = m.user_id
       WHERE m.id = $1::uuid`,
      [membershipId],
    );
    return rows[0]?.full_name ?? 'Unknown';
  }

  /**
   * Fetch daily aggregate rows for commit frequency and lines changed charts.
   * Requires CheckedConsent.
   *
   * @example
   * const rows = await repo.selectDailyAggregates(wsId, mid, '2026-06-01', '2026-06-18', checked);
   */
  async selectDailyAggregates(
    workspaceId:  WorkspaceId,
    membershipId: MembershipId,
    dateFrom:     string,
    dateTo:       string,
    _checked:     CheckedConsent,
  ): Promise<{ commitFrequency: CommitFrequencyPoint[]; linesChanged: LinesChangedPoint[]; intentRaw: Record<string, string> }> {
    const { rows } = await this.db.query<DailyAggRow>(
      `SELECT
         date::text                AS date,
         commits,
         lines_added,
         lines_removed,
         COALESCE(intent_distribution, '{}') AS intent_distribution
       FROM dev_daily_aggregates
       WHERE workspace_id  = $1::uuid
         AND membership_id = $2::uuid
         AND date BETWEEN $3::date AND $4::date
       ORDER BY date ASC`,
      [workspaceId, membershipId, dateFrom, dateTo],
    );

    const commitFrequency: CommitFrequencyPoint[] = rows.map((r) => ({
      date:    r.date,
      commits: r.commits,
    }));

    const linesChanged: LinesChangedPoint[] = rows.map((r) => ({
      date:          r.date,
      lines_added:   r.lines_added,
      lines_removed: r.lines_removed,
    }));

    // Roll up intent across all days
    const intentRaw: Record<string, string> = {};
    for (const row of rows) {
      for (const [key, val] of Object.entries(row.intent_distribution)) {
        intentRaw[key] = String((Number(intentRaw[key] ?? 0)) + Number(val));
      }
    }

    return { commitFrequency, linesChanged, intentRaw };
  }

  /**
   * Fetch weekly aggregate rows for consistency score, streak, and busiest project.
   * Requires CheckedConsent.
   *
   * @example
   * const rows = await repo.selectWeeklyAggregates(wsId, mid, '2026-06-01', '2026-06-18', checked);
   */
  async selectWeeklyAggregates(
    workspaceId:  WorkspaceId,
    membershipId: MembershipId,
    dateFrom:     string,
    dateTo:       string,
    _checked:     CheckedConsent,
  ): Promise<WeeklyAggRow[]> {
    const { rows } = await this.db.query<WeeklyAggRow>(
      `SELECT
         week_start::text          AS week_start,
         consistency_score,
         streak_count,
         busiest_project_id::text  AS busiest_project_id
       FROM dev_weekly_aggregates
       WHERE workspace_id  = $1::uuid
         AND membership_id = $2::uuid
         -- week overlaps range: week_start ≤ dateTo AND (week_start + 6) ≥ dateFrom
         AND week_start    <= $4::date
         AND (week_start + 6) >= $3::date
       ORDER BY week_start DESC`,
      [workspaceId, membershipId, dateFrom, dateTo],
    );
    return rows;
  }

  /**
   * Fetch Commit Context Score trend with sub-score breakdown.
   * Requires CheckedConsent.
   *
   * @example
   * const ccs = await repo.selectScoreTrend(wsId, mid, '2026-06-01', '2026-06-18', checked);
   */
  async selectScoreTrend(
    workspaceId:  WorkspaceId,
    membershipId: MembershipId,
    dateFrom:     string,
    dateTo:       string,
    _checked:     CheckedConsent,
  ): Promise<{ trend: CcsPoint[]; latest: CcsRow | null }> {
    const { rows } = await this.db.query<CcsRow>(
      `SELECT
         date::text            AS date,
         score,
         consistency,
         depth,
         message_quality,
         review_participation,
         spread,
         trend_7d,
         trend_30d,
         weights_used
       FROM commit_context_scores
       WHERE workspace_id  = $1::uuid
         AND membership_id = $2::uuid
         AND date BETWEEN $3::date AND $4::date
       ORDER BY date ASC`,
      [workspaceId, membershipId, dateFrom, dateTo],
    );

    const trend: CcsPoint[] = rows.map((r) => ({
      date:  r.date,
      score: r.score,
    }));

    const latest = rows.length > 0 ? rows[rows.length - 1]! : null;
    return { trend, latest };
  }

  /**
   * Score-trend-only query — no sub-score data, safe for accepted_no_consent.
   * Does NOT require CheckedConsent — this is the one path where score trend
   * is returned without full consent (PRD §3.6: score trend always visible to manager).
   * The service layer enforces the consent state check before calling this.
   *
   * @example
   * const trend = await repo.selectScoreTrendOnly(wsId, mid, 30);
   */
  async selectScoreTrendOnly(
    workspaceId:  WorkspaceId,
    membershipId: MembershipId,
    days:         number,
  ): Promise<{ trend: CcsPoint[]; trend_7d: number | null; trend_30d: number | null }> {
    const { rows } = await this.db.query<{ date: string; score: number | null; trend_7d: number | null; trend_30d: number | null }>(
      `SELECT
         date::text AS date,
         score,
         trend_7d,
         trend_30d
       FROM commit_context_scores
       WHERE workspace_id  = $1::uuid
         AND membership_id = $2::uuid
         AND date >= (CURRENT_DATE - ($3::int || ' days')::interval)::date
       ORDER BY date ASC`,
      [workspaceId, membershipId, days],
    );

    const trend: CcsPoint[] = rows.map((r) => ({ date: r.date, score: r.score }));
    const latest = rows.length > 0 ? rows[rows.length - 1]! : null;
    return {
      trend,
      trend_7d:  latest?.trend_7d  ?? null,
      trend_30d: latest?.trend_30d ?? null,
    };
  }

  /**
   * Fetch active-hours heatmap from normalized_events timestamps.
   * Requires CheckedConsent.
   *
   * Groups by (day_of_week, hour_of_day) derived from occurred_at.
   * occurred_at is stored in workspace-local time (normalised at ingestion).
   *
   * @example
   * const cells = await repo.selectActiveHoursHeatmap(wsId, mid, '2026-06-01', '2026-06-18', checked);
   */
  async selectActiveHoursHeatmap(
    workspaceId:  WorkspaceId,
    membershipId: MembershipId,
    dateFrom:     string,
    dateTo:       string,
    _checked:     CheckedConsent,
  ): Promise<HeatmapCell[]> {
    const { rows } = await this.db.query<HeatmapRow>(
      `SELECT
         EXTRACT(DOW  FROM occurred_at)::int AS day_of_week,
         EXTRACT(HOUR FROM occurred_at)::int AS hour_of_day,
         COUNT(*)::int                        AS commit_count
       FROM normalized_events
       WHERE workspace_id          = $1::uuid
         AND author_membership_id  = $2::uuid
         AND event_type            = 'push'
         AND occurred_local_date BETWEEN $3::date AND $4::date
       GROUP BY day_of_week, hour_of_day
       ORDER BY day_of_week, hour_of_day`,
      [workspaceId, membershipId, dateFrom, dateTo],
    );
    return rows;
  }

  /**
   * Fetch PR authored vs reviewed counts in the date range.
   * Requires CheckedConsent.
   *
   * @example
   * const counts = await repo.selectPrCounts(wsId, mid, '2026-06-01', '2026-06-18', checked);
   */
  async selectPrCounts(
    workspaceId:  WorkspaceId,
    membershipId: MembershipId,
    dateFrom:     string,
    dateTo:       string,
    _checked:     CheckedConsent,
  ): Promise<PrCountRow> {
    const { rows } = await this.db.query<PrCountRow>(
      `SELECT
         (SELECT COUNT(*)::int
          FROM pull_requests
          WHERE workspace_id          = $1::uuid
            AND author_membership_id  = $2::uuid
            AND opened_at::date BETWEEN $3::date AND $4::date
         ) AS prs_authored,
         (SELECT COUNT(*)::int
          FROM pr_reviews r
          JOIN pull_requests pr ON pr.id = r.pr_id
          WHERE pr.workspace_id             = $1::uuid
            AND r.reviewer_membership_id    = $2::uuid
            AND r.submitted_at::date BETWEEN $3::date AND $4::date
         ) AS prs_reviewed`,
      [workspaceId, membershipId, dateFrom, dateTo],
    );
    return rows[0] ?? { prs_authored: 0, prs_reviewed: 0 };
  }
}
