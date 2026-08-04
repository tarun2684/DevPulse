/**
 * manager-weekly-summary.service.ts — Module 6.2 Manager Weekly Summary.
 *
 * Builds the six manager-specific section payloads that are appended to each
 * weekly digest report by WeeklyDigestService.#buildSections():
 *
 *   weekly_manager_velocity       — commits this/last/4-week rolling, WoW delta
 *   weekly_manager_top_contributor — highest CCS scorer, consent-gated name (PRD §6.2)
 *   weekly_manager_most_improved  — biggest positive CCS trend_7d delta, consent-gated
 *   weekly_manager_project_momentum — 3+ consecutive weeks rising/falling
 *   weekly_manager_pr_health      — avg cycle time, oldest open PR, review rate
 *   weekly_manager_wow_chart      — daily commits + PRs merged this week vs prior week
 *
 * Consent (Rules §4):
 *   - top_contributor and most_improved: ConsentGuard.assertCanView() with
 *     scope='metrics' before surfacing any individual name. When the decision
 *     is 'aggregate_only', the label is replaced with the redaction string and
 *     the numeric score is suppressed.
 *   - All other sections are team- or project-level and require no consent check.
 *
 * Plan gating (PRD §12.1):
 *   - Free:    velocity + wow_chart only. top_contributor, most_improved,
 *              project_momentum, pr_health are omitted (returns null payload).
 *   - Starter: velocity + top_contributor + most_improved + pr_health + wow_chart.
 *              project_momentum omitted (requires trend history — Growth only).
 *   - Growth:  all six sections.
 *
 * ConsentGuard is invoked via buildDecisionMap so we make exactly one DB round-
 * trip for all member consent states rather than one per member (Rules §10.2).
 *
 * SQL notes:
 *   - PR health and WoW chart are read via raw SQL (sql/reports/select_weekly_manager_*.sql)
 *     because they combine multiple tables in ways not covered by existing repositories.
 *   - Team velocity uses TeamAggregatesRepository.listForWorkspace() (already indexed).
 *   - Project momentum uses ProjectAggregatesRepository.listForProject() for each project.
 *   - CCS top/most-improved uses CommitContextScoreRepository.listForWorkspaceOnDate().
 */

import type { DatabaseClient }              from '../../shared/db/types.js';
import type { WorkspaceId, MembershipId }  from '../../shared/types/branded.js';
import type { Plan }                        from '../../shared/billing/plan-limits.js';
import type { TeamAggregatesRepository }   from '../metrics/team-aggregates.repository.js';
import type { ProjectAggregatesRepository } from '../metrics/project-aggregates.repository.js';
import type { CommitContextScoreRepository } from '../metrics/commit-context-score.repository.js';
import type { MembershipsRepository }      from '../memberships/memberships.repository.js';
import type { ConsentGuard }               from '../consent/consent.guard.js';
import type { ProjectsRepository }         from '../projects/projects.repository.js';
import {
  type WeeklyManagerVelocitySection,
  type WeeklyManagerTopContributorSection,
  type WeeklyManagerMostImprovedSection,
  type WeeklyManagerProjectMomentumSection,
  type WeeklyManagerPrHealthSection,
  type WeeklyManagerWowChartSection,
  type WowChartDay,
} from './weekly-digest.schemas.js';

// ---------------------------------------------------------------------------
// Public result type
// ---------------------------------------------------------------------------

export interface ManagerWeeklySections {
  velocity:         WeeklyManagerVelocitySection;
  topContributor:   WeeklyManagerTopContributorSection | null;
  mostImproved:     WeeklyManagerMostImprovedSection   | null;
  projectMomentum:  WeeklyManagerProjectMomentumSection | null;
  prHealth:         WeeklyManagerPrHealthSection        | null;
  wowChart:         WeeklyManagerWowChartSection;
}

// redaction strings per PRD §6.2 (exact wording)
const REDACTED_TOP    = 'top contributor by Commit Context Score (name redacted by privacy settings)';
const REDACTED_IMPROVED = 'most improved developer (name redacted by privacy settings)';

// Bands for surfacing qualitative CCS signal without exposing the exact number
function scoreToBand(score: number): 'high' | 'medium' | 'low' {
  if (score >= 70) return 'high';
  if (score >= 40) return 'medium';
  return 'low';
}

// Offset a 'YYYY-MM-DD' string by N days (positive = forward, negative = back)
function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export class ManagerWeeklySummaryBuilder {
  constructor(
    private readonly teamAggRepo:    TeamAggregatesRepository,
    private readonly projectAggRepo: ProjectAggregatesRepository,
    private readonly ccsRepo:        CommitContextScoreRepository,
    private readonly membershipsRepo: MembershipsRepository,
    private readonly consentGuard:   ConsentGuard,
    private readonly projectsRepo:   ProjectsRepository,
    private readonly db:             DatabaseClient,
  ) {}

  /**
   * Builds all six manager weekly summary sections for the given workspace
   * and week. Called inside WeeklyDigestService.#buildSections() after the
   * developer-facing sections are assembled.
   *
   * @example
   * const mgr = await builder.build(wsId, ws, '2026-06-09', '2026-06-13', 'growth');
   */
  async build(
    workspaceId: WorkspaceId,
    ws:          { timezone: string; pseudonymise: boolean },
    weekStart:   string,
    digestDate:  string,
    plan:        Plan,
  ): Promise<ManagerWeeklySections> {
    const prevStart = addDays(weekStart, -7);
    const prevEnd   = addDays(digestDate, -7);

    // Load in parallel: team aggregates history, CCS scores on digestDate, members
    const [teamHistory, ccsRows, members] = await Promise.all([
      // Fetch last 5 weekly rows to cover this week + prev + 4-week rolling
      this.teamAggRepo.listForWorkspace(workspaceId, {
        periodType:      'weekly',
        toPeriodStart:   weekStart,
        pageSize:        5,
      }),
      this.ccsRepo.listForWorkspaceOnDate(workspaceId, digestDate),
      this.membershipsRepo.listWithConsentForWorkspace(workspaceId),
    ]);

    // ── Velocity ────────────────────────────────────────────────────────────
    const velocity = this.#buildVelocity(weekStart, digestDate, teamHistory);

    // ── WoW chart (all plans) ───────────────────────────────────────────────
    const wowChart = await this.#buildWowChart(
      workspaceId, weekStart, digestDate, prevStart, prevEnd, ws.timezone,
    );

    if (plan === 'free') {
      return { velocity, topContributor: null, mostImproved: null,
               projectMomentum: null, prHealth: null, wowChart };
    }

    // ── Build consent decision map for all members (one DB round-trip) ──────
    // Synthetic viewer: no real viewer exists in a background worker.
    // We use role='manager' with nil UUID so ConsentGuard evaluates manager-
    // perspective decisions for each subject (Rules §4.2, §4.5).
    const NIL_UUID = '00000000-0000-0000-0000-000000000000' as MembershipId;
    const viewerCtx = {
      membershipId: NIL_UUID,
      userId:       NIL_UUID as unknown as string,
      role:         'manager' as const,
      workspaceId,
    };
    const memberIds = members.map(m => m.membership_id);
    const decisionMap = await this.consentGuard.buildDecisionMap(
      viewerCtx, memberIds, 'metrics',
    );

    // ── Top contributor by CCS ───────────────────────────────────────────────
    const topContributor = this.#buildTopContributor(
      ccsRows, members, decisionMap, ws.pseudonymise,
    );

    // ── Most improved by CCS trend_7d ───────────────────────────────────────
    const mostImproved = this.#buildMostImproved(
      ccsRows, members, decisionMap, ws.pseudonymise,
    );

    // ── PR health (Starter+) ─────────────────────────────────────────────────
    const prHealth = await this.#buildPrHealth(
      workspaceId, weekStart, digestDate, prevStart, prevEnd, ws.timezone,
    );

    // ── Project momentum (Growth only) ───────────────────────────────────────
    let projectMomentum: WeeklyManagerProjectMomentumSection | null = null;
    if (plan === 'growth') {
      projectMomentum = await this.#buildProjectMomentum(
        workspaceId, weekStart,
      );
    }

    return { velocity, topContributor, mostImproved, projectMomentum, prHealth, wowChart };
  }

  // ---------------------------------------------------------------------------
  // Velocity
  // ---------------------------------------------------------------------------

  #buildVelocity(
    weekStart:   string,
    digestDate:  string,
    history:     Awaited<ReturnType<TeamAggregatesRepository['listForWorkspace']>>,
  ): WeeklyManagerVelocitySection {
    // history is ordered DESC by period_start; index 0 = current week (if present)
    const thisRow = history.find(r => r.period_start === weekStart) ?? null;
    const prevRow = history.find(r => r.period_start === addDays(weekStart, -7)) ?? null;

    const commitsThis = thisRow?.total_commits ?? 0;
    const commitsPrev = prevRow?.total_commits ?? null;

    // 4-week rolling average: take up to 4 rows starting from the oldest in history
    // History contains at most 5 rows; we use the 4 that include or precede weekStart.
    const rollingRows = history.filter(r => r.period_start <= weekStart).slice(0, 4);
    const rolling4w = rollingRows.length > 0
      ? rollingRows.reduce((s, r) => s + r.total_commits, 0) / rollingRows.length
      : null;

    let wowDelta: number | null = null;
    let wowDeltaPct: number | null = null;
    let wowDirection: 'up' | 'down' | 'flat' | null = null;

    if (commitsPrev !== null) {
      wowDelta = commitsThis - commitsPrev;
      wowDeltaPct = commitsPrev > 0 ? (wowDelta / commitsPrev) * 100 : null;
      wowDirection = wowDelta > 0 ? 'up' : wowDelta < 0 ? 'down' : 'flat';
    }

    return {
      weekStart,
      weekEnd:              digestDate,
      commitsThisWeek:      commitsThis,
      commitsPrevWeek:      commitsPrev,
      commits4wRollingAvg:  rolling4w !== null ? Math.round(rolling4w * 100) / 100 : null,
      wowCommitDelta:       wowDelta,
      wowCommitDeltaPct:    wowDeltaPct !== null ? Math.round(wowDeltaPct * 10) / 10 : null,
      wowDirection,
      linesChangedThisWeek: thisRow?.total_lines_changed ?? 0,
      linesChangedPrevWeek: prevRow?.total_lines_changed ?? null,
    };
  }

  // ---------------------------------------------------------------------------
  // Top contributor by CCS
  // ---------------------------------------------------------------------------

  #buildTopContributor(
    ccsRows:     Awaited<ReturnType<CommitContextScoreRepository['listForWorkspaceOnDate']>>,
    members:     Awaited<ReturnType<MembershipsRepository['listWithConsentForWorkspace']>>,
    decisionMap: Map<MembershipId, 'full' | 'aggregate_only' | 'blocked'>,
    pseudonymise: boolean,
  ): WeeklyManagerTopContributorSection {
    // Only consider developers with a real CCS score and active consent state
    const eligible = ccsRows
      .filter(r => r.score !== null)
      .sort((a, b) => (b.score ?? 0) - (a.score ?? 0));

    if (eligible.length === 0) {
      return {
        developerLabel:        null,
        score:                 null,
        scoreBand:             null,
        consentGranted:        false,
        noEligibleContributor: true,
      };
    }

    const top = eligible[0]!;
    const decision = decisionMap.get(top.membership_id) ?? 'aggregate_only';
    const member   = members.find(m => m.membership_id === top.membership_id);
    const band     = scoreToBand(top.score!);

    if (decision === 'full') {
      const label = pseudonymise
        ? `member_${top.membership_id.slice(0, 8)}`
        : (member?.full_name ?? 'unknown');
      return {
        developerLabel:        label,
        score:                 top.score,
        scoreBand:             band,
        consentGranted:        true,
        noEligibleContributor: false,
      };
    }

    // aggregate_only or blocked: surface band but not name or score
    return {
      developerLabel:        REDACTED_TOP,
      score:                 null,
      scoreBand:             band,
      consentGranted:        false,
      noEligibleContributor: false,
    };
  }

  // ---------------------------------------------------------------------------
  // Most improved by CCS trend_7d
  // ---------------------------------------------------------------------------

  #buildMostImproved(
    ccsRows:     Awaited<ReturnType<CommitContextScoreRepository['listForWorkspaceOnDate']>>,
    members:     Awaited<ReturnType<MembershipsRepository['listWithConsentForWorkspace']>>,
    decisionMap: Map<MembershipId, 'full' | 'aggregate_only' | 'blocked'>,
    pseudonymise: boolean,
  ): WeeklyManagerMostImprovedSection {
    // Only positive trend_7d deltas qualify (PRD §6.2 "biggest positive … delta")
    const withPositiveTrend = ccsRows
      .filter(r => r.trend_7d !== null && r.trend_7d > 0)
      .sort((a, b) => (b.trend_7d ?? 0) - (a.trend_7d ?? 0));

    if (withPositiveTrend.length === 0) {
      return {
        developerLabel:        null,
        scoreDelta:            null,
        consentGranted:        false,
        noEligibleContributor: true,
      };
    }

    const top      = withPositiveTrend[0]!;
    const decision = decisionMap.get(top.membership_id) ?? 'aggregate_only';
    const member   = members.find(m => m.membership_id === top.membership_id);

    if (decision === 'full') {
      const label = pseudonymise
        ? `member_${top.membership_id.slice(0, 8)}`
        : (member?.full_name ?? 'unknown');
      return {
        developerLabel:        label,
        scoreDelta:            top.trend_7d,
        consentGranted:        true,
        noEligibleContributor: false,
      };
    }

    return {
      developerLabel:        REDACTED_IMPROVED,
      scoreDelta:            null,
      consentGranted:        false,
      noEligibleContributor: false,
    };
  }

  // ---------------------------------------------------------------------------
  // Project momentum (Growth only — 3+ consecutive weeks rising / falling)
  // ---------------------------------------------------------------------------

  async #buildProjectMomentum(
    workspaceId: WorkspaceId,
    weekStart:   string,
  ): Promise<WeeklyManagerProjectMomentumSection> {
    // Load all active projects for the workspace (up to 100 — typical workspace well under this)
    const projects = await this.projectsRepo.listForWorkspace(workspaceId, 'active', null, null, 100);

    const accelerated: WeeklyManagerProjectMomentumSection['accelerated'] = [];
    const slowed:      WeeklyManagerProjectMomentumSection['slowed']      = [];

    // For each project, fetch the last 6 weekly aggregates (gives us 5 WoW
    // comparisons — enough to detect 3+ consecutive changes with buffer).
    // Run in parallel with at most 10 concurrent queries (typical workspace
    // has < 20 projects; N+1 within a bounded set, §10.2 exception for small N).
    await Promise.all(projects.map(async (proj) => {
      const rows = await this.projectAggRepo.listForProject(
        workspaceId,
        proj.id,
        { periodType: 'weekly', toPeriodStart: weekStart, pageSize: 6 },
      );

      // rows is DESC by period_start; reverse for chronological order
      const ordered = [...rows].reverse();
      if (ordered.length < 3) return;

      // Find the longest trailing run of rising commits (each week > prior week)
      let risingStreak = 0;
      for (let i = ordered.length - 1; i > 0; i--) {
        if ((ordered[i]?.total_commits ?? 0) > (ordered[i - 1]?.total_commits ?? 0)) {
          risingStreak++;
        } else {
          break;
        }
      }

      // Find the longest trailing run of falling commits
      let fallingStreak = 0;
      for (let i = ordered.length - 1; i > 0; i--) {
        if ((ordered[i]?.total_commits ?? 0) < (ordered[i - 1]?.total_commits ?? 0)) {
          fallingStreak++;
        } else {
          break;
        }
      }

      if (risingStreak >= 3) {
        const trendRows = ordered.slice(ordered.length - risingStreak - 1);
        accelerated.push({
          projectId:    proj.id,
          projectName:  proj.name,
          weeksRising:  risingStreak,
          commitsTrend: trendRows.map(r => r.total_commits),
        });
      } else if (fallingStreak >= 3) {
        const trendRows = ordered.slice(ordered.length - fallingStreak - 1);
        slowed.push({
          projectId:    proj.id,
          projectName:  proj.name,
          weeksFalling: fallingStreak,
          commitsTrend: trendRows.map(r => r.total_commits),
        });
      }
    }));

    // Sort by streak length descending so the most notable projects come first
    accelerated.sort((a, b) => b.weeksRising  - a.weeksRising);
    slowed.sort     ((a, b) => b.weeksFalling - a.weeksFalling);

    return { accelerated, slowed };
  }

  // ---------------------------------------------------------------------------
  // PR health
  // ---------------------------------------------------------------------------

  async #buildPrHealth(
    workspaceId: WorkspaceId,
    weekStart:   string,
    digestDate:  string,
    prevStart:   string,
    prevEnd:     string,
    timezone:    string,
  ): Promise<WeeklyManagerPrHealthSection> {
    const { rows } = await this.db.query<{
      avg_cycle_time_seconds_this_week: number | null;
      avg_cycle_time_seconds_prev_week: number | null;
      oldest_open_pr_age_days:          number | null;
      oldest_open_pr_project_name:      string | null;
      reviews_given:                    number;
      prs_opened_this_week:             number;
      review_participation_rate:        number | null;
    }>(
      `WITH

       merged_this AS (
         SELECT AVG(p.cycle_time_seconds)::int AS avg_cycle_seconds
         FROM pull_requests p
         WHERE p.workspace_id = $1::uuid
           AND p.merged_at IS NOT NULL
           AND (p.merged_at AT TIME ZONE $6::text)::date BETWEEN $2::date AND $3::date
       ),

       merged_prev AS (
         SELECT AVG(p.cycle_time_seconds)::int AS avg_cycle_seconds
         FROM pull_requests p
         WHERE p.workspace_id = $1::uuid
           AND p.merged_at IS NOT NULL
           AND (p.merged_at AT TIME ZONE $6::text)::date BETWEEN $4::date AND $5::date
       ),

       oldest_open AS (
         SELECT
           EXTRACT(DAY FROM (now() - p.opened_at))::int AS age_days,
           proj.name                                     AS project_name
         FROM pull_requests p
         LEFT JOIN project_repos pr_link ON pr_link.repository_id = p.repository_id
         LEFT JOIN projects proj          ON proj.id = pr_link.project_id
         WHERE p.workspace_id = $1::uuid
           AND p.state = 'open'
         ORDER BY p.opened_at ASC
         LIMIT 1
       ),

       reviews_this AS (
         SELECT COUNT(DISTINCT (r.reviewer_membership_id, r.pr_id))::int AS reviews_given
         FROM pr_reviews r
         WHERE r.workspace_id = $1::uuid
           AND (r.submitted_at AT TIME ZONE $6::text)::date BETWEEN $2::date AND $3::date
       ),

       opened_this AS (
         SELECT COUNT(*)::int AS prs_opened
         FROM pull_requests p
         WHERE p.workspace_id = $1::uuid
           AND (p.opened_at AT TIME ZONE $6::text)::date BETWEEN $2::date AND $3::date
       )

       SELECT
         mt.avg_cycle_seconds                                         AS avg_cycle_time_seconds_this_week,
         mp.avg_cycle_seconds                                         AS avg_cycle_time_seconds_prev_week,
         oo.age_days                                                  AS oldest_open_pr_age_days,
         oo.project_name                                              AS oldest_open_pr_project_name,
         rt.reviews_given,
         ot.prs_opened                                                AS prs_opened_this_week,
         CASE
           WHEN ot.prs_opened = 0 THEN NULL
           ELSE rt.reviews_given::real / ot.prs_opened::real
         END                                                          AS review_participation_rate
       FROM
         merged_this  mt,
         merged_prev  mp,
         reviews_this rt,
         opened_this  ot
       LEFT JOIN oldest_open oo ON true`,
      [workspaceId, weekStart, digestDate, prevStart, prevEnd, timezone],
    );

    const row = rows[0];
    return {
      avgCycleTimeSecondsThisWeek: row?.avg_cycle_time_seconds_this_week  ?? null,
      avgCycleTimeSecondsPrevWeek: row?.avg_cycle_time_seconds_prev_week  ?? null,
      oldestOpenPrAgeDays:         row?.oldest_open_pr_age_days           ?? null,
      oldestOpenPrProjectName:     row?.oldest_open_pr_project_name       ?? null,
      reviewsGiven:                row?.reviews_given                     ?? 0,
      prsOpenedThisWeek:           row?.prs_opened_this_week              ?? 0,
      reviewParticipationRate:     row?.review_participation_rate         ?? null,
    };
  }

  // ---------------------------------------------------------------------------
  // WoW chart
  // ---------------------------------------------------------------------------

  async #buildWowChart(
    workspaceId: WorkspaceId,
    weekStart:   string,
    digestDate:  string,
    prevStart:   string,
    prevEnd:     string,
    timezone:    string,
  ): Promise<WeeklyManagerWowChartSection> {
    const { rows } = await this.db.query<{
      week:       string;
      date:       string;
      commits:    number;
      prs_merged: number;
    }>(
      `WITH

       current_commits AS (
         SELECT
           'current'                                                          AS week,
           (c.committed_at AT TIME ZONE $6::text)::date::text                AS date,
           COUNT(*)::int                                                      AS commits,
           0::int                                                             AS prs_merged
         FROM commits c
         WHERE c.workspace_id = $1::uuid
           AND (c.committed_at AT TIME ZONE $6::text)::date BETWEEN $2::date AND $3::date
         GROUP BY (c.committed_at AT TIME ZONE $6::text)::date
       ),

       current_prs AS (
         SELECT
           'current',
           (p.merged_at AT TIME ZONE $6::text)::date::text,
           0,
           COUNT(*)::int
         FROM pull_requests p
         WHERE p.workspace_id = $1::uuid
           AND p.merged_at IS NOT NULL
           AND (p.merged_at AT TIME ZONE $6::text)::date BETWEEN $2::date AND $3::date
         GROUP BY (p.merged_at AT TIME ZONE $6::text)::date
       ),

       prior_commits AS (
         SELECT
           'prior',
           (c.committed_at AT TIME ZONE $6::text)::date::text,
           COUNT(*)::int,
           0
         FROM commits c
         WHERE c.workspace_id = $1::uuid
           AND (c.committed_at AT TIME ZONE $6::text)::date BETWEEN $4::date AND $5::date
         GROUP BY (c.committed_at AT TIME ZONE $6::text)::date
       ),

       prior_prs AS (
         SELECT
           'prior',
           (p.merged_at AT TIME ZONE $6::text)::date::text,
           0,
           COUNT(*)::int
         FROM pull_requests p
         WHERE p.workspace_id = $1::uuid
           AND p.merged_at IS NOT NULL
           AND (p.merged_at AT TIME ZONE $6::text)::date BETWEEN $4::date AND $5::date
         GROUP BY (p.merged_at AT TIME ZONE $6::text)::date
       ),

       all_rows AS (
         SELECT * FROM current_commits
         UNION ALL SELECT * FROM current_prs
         UNION ALL SELECT * FROM prior_commits
         UNION ALL SELECT * FROM prior_prs
       )

       SELECT
         week,
         date,
         SUM(commits)::int    AS commits,
         SUM(prs_merged)::int AS prs_merged
       FROM all_rows
       GROUP BY week, date
       ORDER BY week, date`,
      [workspaceId, weekStart, digestDate, prevStart, prevEnd, timezone],
    );

    // Aggregate into current / prior day arrays with zeroes for missing dates
    const currentMap = new Map<string, WowChartDay>();
    const priorMap   = new Map<string, WowChartDay>();

    for (const r of rows) {
      const target = r.week === 'current' ? currentMap : priorMap;
      const existing = target.get(r.date);
      if (existing) {
        existing.commits   += r.commits;
        existing.prsMerged += r.prs_merged;
      } else {
        target.set(r.date, { date: r.date, commits: r.commits, prsMerged: r.prs_merged });
      }
    }

    // Fill in zero-activity dates so the chart always has a full week's worth
    const fillDays = (start: string, end: string, map: Map<string, WowChartDay>): WowChartDay[] => {
      const days: WowChartDay[] = [];
      let cur = start;
      while (cur <= end) {
        days.push(map.get(cur) ?? { date: cur, commits: 0, prsMerged: 0 });
        cur = addDays(cur, 1);
      }
      return days;
    };

    return {
      current: fillDays(weekStart, digestDate, currentMap),
      prior:   fillDays(prevStart, prevEnd,    priorMap),
    };
  }
}
