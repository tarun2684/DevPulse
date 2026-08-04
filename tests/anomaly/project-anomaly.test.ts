/**
 * Module 8.4 — Project Anomalies: unit tests for ProjectAnomalyService.
 *
 * Covers the three independent checks (PRD §8.4):
 *   project_inactivity        — zero commits for 3+ consecutive working days,
 *                                suppressing holidays/non-working days.
 *   concentration_risk        — single developer > 80% of commits in a 7-day
 *                                window with >= 5 total commits.
 *   contributor_drop          — active_contributors dropped 50%+ vs. the
 *                                prior 7-day window.
 *
 * And the upsert-vs-insert routing contract: routeExisting() is invoked
 * ONLY when upsertAnomaly() reports a fresh INSERT, never on a refresh.
 */

import { describe, it, expect, vi } from 'vitest';
import { ProjectAnomalyService } from '../../src/modules/anomaly/project-anomaly.service.js';
import type { ProjectAnomalyRepository, ProjectId } from '../../src/modules/anomaly/project-anomaly.repository.js';
import type { HolidayCalendarRepository } from '../../src/modules/report-schedule/holiday-calendar.repository.js';
import type { AnomalyRepository, AnomalyRow } from '../../src/modules/anomaly/anomaly.repository.js';
import type { AnomalyService } from '../../src/modules/anomaly/anomaly.service.js';

const WS_ID   = '00000000-0000-0000-0000-000000000001' as any;
const PROJ_ID = '20000000-0000-0000-0000-000000000001' as ProjectId;
const MID_1   = '10000000-0000-0000-0000-000000000001' as any;
const TZ      = 'Asia/Calcutta';
const WORKING_DAYS = [1, 2, 3, 4, 5]; // Mon-Fri

function makeAnomalyRow(overrides: Partial<AnomalyRow> = {}): AnomalyRow {
  return {
    id: 'anomaly-1',
    workspace_id: WS_ID,
    type: 'project_inactivity',
    severity: 'warning',
    subject_type: 'project',
    subject_id: PROJ_ID,
    detail: {},
    acknowledged: false,
    acknowledged_by_user_id: null,
    acknowledged_at: null,
    detected_at: new Date(),
    created_at: new Date(),
    ...overrides,
  };
}

interface BuildOptions {
  activeDates?:    Set<string>; // dates with commit activity for inactivity check
  holidayDates?:   string[];
  commitsByDeveloper?: { rows: Array<{ membership_id: string; commit_count: number }>; totalCommits: number };
  currentContributors?: number;
  priorContributors?:    number;
  upsertWasInsert?: boolean;
}

function buildService(opts: BuildOptions = {}) {
  const activeDates = opts.activeDates ?? new Set<string>();

  const projectAnomalyRepo = {
    listActiveProjects: vi.fn().mockResolvedValue([{ project_id: PROJ_ID, name: 'Billing Service' }]),
    hasCommitActivityOnDate: vi.fn(async (_pid: unknown, date: string) => activeDates.has(date)),
    findCommitsByDeveloper: vi.fn().mockResolvedValue(opts.commitsByDeveloper ?? { rows: [], totalCommits: 0 }),
    countActiveContributors: vi.fn()
      .mockResolvedValueOnce(opts.currentContributors ?? 0)
      .mockResolvedValueOnce(opts.priorContributors ?? 0),
    upsertAnomaly: vi.fn().mockImplementation(async (input: any) => ({
      row: makeAnomalyRow({ type: input.type, subject_id: input.subjectId, detail: input.detail }),
      wasInsert: opts.upsertWasInsert ?? true,
    })),
  } as unknown as ProjectAnomalyRepository;

  const holidayRepo = {
    listDatesForWorkspace: vi.fn().mockResolvedValue(opts.holidayDates ?? []),
  } as unknown as HolidayCalendarRepository;

  const anomalyRepo = {
    findOpenAnomaly: vi.fn().mockResolvedValue(makeAnomalyRow()),
  } as unknown as AnomalyRepository;

  const anomalyService = {
    routeExisting: vi.fn().mockResolvedValue(undefined),
  } as unknown as AnomalyService;

  const logger = { info: vi.fn(), error: vi.fn() };

  const service = new ProjectAnomalyService({
    projectAnomalyRepo, holidayRepo, anomalyRepo, anomalyService, logger,
  });

  return { service, projectAnomalyRepo, holidayRepo, anomalyRepo, anomalyService, logger };
}

describe('ProjectAnomalyService — project_inactivity', () => {
  it('zero commits for 3 consecutive working days -> flagged', async () => {
    // checkDate = Wed 2026-06-17. Walk back: Wed, Tue, Mon all inactive -> 3 days, threshold met.
    const { service, projectAnomalyRepo, anomalyService } = buildService({ activeDates: new Set() });

    const results = await service.runForWorkspace(WS_ID, '2026-06-17', { timezone: TZ, workingDays: WORKING_DAYS });

    expect(results[0]!.inactivityFlagged).toBe(true);
    expect(projectAnomalyRepo.upsertAnomaly).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'project_inactivity', severity: 'warning', subjectId: PROJ_ID,
        detail: expect.objectContaining({ consecutive_working_days: 8 }),
      }),
    );
    expect(anomalyService.routeExisting).toHaveBeenCalledTimes(1);
  });

  it('below threshold (active 2 working days back) -> not flagged', async () => {
    // checkDate = Wed 2026-06-17. Active on Mon 2026-06-15 -> streak = Wed, Tue = 2 days, below threshold 3.
    const { service, projectAnomalyRepo } = buildService({ activeDates: new Set(['2026-06-15']) });

    const results = await service.runForWorkspace(WS_ID, '2026-06-17', { timezone: TZ, workingDays: WORKING_DAYS });

    expect(results[0]!.inactivityFlagged).toBe(false);
    expect(projectAnomalyRepo.upsertAnomaly).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'project_inactivity' }),
    );
  });

  it('holidays and weekends are skipped and do not count toward the streak', async () => {
    // checkDate = Mon 2026-06-15. Mon inactive (1), Sun/Sat weekend (skip), Fri inactive (2), Thu inactive (3) -> flagged.
    const { service, projectAnomalyRepo } = buildService({ activeDates: new Set() });

    const results = await service.runForWorkspace(WS_ID, '2026-06-15', { timezone: TZ, workingDays: WORKING_DAYS });

    expect(results[0]!.inactivityFlagged).toBe(true);
    expect(projectAnomalyRepo.upsertAnomaly).toHaveBeenCalledWith(
      expect.objectContaining({ detail: expect.objectContaining({ consecutive_working_days: 8 }) }),
    );
  });

  it('does NOT re-route when upsertAnomaly reports a refresh (not a fresh insert)', async () => {
    const { service, anomalyService } = buildService({ activeDates: new Set(), upsertWasInsert: false });

    await service.runForWorkspace(WS_ID, '2026-06-17', { timezone: TZ, workingDays: WORKING_DAYS });

    expect(anomalyService.routeExisting).not.toHaveBeenCalled();
  });
});

describe('ProjectAnomalyService — concentration_risk', () => {
  it('single developer > 80% of commits with >= 5 total commits -> flagged, names the concentrated developer', async () => {
    const { service, projectAnomalyRepo } = buildService({
      activeDates: new Set(['2026-06-17']), // suppress inactivity flag for this scenario
      commitsByDeveloper: {
        rows: [{ membership_id: MID_1, commit_count: 20 }, { membership_id: 'mid-2', commit_count: 3 }],
        totalCommits: 23,
      },
    });

    const results = await service.runForWorkspace(WS_ID, '2026-06-19', { timezone: TZ, workingDays: WORKING_DAYS });

    expect(results[0]!.concentrationFlagged).toBe(true);
    expect(projectAnomalyRepo.upsertAnomaly).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'project_concentration_risk',
        detail: expect.objectContaining({
          membership_id: MID_1,
          concentration_pct: expect.closeTo(86.96, 1),
          total_commits: 23,
        }),
      }),
    );
  });

  it('below the 5-commit floor -> not flagged even if concentration is 100%', async () => {
    const { service, projectAnomalyRepo } = buildService({
      activeDates: new Set(['2026-06-17']),
      commitsByDeveloper: { rows: [{ membership_id: MID_1, commit_count: 4 }], totalCommits: 4 },
    });

    const results = await service.runForWorkspace(WS_ID, '2026-06-19', { timezone: TZ, workingDays: WORKING_DAYS });

    expect(results[0]!.concentrationFlagged).toBe(false);
    expect(projectAnomalyRepo.upsertAnomaly).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'project_concentration_risk' }),
    );
  });

  it('below 80% concentration -> not flagged', async () => {
    const { service, projectAnomalyRepo } = buildService({
      activeDates: new Set(['2026-06-17']),
      commitsByDeveloper: {
        rows: [{ membership_id: MID_1, commit_count: 6 }, { membership_id: 'mid-2', commit_count: 4 }],
        totalCommits: 10,
      },
    });

    const results = await service.runForWorkspace(WS_ID, '2026-06-19', { timezone: TZ, workingDays: WORKING_DAYS });

    expect(results[0]!.concentrationFlagged).toBe(false);
    expect(projectAnomalyRepo.upsertAnomaly).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'project_concentration_risk' }),
    );
  });

  it('exactly 80% concentration is NOT flagged (threshold is "more than 80%")', async () => {
    const { service, projectAnomalyRepo } = buildService({
      activeDates: new Set(['2026-06-17']),
      commitsByDeveloper: {
        rows: [{ membership_id: MID_1, commit_count: 8 }, { membership_id: 'mid-2', commit_count: 2 }],
        totalCommits: 10,
      },
    });

    const results = await service.runForWorkspace(WS_ID, '2026-06-19', { timezone: TZ, workingDays: WORKING_DAYS });

    expect(results[0]!.concentrationFlagged).toBe(false);
  });
});

describe('ProjectAnomalyService — contributor_drop', () => {
  it('active contributors dropped 75% vs. prior week -> flagged', async () => {
    const { service, projectAnomalyRepo } = buildService({
      activeDates: new Set(['2026-06-17']),
      currentContributors: 1,
      priorContributors: 4,
    });

    const results = await service.runForWorkspace(WS_ID, '2026-06-19', { timezone: TZ, workingDays: WORKING_DAYS });

    expect(results[0]!.contributorDropFlagged).toBe(true);
    expect(projectAnomalyRepo.upsertAnomaly).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'project_contributor_drop',
        detail: expect.objectContaining({
          current_active_contributors: 1,
          prior_active_contributors: 4,
          drop_pct: 75,
        }),
      }),
    );
  });

  it('drop below 50% -> not flagged', async () => {
    const { service, projectAnomalyRepo } = buildService({
      activeDates: new Set(['2026-06-17']),
      currentContributors: 3,
      priorContributors: 4,
    });

    const results = await service.runForWorkspace(WS_ID, '2026-06-19', { timezone: TZ, workingDays: WORKING_DAYS });

    expect(results[0]!.contributorDropFlagged).toBe(false);
  });

  it('prior window had zero contributors -> not flagged (no baseline)', async () => {
    const { service, projectAnomalyRepo } = buildService({
      activeDates: new Set(['2026-06-17']),
      currentContributors: 0,
      priorContributors: 0,
    });

    const results = await service.runForWorkspace(WS_ID, '2026-06-19', { timezone: TZ, workingDays: WORKING_DAYS });

    expect(results[0]!.contributorDropFlagged).toBe(false);
    expect(projectAnomalyRepo.upsertAnomaly).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'project_contributor_drop' }),
    );
  });
});

describe('ProjectAnomalyService — batch resilience', () => {
  it('one project failing does not abort the batch for other projects', async () => {
    const projectAnomalyRepo = {
      listActiveProjects: vi.fn().mockResolvedValue([
        { project_id: PROJ_ID, name: 'Billing Service' },
        { project_id: 'proj-2', name: 'Mobile App' },
      ]),
      hasCommitActivityOnDate: vi.fn()
        .mockRejectedValueOnce(new Error('db blip'))
        .mockResolvedValue(true), // second project: active, no flags
      findCommitsByDeveloper: vi.fn().mockResolvedValue({ rows: [], totalCommits: 0 }),
      countActiveContributors: vi.fn().mockResolvedValue(0),
      upsertAnomaly: vi.fn(),
    } as unknown as ProjectAnomalyRepository;

    const holidayRepo = { listDatesForWorkspace: vi.fn().mockResolvedValue([]) } as unknown as HolidayCalendarRepository;
    const anomalyRepo = { findOpenAnomaly: vi.fn() } as unknown as AnomalyRepository;
    const anomalyService = { routeExisting: vi.fn() } as unknown as AnomalyService;
    const logger = { info: vi.fn(), error: vi.fn() };

    const service = new ProjectAnomalyService({ projectAnomalyRepo, holidayRepo, anomalyRepo, anomalyService, logger });

    const results = await service.runForWorkspace(WS_ID, '2026-06-19', { timezone: TZ, workingDays: WORKING_DAYS });

    expect(logger.error).toHaveBeenCalledWith('anomaly.project_scan.check_failed', expect.objectContaining({ projectId: PROJ_ID }));
    expect(results).toHaveLength(1); // only the second project's result
  });
});
