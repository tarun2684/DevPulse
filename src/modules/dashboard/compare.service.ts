/**
 * compare.service.ts
 * PRD §7.5 — Comparative Views: business logic.
 *
 * Three comparison modes:
 *
 *   compareDevelopers() — 2–5 developers, same date range.
 *     CRITICAL consent rule: if ANY developer in the set lacks
 *     individual_consent, the ENTIRE comparison is rejected with
 *     COMPARISON_CONSENT_BLOCKED listing blocked_by IDs.
 *     Never partially fulfil (dropping a developer leaks information
 *     about who consented — Rules §4.2.1, PRD §7.5).
 *
 *   compareProjects() — 2–3 projects, same date range.
 *     No individual consent required (project-level aggregate data).
 *     RBAC (manager+admin) enforced in controller.
 *
 *   comparePeriods() — same subject across two date ranges.
 *     developer subject → assertCanView('metrics') required.
 *     project subject   → no consent gate.
 *
 * All metrics normalised to working days via countWorkingDays() utility.
 * Redis cache: 60 s, keyed with consent fingerprint for developer comparisons.
 */

import type { Redis }         from 'ioredis';
import type { Pool }          from 'pg';
import { AppError }           from '../../shared/errors/codes.js';
import { computeConsentFingerprint } from '../../shared/cache/consent-fingerprint.js';
import { getOrSet }           from '../../shared/cache/dashboard-cache.js';
import {
  countWorkingDays,
  normaliseToWorkingDay,
  consistencyRating,
} from '../../shared/utils/working-days.js';
import type { CompareRepository }  from './compare.repository.js';
import type { WorkspaceId, MembershipId } from '../../shared/types/branded.js';
import type { ConsentGuard, ViewerContext } from '../consent/consent.guard.js';
import type {
  CompareDevelopersResponse,
  CompareProjectsResponse,
  ComparePeriodsResponse,
  DeveloperCompareCard,
  ProjectCompareCard,
  PeriodSnapshot,
  IntentDistribution,
  ScoreTrendPoint,
} from './compare.schemas.js';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const COMPARE_CACHE_TTL_S = 60;

const INTENT_KEYS: ReadonlyArray<keyof IntentDistribution> = [
  'feature', 'bugfix', 'refactor', 'test', 'docs', 'chore', 'unclassified',
];

// ---------------------------------------------------------------------------
// Deps
// ---------------------------------------------------------------------------

export interface CompareServiceDeps {
  repo:         CompareRepository;
  redis:        Redis;
  db:           Pool;
  consentGuard: ConsentGuard;
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export class CompareService {
  private readonly repo:         CompareRepository;
  private readonly redis:        Redis;
  private readonly db:           Pool;
  private readonly consentGuard: ConsentGuard;

  constructor(deps: CompareServiceDeps) {
    this.repo         = deps.repo;
    this.redis        = deps.redis;
    this.db           = deps.db;
    this.consentGuard = deps.consentGuard;
  }

  // ---------------------------------------------------------------------------
  // /compare/developers
  // ---------------------------------------------------------------------------

  /**
   * Compare 2–5 developers side-by-side over the same date range.
   *
   * CRITICAL: if ANY developer lacks individual_consent, the ENTIRE comparison
   * is rejected with COMPARISON_CONSENT_BLOCKED.
   *
   * @example
   * const result = await svc.compareDevelopers(viewer, wsId, ['mid-1','mid-2'], '2026-06-01', '2026-06-18');
   */
  async compareDevelopers(
    viewer:        ViewerContext,
    workspaceId:   WorkspaceId,
    membershipIds: MembershipId[],
    dateFrom:      string,
    dateTo:        string,
  ): Promise<CompareDevelopersResponse> {
    // Step 1: consent gate — ALL or none (never partial)
    await this.#assertAllConsented(viewer, membershipIds);

    // Step 2: cache with consent fingerprint
    const consentFp = await computeConsentFingerprint(workspaceId, this.db, this.redis);
    const key       = `dp:compare_dev:${workspaceId}:${membershipIds.slice().sort().join(',')}:${dateFrom}:${dateTo}:${consentFp}`;

    return getOrSet<CompareDevelopersResponse>(
      this.redis,
      key,
      COMPARE_CACHE_TTL_S,
      () => this.#computeDevelopers(workspaceId, membershipIds, dateFrom, dateTo),
    );
  }

  // ---------------------------------------------------------------------------
  // /compare/projects
  // ---------------------------------------------------------------------------

  /**
   * Compare 2–3 projects side-by-side over the same date range.
   * No individual consent required.
   *
   * @example
   * const result = await svc.compareProjects(wsId, ['proj-1','proj-2'], '2026-06-01', '2026-06-18');
   */
  async compareProjects(
    workspaceId: WorkspaceId,
    projectIds:  string[],
    dateFrom:    string,
    dateTo:      string,
  ): Promise<CompareProjectsResponse> {
    const key = `dp:compare_proj:${workspaceId}:${projectIds.slice().sort().join(',')}:${dateFrom}:${dateTo}`;

    return getOrSet<CompareProjectsResponse>(
      this.redis,
      key,
      COMPARE_CACHE_TTL_S,
      () => this.#computeProjects(workspaceId, projectIds, dateFrom, dateTo),
    );
  }

  // ---------------------------------------------------------------------------
  // /compare/periods
  // ---------------------------------------------------------------------------

  /**
   * Compare the same subject across two date ranges.
   * Developer subject → consent required. Project subject → no consent gate.
   *
   * @example
   * const result = await svc.comparePeriods(viewer, wsId, 'developer', 'mid-1',
   *   { from: '2026-05-01', to: '2026-05-31' }, { from: '2026-06-01', to: '2026-06-18' });
   */
  async comparePeriods(
    viewer:      ViewerContext,
    workspaceId: WorkspaceId,
    subjectType: 'developer' | 'project',
    subjectId:   string,
    rangeA:      { from: string; to: string },
    rangeB:      { from: string; to: string },
  ): Promise<ComparePeriodsResponse> {
    // Consent gate for developer subjects
    if (subjectType === 'developer') {
      await this.#assertAllConsented(viewer, [subjectId as MembershipId]);
    }

    const consentFp = subjectType === 'developer'
      ? await computeConsentFingerprint(workspaceId, this.db, this.redis)
      : 'nofp';
    const key = `dp:compare_periods:${workspaceId}:${subjectType}:${subjectId}:${rangeA.from}:${rangeA.to}:${rangeB.from}:${rangeB.to}:${consentFp}`;

    return getOrSet<ComparePeriodsResponse>(
      this.redis,
      key,
      COMPARE_CACHE_TTL_S,
      () => this.#computePeriods(workspaceId, subjectType, subjectId, rangeA, rangeB),
    );
  }

  // ---------------------------------------------------------------------------
  // Private: consent enforcement
  // ---------------------------------------------------------------------------

  /**
   * Assert that ALL supplied membership IDs have individual_consent.
   * If ANY one fails, throws COMPARISON_CONSENT_BLOCKED with blocked_by listing
   * the failing IDs so the caller can surface them to the client.
   *
   * Never partially fulfils — a partial comparison would leak information
   * about which developers have consented (Rules §4.2.1, PRD §7.5).
   */
  async #assertAllConsented(
    viewer:        ViewerContext,
    membershipIds: MembershipId[],
  ): Promise<void> {
    const blocked: MembershipId[] = [];

    await Promise.all(
      membershipIds.map(async (mid) => {
        try {
          const result = await this.consentGuard.assertCanView(viewer, mid, 'metrics');
          if (result.decision !== 'full') {
            blocked.push(mid);
          }
        } catch {
          blocked.push(mid);
        }
      }),
    );

    if (blocked.length > 0) {
      throw new AppError('COMPARISON_CONSENT_BLOCKED', { blocked_by: blocked });
    }
  }

  // ---------------------------------------------------------------------------
  // Private: compute helpers
  // ---------------------------------------------------------------------------

  async #computeDevelopers(
    workspaceId:   WorkspaceId,
    membershipIds: MembershipId[],
    dateFrom:      string,
    dateTo:        string,
  ): Promise<CompareDevelopersResponse> {
    // Fetch config + data in parallel
    const [wdConfig, holidays, aggRows, trendRows, nameRows] = await Promise.all([
      this.repo.selectWorkingDays(workspaceId),
      this.repo.selectHolidays(workspaceId, dateFrom, dateTo),
      this.repo.selectDevAggregates(workspaceId, membershipIds, dateFrom, dateTo),
      this.repo.selectCcsTrend(workspaceId, membershipIds, dateFrom, dateTo),
      this.repo.selectDeveloperNames(membershipIds),
    ]);

    const holidaySet   = new Set(holidays.map((h) => h.date));
    const workingDays  = countWorkingDays(dateFrom, dateTo, wdConfig.working_days, holidaySet);
    const calDays      = Math.round((new Date(dateTo).getTime() - new Date(dateFrom).getTime()) / 86_400_000) + 1;

    const nameMap  = new Map(nameRows.map((r) => [r.membership_id, r.full_name]));
    const aggMap   = new Map(aggRows.map((r)  => [r.membership_id, r]));
    // Group trend rows by membership_id
    const trendMap = new Map<MembershipId, ScoreTrendPoint[]>();
    for (const row of trendRows) {
      const pts = trendMap.get(row.membership_id) ?? [];
      pts.push({ date: row.date, score: row.score });
      trendMap.set(row.membership_id, pts);
    }

    const developers: DeveloperCompareCard[] = membershipIds.map((mid) => {
      const agg   = aggMap.get(mid);
      const trend = trendMap.get(mid) ?? [];
      const scores = trend.map((t) => t.score).filter((s): s is number => s !== null);
      const ccsAvg = scores.length > 0
        ? Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 100) / 100
        : null;

      const totalCommits      = agg?.total_commits     ?? 0;
      const linesChanged      = (agg?.lines_added ?? 0) + (agg?.lines_removed ?? 0);
      const prsOpened         = agg?.prs_opened        ?? 0;
      const consistencyScore  = agg?.avg_consistency   ?? null;

      return {
        membership_id:           mid,
        developer_name:          nameMap.get(mid) ?? 'Unknown',
        calendar_days:           calDays,
        working_days:            workingDays,
        total_commits:           totalCommits,
        commits_per_working_day: normaliseToWorkingDay(totalCommits, workingDays),
        total_lines_changed:     linesChanged,
        lines_per_working_day:   normaliseToWorkingDay(linesChanged, workingDays),
        prs_opened:              prsOpened,
        prs_merged:              agg?.prs_merged ?? 0,
        prs_per_working_day:     normaliseToWorkingDay(prsOpened, workingDays),
        ccs_trend:               trend,
        ccs_average:             ccsAvg,
        consistency_rating:      consistencyRating(consistencyScore),
        consistency_score:       consistencyScore,
        intent_distribution:     this.#normaliseIntent(agg?.intent_distribution),
      };
    });

    return { workspace_id: workspaceId, from: dateFrom, to: dateTo, working_days: workingDays, developers };
  }

  async #computeProjects(
    workspaceId: WorkspaceId,
    projectIds:  string[],
    dateFrom:    string,
    dateTo:      string,
  ): Promise<CompareProjectsResponse> {
    const [wdConfig, holidays, aggRows, nameRows] = await Promise.all([
      this.repo.selectWorkingDays(workspaceId),
      this.repo.selectHolidays(workspaceId, dateFrom, dateTo),
      this.repo.selectProjectAggregates(workspaceId, projectIds, dateFrom, dateTo),
      this.repo.selectProjectNames(projectIds),
    ]);

    const holidaySet  = new Set(holidays.map((h) => h.date));
    const workingDays = countWorkingDays(dateFrom, dateTo, wdConfig.working_days, holidaySet);
    const calDays     = Math.round((new Date(dateTo).getTime() - new Date(dateFrom).getTime()) / 86_400_000) + 1;

    const nameMap = new Map(nameRows.map((r) => [r.project_id, r.name]));
    const aggMap  = new Map(aggRows.map((r) => [r.project_id, r]));

    const projects: ProjectCompareCard[] = projectIds.map((pid) => {
      const agg       = aggMap.get(pid);
      const prsOpened = agg?.prs_opened ?? 0;
      const prsMerged = agg?.prs_merged ?? 0;

      return {
        project_id:               pid,
        project_name:             nameMap.get(pid) ?? 'Unknown',
        calendar_days:            calDays,
        working_days:             workingDays,
        total_commits:            agg?.total_commits         ?? 0,
        commits_per_working_day:  normaliseToWorkingDay(agg?.total_commits ?? 0, workingDays),
        total_lines_changed:      agg?.total_lines_changed   ?? 0,
        prs_opened:               prsOpened,
        prs_merged:               prsMerged,
        pr_merge_rate:            prsOpened > 0 ? Math.round((prsMerged / prsOpened) * 1000) / 10 : null,
        avg_pr_cycle_time_seconds: agg?.avg_pr_cycle_time_seconds ?? null,
        active_contributors:      agg?.active_contributors   ?? 0,
        intent_distribution:      this.#normaliseIntent(agg?.intent_distribution),
      };
    });

    return { workspace_id: workspaceId, from: dateFrom, to: dateTo, working_days: workingDays, projects };
  }

  async #computePeriods(
    workspaceId: WorkspaceId,
    subjectType: 'developer' | 'project',
    subjectId:   string,
    rangeA:      { from: string; to: string },
    rangeB:      { from: string; to: string },
  ): Promise<ComparePeriodsResponse> {
    // Fetch config + both ranges in parallel
    const minFrom = rangeA.from < rangeB.from ? rangeA.from : rangeB.from;
    const maxTo   = rangeA.to   > rangeB.to   ? rangeA.to   : rangeB.to;

    const [wdConfig, holidaysAll] = await Promise.all([
      this.repo.selectWorkingDays(workspaceId),
      this.repo.selectHolidays(workspaceId, minFrom, maxTo),
    ]);

    const allHolidaySet = new Set(holidaysAll.map((h) => h.date));

    const snapFn = async (range: { from: string; to: string }): Promise<PeriodSnapshot & { subjectName: string }> => {
      const hdaysInRange = new Set(
        [...allHolidaySet].filter((d) => d >= range.from && d <= range.to),
      );
      const workingDays = countWorkingDays(range.from, range.to, wdConfig.working_days, hdaysInRange);
      const calDays     = Math.round((new Date(range.to).getTime() - new Date(range.from).getTime()) / 86_400_000) + 1;

      if (subjectType === 'developer') {
        const mid = subjectId as MembershipId;
        const [aggRows, trendRows, nameRows] = await Promise.all([
          this.repo.selectDevAggregates(workspaceId, [mid], range.from, range.to),
          this.repo.selectCcsTrend(workspaceId, [mid], range.from, range.to),
          this.repo.selectDeveloperNames([mid]),
        ]);

        const agg    = aggRows[0];
        const scores = trendRows.map((r) => r.score).filter((s): s is number => s !== null);
        const ccsAvg = scores.length > 0
          ? Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 100) / 100
          : null;
        const linesChanged = (agg?.lines_added ?? 0) + (agg?.lines_removed ?? 0);
        const prsOpened    = agg?.prs_opened ?? 0;

        return {
          subjectName:             nameRows[0]?.full_name ?? 'Unknown',
          from:                    range.from,
          to:                      range.to,
          calendar_days:           calDays,
          working_days:            workingDays,
          total_commits:           agg?.total_commits ?? 0,
          commits_per_working_day: normaliseToWorkingDay(agg?.total_commits ?? 0, workingDays),
          total_lines_changed:     linesChanged,
          lines_per_working_day:   normaliseToWorkingDay(linesChanged, workingDays),
          prs_opened:              prsOpened,
          prs_merged:              agg?.prs_merged ?? 0,
          prs_per_working_day:     normaliseToWorkingDay(prsOpened, workingDays),
          ccs_average:             ccsAvg,
          consistency_rating:      consistencyRating(agg?.avg_consistency ?? null),
          intent_distribution:     this.#normaliseIntent(agg?.intent_distribution),
        };
      } else {
        const [aggRows, nameRows] = await Promise.all([
          this.repo.selectProjectAggregates(workspaceId, [subjectId], range.from, range.to),
          this.repo.selectProjectNames([subjectId]),
        ]);

        const agg       = aggRows[0];
        const prsOpened = agg?.prs_opened ?? 0;

        return {
          subjectName:             nameRows[0]?.name ?? 'Unknown',
          from:                    range.from,
          to:                      range.to,
          calendar_days:           calDays,
          working_days:            workingDays,
          total_commits:           agg?.total_commits         ?? 0,
          commits_per_working_day: normaliseToWorkingDay(agg?.total_commits ?? 0, workingDays),
          total_lines_changed:     agg?.total_lines_changed   ?? 0,
          lines_per_working_day:   normaliseToWorkingDay(agg?.total_lines_changed ?? 0, workingDays),
          prs_opened:              prsOpened,
          prs_merged:              agg?.prs_merged ?? 0,
          prs_per_working_day:     normaliseToWorkingDay(prsOpened, workingDays),
          ccs_average:             null,
          consistency_rating:      null,
          intent_distribution:     this.#normaliseIntent(agg?.intent_distribution),
        };
      }
    };

    const [snapA, snapB] = await Promise.all([snapFn(rangeA), snapFn(rangeB)]);

    const { subjectName: name, ...periodA } = snapA;
    const { subjectName: _b,   ...periodB } = snapB;

    return {
      workspace_id: workspaceId,
      subject_type: subjectType,
      subject_id:   subjectId,
      subject_name: name,
      period_a:     periodA,
      period_b:     periodB,
    };
  }

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  #normaliseIntent(raw: Record<string, string> | null | undefined): IntentDistribution {
    const s = raw ?? {};
    const result = {} as IntentDistribution;
    for (const k of INTENT_KEYS) {
      result[k] = Number(s[k] ?? 0);
    }
    return result;
  }
}
