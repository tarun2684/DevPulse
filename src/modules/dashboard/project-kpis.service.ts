/**
 * project-kpis.service.ts
 * PRD §7.4 — Project KPI Dashboard: business logic + consent projection.
 *
 * Key design decisions:
 *   1. Consent projection: calls ConsentGuard.buildDecisionMap() once per
 *      request for all project contributors, then applies the map uniformly
 *      to contributor_activity_chart, lines_changed_by_contributor, and
 *      open_pr_aging_list.  Non-consented contributors are rolled into
 *      "Other contributors" (no name exposed) — Rules §4.3.
 *
 *   2. All DB reads are parallelised via Promise.all — 9 queries run
 *      concurrently.  Consent map is fetched first (depends on members list),
 *      then data queries run in parallel.
 *
 *   3. Redis cache: 60 s, keyed by
 *      dp:project_kpi:{workspaceId}:{projectId}:{from}:{to}:{consentFP}
 *      The consent fingerprint rotates the key whenever any contributor's
 *      consent changes (Rules §4.6.1–4.6.2).
 *
 *   4. 'other_lines_changed' and 'other_count' in the activity chart are
 *      always present (possibly 0), so the frontend can render the "Other
 *      contributors" legend band unconditionally and hide it when count=0.
 */

import type { Redis }          from 'ioredis';
import type { Pool }           from 'pg';
import type { WorkspaceId, MembershipId, ConsentDecision } from '../../shared/types/branded.js';
import type { ConsentGuard, ViewerContext } from '../consent/consent.guard.js';
import { computeConsentFingerprint }        from '../../shared/cache/consent-fingerprint.js';
import { getOrSet }                         from '../../shared/cache/dashboard-cache.js';
import type { ProjectKpisRepository }       from './project-kpis.repository.js';
import type {
  ProjectKpiResponse,
  ContributorActivityDay,
  LinesChangedByContributor,
  OpenPrAgingEntry,
  ProjectCommitIntentDistribution,
  FileChangeHeatmap,
} from './project-kpis.schemas.js';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const PROJECT_KPI_CACHE_TTL_S = 60;

// ---------------------------------------------------------------------------
// Deps interface
// ---------------------------------------------------------------------------

export interface ProjectKpisServiceDeps {
  repo:         ProjectKpisRepository;
  redis:        Redis;
  db:           Pool;
  consentGuard: ConsentGuard;
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export class ProjectKpisService {
  private readonly repo:         ProjectKpisRepository;
  private readonly redis:        Redis;
  private readonly db:           Pool;
  private readonly consentGuard: ConsentGuard;

  constructor(deps: ProjectKpisServiceDeps) {
    this.repo         = deps.repo;
    this.redis        = deps.redis;
    this.db           = deps.db;
    this.consentGuard = deps.consentGuard;
  }

  /**
   * Returns the full Project KPI payload for the given project + date range.
   * Cache key includes consent fingerprint so any consent change auto-invalidates.
   *
   * @example
   * const kpis = await svc.getProjectKpis(viewer, wsId, projId, '2026-06-01', '2026-06-18');
   */
  async getProjectKpis(
    viewer:      ViewerContext,
    workspaceId: WorkspaceId,
    projectId:   string,
    dateFrom:    string,
    dateTo:      string,
  ): Promise<ProjectKpiResponse> {
    const consentFp  = await computeConsentFingerprint(workspaceId, this.db, this.redis);
    const cacheKey   = `dp:project_kpi:${workspaceId}:${projectId}:${dateFrom}:${dateTo}:${consentFp}`;

    return getOrSet<ProjectKpiResponse>(
      this.redis,
      cacheKey,
      PROJECT_KPI_CACHE_TTL_S,
      () => this._compute(viewer, workspaceId, projectId, dateFrom, dateTo),
    );
  }

  // ---------------------------------------------------------------------------
  // Private
  // ---------------------------------------------------------------------------

  async _compute(
    viewer:      ViewerContext,
    workspaceId: WorkspaceId,
    projectId:   string,
    dateFrom:    string,
    dateTo:      string,
  ): Promise<ProjectKpiResponse> {
    // Step 1: get contributor set for this project in range — needed for
    //         consent batch check.  This one query must complete first.
    const memberRows = await this.repo.selectProjectMembers(
      workspaceId, projectId, dateFrom, dateTo,
    );
    const memberIds  = memberRows.map((r) => r.membership_id);

    // Step 2: batch consent check — one DB round-trip for all contributors
    const decisionMap = await this.consentGuard.buildDecisionMap(
      viewer, memberIds, 'metrics',
    );

    // Step 3: fetch all data in parallel
    const [
      velocityRows,
      activityRows,
      cycleRows,
      openPrRows,
      linesRows,
      ccsRow,
      inactiveDaysRow,
      heatmapRow,
      intentRow,
    ] = await Promise.all([
      this.repo.selectCommitVelocity(projectId, dateFrom, dateTo),
      this.repo.selectContributorActivity(workspaceId, projectId, dateFrom, dateTo),
      this.repo.selectPrCycleTimeTrend(projectId, dateFrom, dateTo),
      this.repo.selectOpenPrs(workspaceId, projectId),
      this.repo.selectLinesByContributor(workspaceId, projectId, dateFrom, dateTo),
      this.repo.selectCcsAggregate(workspaceId, projectId, dateFrom, dateTo),
      this.repo.selectInactiveDays(projectId, dateFrom, dateTo),
      this.repo.selectFileHeatmap(projectId, dateFrom, dateTo),
      this.repo.selectIntentRollup(projectId, dateFrom, dateTo),
    ]);

    // Step 4: fetch names only for consented contributors (full decision)
    const consentedIds = memberIds.filter(
      (mid) => decisionMap.get(mid) === 'full',
    );
    const nameRows = await this.repo.selectMemberNames(consentedIds);
    const nameMap  = new Map(nameRows.map((r) => [r.membership_id, r.full_name]));

    // non-consented count (aggregate_only + blocked)
    const nonConsentedCount = memberIds.filter(
      (mid) => decisionMap.get(mid) !== 'full',
    ).length;

    // Step 5: project contributor_activity_chart
    const activityChart = this.#buildActivityChart(
      activityRows, decisionMap, nameMap, dateFrom, dateTo,
    );

    // Step 6: project lines_changed_by_contributor
    const linesByContributor = this.#buildLinesBreakdown(
      linesRows, decisionMap, nameMap,
    );

    // Step 7: project open_pr_aging_list
    const openPrList = this.#buildOpenPrList(openPrRows, decisionMap, nameMap);

    // Step 8: normalise intent distribution
    const intentDist = this.#normaliseIntent(intentRow.intent_distribution);

    return {
      project_id:  projectId,
      from:        dateFrom,
      to:          dateTo,

      commit_velocity_chart:    velocityRows,
      inactive_days_count:      inactiveDaysRow.inactive_days_count,

      contributor_activity_chart:   activityChart,
      lines_changed_by_contributor: linesByContributor,
      non_consented_contributor_count: nonConsentedCount,

      pr_cycle_time_trend: cycleRows,
      open_pr_aging_list:  openPrList,

      project_commit_context_score_aggregate: ccsRow.project_ccs_average ?? null,
      eligible_ccs_developer_count:           ccsRow.eligible_developer_count,

      commit_intent_distribution: intentDist,
      file_change_heatmap:        heatmapRow.file_heatmap as FileChangeHeatmap,
    };
  }

  // ---------------------------------------------------------------------------
  // Projection helpers
  // ---------------------------------------------------------------------------

  /** Build the stacked-bar activity chart, rolling non-consented into 'other'. */
  #buildActivityChart(
    rows:        import('./project-kpis.repository.js').ContributorActivityRow[],
    decisionMap: Map<MembershipId, ConsentDecision | 'blocked'>,
    nameMap:     Map<MembershipId, string>,
    dateFrom:    string,
    dateTo:      string,
  ): ContributorActivityDay[] {
    // Group by date
    const byDate = new Map<string, { named: Map<string, number>; other: number }>();

    for (const row of rows) {
      if (!byDate.has(row.date)) {
        byDate.set(row.date, { named: new Map(), other: 0 });
      }
      const slot       = byDate.get(row.date)!;
      const decision   = decisionMap.get(row.membership_id) ?? 'blocked';

      if (decision === 'full') {
        const name = nameMap.get(row.membership_id) ?? 'Unknown';
        slot.named.set(name, (slot.named.get(name) ?? 0) + row.commit_count);
      } else {
        slot.other += row.commit_count;
      }
    }

    // Build the full date series (gap-fill with empty entries)
    const result: ContributorActivityDay[] = [];
    let current = new Date(dateFrom + 'T00:00:00Z');
    const end   = new Date(dateTo   + 'T00:00:00Z');

    while (current <= end) {
      const dateStr = current.toISOString().slice(0, 10);
      const slot    = byDate.get(dateStr);
      result.push({
        date: dateStr,
        named_stacks: slot
          ? Array.from(slot.named.entries()).map(([developer_name, commit_count]) => ({
              developer_name,
              commit_count,
            }))
          : [],
        other_count: slot?.other ?? 0,
      });
      current.setUTCDate(current.getUTCDate() + 1);
    }

    return result;
  }

  /** Partition lines-changed rows into named + other aggregate. */
  #buildLinesBreakdown(
    rows:        import('./project-kpis.repository.js').LinesByContributorRow[],
    decisionMap: Map<MembershipId, ConsentDecision | 'blocked'>,
    nameMap:     Map<MembershipId, string>,
  ): LinesChangedByContributor {
    const named: Array<{ developer_name: string; total_lines_changed: number }> = [];
    let otherLines = 0;
    let otherCount = 0;

    for (const row of rows) {
      const decision = decisionMap.get(row.membership_id) ?? 'blocked';
      if (decision === 'full') {
        named.push({
          developer_name:      nameMap.get(row.membership_id) ?? 'Unknown',
          total_lines_changed: Number(row.total_lines_changed),
        });
      } else {
        otherLines += Number(row.total_lines_changed);
        otherCount += 1;
      }
    }

    return {
      named:               named.sort((a, b) => b.total_lines_changed - a.total_lines_changed),
      other_lines_changed: otherLines,
      non_consented_count: otherCount,
    };
  }

  /** Redact PR author names based on consent. */
  #buildOpenPrList(
    rows:        import('./project-kpis.repository.js').OpenPrRow[],
    decisionMap: Map<MembershipId, ConsentDecision | 'blocked'>,
    nameMap:     Map<MembershipId, string>,
  ): OpenPrAgingEntry[] {
    return rows.map((pr) => {
      const mid      = pr.author_membership_id;
      const decision = mid ? (decisionMap.get(mid) ?? 'blocked') : 'blocked';
      const authorName = (decision === 'full' && mid)
        ? (nameMap.get(mid) ?? null)
        : null;

      return {
        id:          pr.id,
        title:       pr.title,
        author_name: authorName,
        opened_at:   pr.opened_at.toISOString(),
        age_days:    Math.round(pr.age_days * 10) / 10,
      };
    });
  }

  /** Normalise raw JSONB to the closed INTENT_KEYS set (same as team-kpis). */
  #normaliseIntent(
    raw: Record<string, string> | null | undefined,
  ): ProjectCommitIntentDistribution {
    const s = raw ?? {};
    return {
      feature:      Number(s['feature']      ?? 0),
      bugfix:       Number(s['bugfix']        ?? 0),
      refactor:     Number(s['refactor']      ?? 0),
      test:         Number(s['test']          ?? 0),
      docs:         Number(s['docs']          ?? 0),
      chore:        Number(s['chore']         ?? 0),
      unclassified: Number(s['unclassified']  ?? 0),
    };
  }
}
