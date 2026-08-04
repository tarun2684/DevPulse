/**
 * project-anomaly.service.ts — Module 8.4 Project Anomalies.
 *
 * Runs three independent checks per active project, once per workspace per
 * day (anomaly.project_scan BullMQ job):
 *
 *   project_inactivity — zero commits for >= anomaly_rules-equivalent
 *     consecutive WORKING days (PRD §8.4 hardcodes the threshold at 3,
 *     unlike 8.1's configurable inactivity_days — there is no
 *     project-level rule column for this, so 3 is a literal constant per
 *     spec). Suppresses holidays and non-working days exactly like 8.1
 *     (no per-project leave concept — leave is a developer construct).
 *
 *   concentration_risk — trailing 7-day window, only evaluated when the
 *     window has >= 5 total commits; flags when the single top
 *     contributor's share exceeds 80%.
 *
 *   contributor_drop — trailing 7-day window vs. the prior 7-day window;
 *     flags when active_contributors dropped by >= 50%. Skipped when the
 *     prior window had zero contributors (no baseline to drop from) or the
 *     project has not existed long enough to have a full prior window —
 *     callers are responsible for ensuring the project is old enough; this
 *     service does not special-case project age.
 *
 * All three upsert via ProjectAnomalyRepository.upsertAnomaly (DB-level
 * ON CONFLICT dedup, migration 0049) and call AnomalyService's notification
 * routing ONLY on a fresh insert (Rules §5.4.3 — routing is for NEW events,
 * not a refreshed detail on an already-routed ongoing condition).
 *
 * The anomaly row ALWAYS stores the concentrated developer's membership_id
 * in `detail` regardless of consent (Rules §4.10.1 compute/read split) —
 * consent-aware naming is applied entirely downstream, in
 * reports.service.ts (risk_flags body) and anomaly.controller.ts (GET
 * /anomalies projection), never here.
 */

import { DateTime } from 'luxon';
import type { ProjectAnomalyRepository, ActiveProjectRow, ProjectId } from './project-anomaly.repository.js';
import type { HolidayCalendarRepository } from '../report-schedule/holiday-calendar.repository.js';
import type { AnomalyService } from './anomaly.service.js';
import type { AnomalyRepository } from './anomaly.repository.js';
import { isWorkingDay, isHoliday, addDays } from '../../shared/utils/schedule.js';
import type { WorkspaceId } from '../../shared/types/branded.js';

export interface ProjectAnomalyServiceDeps {
  projectAnomalyRepo: ProjectAnomalyRepository;
  holidayRepo:         HolidayCalendarRepository;
  anomalyRepo:          AnomalyRepository;
  anomalyService:       AnomalyService;
  logger: {
    info:  (m: string, ctx?: object) => void;
    error: (m: string, ctx?: object) => void;
  };
}

export interface ProjectScanResult {
  projectId: ProjectId;
  inactivityFlagged:      boolean;
  concentrationFlagged:   boolean;
  contributorDropFlagged: boolean;
}

/** PRD §8.4 — "zero commits for 3+ consecutive working days" (literal constant, no per-workspace override exists for project-level rules). */
const PROJECT_INACTIVITY_THRESHOLD_DAYS = 3;
/** PRD §8.4 — concentration_risk evaluation floor. */
const CONCENTRATION_MIN_WINDOW_COMMITS = 5;
/** PRD §8.4 — concentration_risk percentage threshold. */
const CONCENTRATION_THRESHOLD_PCT = 80;
/** PRD §8.4 — contributor_drop percentage threshold. */
const CONTRIBUTOR_DROP_THRESHOLD_PCT = 50;
/** Bounded walk-back ceiling, mirroring 8.1's MAX_LOOKBACK_DAYS pattern. */
const MAX_LOOKBACK_DAYS = 30;

export class ProjectAnomalyService {
  constructor(private readonly deps: ProjectAnomalyServiceDeps) {}

  /**
   * Runs all three project anomaly checks for every active project in the
   * workspace, for one `checkDate` (workspace-local date, normally
   * "yesterday" relative to the trigger's local fire time).
   *
   * @example
   * const results = await service.runForWorkspace(wsId, '2026-06-19', {
   *   timezone: 'Asia/Calcutta', workingDays: [1,2,3,4,5],
   * });
   */
  async runForWorkspace(
    workspaceId: WorkspaceId,
    checkDate:   string,
    config:      { timezone: string; workingDays: number[] },
  ): Promise<ProjectScanResult[]> {
    const projects     = await this.deps.projectAnomalyRepo.listActiveProjects(workspaceId);
    const holidayDates  = await this.deps.holidayRepo.listDatesForWorkspace(workspaceId);

    const results: ProjectScanResult[] = [];
    for (const project of projects) {
      try {
        const result = await this.#scanOneProject(workspaceId, project, checkDate, config, holidayDates);
        results.push(result);
      } catch (err) {
        // Rules §8.4.6 — never swallow silently; one project's failure
        // must not abort the rest of the workspace's batch.
        this.deps.logger.error('anomaly.project_scan.check_failed', {
          workspaceId,
          projectId: project.project_id,
          checkDate,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return results;
  }

  async #scanOneProject(
    workspaceId: WorkspaceId,
    project:     ActiveProjectRow,
    checkDate:   string,
    config:      { timezone: string; workingDays: number[] },
    holidayDates: string[],
  ): Promise<ProjectScanResult> {
    const inactivityFlagged      = await this.#checkInactivity(workspaceId, project, checkDate, config, holidayDates);
    const concentrationFlagged   = await this.#checkConcentration(workspaceId, project, checkDate);
    const contributorDropFlagged = await this.#checkContributorDrop(workspaceId, project, checkDate);

    return {
      projectId: project.project_id,
      inactivityFlagged,
      concentrationFlagged,
      contributorDropFlagged,
    };
  }

  // ---------------------------------------------------------------------------
  // project_inactivity
  // ---------------------------------------------------------------------------

  async #checkInactivity(
    workspaceId: WorkspaceId,
    project:     ActiveProjectRow,
    checkDate:   string,
    config:      { timezone: string; workingDays: number[] },
    holidayDates: string[],
  ): Promise<boolean> {
    let consecutiveInactiveWorkingDays = 0;
    let date = checkDate;
    let lastActiveDate: string | null = null;

    const stopAt = PROJECT_INACTIVITY_THRESHOLD_DAYS + 5;

    for (let i = 0; i < MAX_LOOKBACK_DAYS && consecutiveInactiveWorkingDays < stopAt; i++) {
      if (!isWorkingDay(date, config.workingDays, config.timezone)) {
        date = addDays(date, -1);
        continue;
      }
      if (isHoliday(date, holidayDates)) {
        date = addDays(date, -1);
        continue;
      }

      const hasActivity = await this.deps.projectAnomalyRepo.hasCommitActivityOnDate(project.project_id, date);
      if (hasActivity) {
        lastActiveDate = date;
        break;
      }

      consecutiveInactiveWorkingDays += 1;
      date = addDays(date, -1);
    }

    if (consecutiveInactiveWorkingDays < PROJECT_INACTIVITY_THRESHOLD_DAYS) {
      return false;
    }

    const { wasInsert } = await this.deps.projectAnomalyRepo.upsertAnomaly({
      workspaceId,
      type:      'project_inactivity',
      severity:  'warning',
      subjectId: project.project_id,
      detail: {
        consecutive_working_days: consecutiveInactiveWorkingDays,
        last_active_date:         lastActiveDate,
      },
      detectedAt: DateTime.fromISO(checkDate, { zone: config.timezone }).endOf('day').toUTC().toJSDate(),
    });

    if (wasInsert) {
      await this.#routeFresh(workspaceId, 'project_inactivity', project.project_id);
    }

    this.deps.logger.info('anomaly.project_scan.inactivity_flagged', {
      workspaceId, projectId: project.project_id, checkDate,
      consecutiveWorkingDays: consecutiveInactiveWorkingDays, wasInsert,
    });

    return true;
  }

  // ---------------------------------------------------------------------------
  // concentration_risk
  // ---------------------------------------------------------------------------

  async #checkConcentration(
    workspaceId: WorkspaceId,
    project:     ActiveProjectRow,
    checkDate:   string,
  ): Promise<boolean> {
    const windowStart = addDays(checkDate, -6); // 7-day inclusive window ending checkDate
    const { rows, totalCommits } = await this.deps.projectAnomalyRepo.findCommitsByDeveloper(
      project.project_id, windowStart, checkDate,
    );

    if (totalCommits < CONCENTRATION_MIN_WINDOW_COMMITS) return false;

    const top = rows[0];
    if (!top) return false;

    const concentrationPct = (top.commit_count / totalCommits) * 100;
    if (concentrationPct <= CONCENTRATION_THRESHOLD_PCT) return false;

    const { wasInsert } = await this.deps.projectAnomalyRepo.upsertAnomaly({
      workspaceId,
      type:      'project_concentration_risk',
      severity:  'warning',
      subjectId: project.project_id,
      detail: {
        membership_id:    top.membership_id,
        concentration_pct: Math.round(concentrationPct * 100) / 100,
        window_start:      windowStart,
        window_end:        checkDate,
        total_commits:     totalCommits,
      },
    });

    if (wasInsert) {
      await this.#routeFresh(workspaceId, 'project_concentration_risk', project.project_id);
    }

    this.deps.logger.info('anomaly.project_scan.concentration_flagged', {
      workspaceId, projectId: project.project_id, checkDate,
      membershipId: top.membership_id, concentrationPct, wasInsert,
    });

    return true;
  }

  // ---------------------------------------------------------------------------
  // contributor_drop
  // ---------------------------------------------------------------------------

  async #checkContributorDrop(
    workspaceId: WorkspaceId,
    project:     ActiveProjectRow,
    checkDate:   string,
  ): Promise<boolean> {
    const currentWindowStart = addDays(checkDate, -6);
    const priorWindowEnd     = addDays(checkDate, -7);
    const priorWindowStart   = addDays(checkDate, -13);

    const currentCount = await this.deps.projectAnomalyRepo.countActiveContributors(
      project.project_id, currentWindowStart, checkDate,
    );
    const priorCount = await this.deps.projectAnomalyRepo.countActiveContributors(
      project.project_id, priorWindowStart, priorWindowEnd,
    );

    if (priorCount === 0) return false; // no baseline to drop from

    const dropPct = ((priorCount - currentCount) / priorCount) * 100;
    if (dropPct < CONTRIBUTOR_DROP_THRESHOLD_PCT) return false;

    const { wasInsert } = await this.deps.projectAnomalyRepo.upsertAnomaly({
      workspaceId,
      type:      'project_contributor_drop',
      severity:  'warning',
      subjectId: project.project_id,
      detail: {
        current_active_contributors: currentCount,
        prior_active_contributors:   priorCount,
        drop_pct:                    Math.round(dropPct * 100) / 100,
        current_window_start:        currentWindowStart,
        current_window_end:          checkDate,
        prior_window_start:          priorWindowStart,
        prior_window_end:            priorWindowEnd,
      },
    });

    if (wasInsert) {
      await this.#routeFresh(workspaceId, 'project_contributor_drop', project.project_id);
    }

    this.deps.logger.info('anomaly.project_scan.contributor_drop_flagged', {
      workspaceId, projectId: project.project_id, checkDate,
      currentCount, priorCount, dropPct, wasInsert,
    });

    return true;
  }

  /**
   * Re-fetches the just-upserted anomaly and routes it through §8.5 — only
   * called when upsertAnomaly() reports a fresh INSERT, never on a refresh
   * of an already-routed open anomaly (Rules §5.4.3-adjacent: routing is
   * for new events).
   */
  async #routeFresh(workspaceId: WorkspaceId, type: 'project_inactivity' | 'project_concentration_risk' | 'project_contributor_drop', projectId: ProjectId): Promise<void> {
    const anomaly = await this.deps.anomalyRepo.findOpenAnomaly(workspaceId, type, 'project', projectId);
    if (!anomaly) return; // defensive — should always exist immediately after upsert
    try {
      await this.deps.anomalyService.routeExisting(anomaly);
    } catch (err) {
      this.deps.logger.error('anomaly.project_scan.routing_failed', {
        anomalyId: anomaly.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}
