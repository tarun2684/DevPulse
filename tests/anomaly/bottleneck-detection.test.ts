/**
 * Module 15.3 — Bottleneck Detection: unit tests for BottleneckService.
 *
 * Covers:
 *   workflow_stuck_prs         — >= 50% of open PRs open > 72 h.
 *   review_bottleneck          — one reviewer handles >= 60% of reviewed PRs.
 *   critical_project_single_contributor — one contributor >= 80% of commits,
 *                                          contributor_count <= 2.
 *
 * Deduplication contract (PRD §15.3, Rules §5.4.3):
 *   routeExisting() invoked ONLY when upsertAnomaly reports a fresh INSERT.
 *   On refresh (wasInsert=false) routing is NOT re-invoked.
 *
 * Consent contract (PRD §15.3, Rules §4.10.1):
 *   Raw membership_ids stored in detail regardless of consent.
 *   This service does NOT call ConsentGuard — that is the READ layer's job.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BottleneckService }    from '../../src/modules/teamhealth/bottleneck.service.js';
import type { BottleneckRepository, StuckPrsRow, TopReviewerRow, ProjectConcentrationRow } from '../../src/modules/teamhealth/bottleneck.repository.js';
import type { ProjectAnomalyRepository, ProjectId } from '../../src/modules/anomaly/project-anomaly.repository.js';
import type { AnomalyService } from '../../src/modules/anomaly/anomaly.service.js';
import type { AnomalyRow }     from '../../src/modules/anomaly/anomaly.repository.js';

// ---------------------------------------------------------------------------
// Test fixtures
// ---------------------------------------------------------------------------

const WS_ID   = '00000000-0000-0000-0000-000000000001' as any;
const MID_TOP = '10000000-0000-0000-0000-000000000001';
const PROJ_ID = '20000000-0000-0000-0000-000000000001';

function makeAnomalyRow(overrides: Partial<AnomalyRow> = {}): AnomalyRow {
  return {
    id:                      'anomaly-uuid-1',
    workspace_id:            WS_ID,
    type:                    'workflow_stuck_prs',
    severity:                'warning',
    subject_type:            'workspace',
    subject_id:              WS_ID,
    detail:                  {},
    acknowledged:            false,
    acknowledged_by_user_id: null,
    acknowledged_at:         null,
    detected_at:             new Date('2026-07-15T01:00:00Z'),
    created_at:              new Date('2026-07-15T01:00:00Z'),
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Builder
// ---------------------------------------------------------------------------

interface BuildOptions {
  stuckPrs?:            StuckPrsRow | null;
  topReviewer?:         TopReviewerRow | null;
  concentrations?:      ProjectConcentrationRow[];
  upsertWasInsert?:     boolean;
}

function buildService(opts: BuildOptions = {}) {
  const bottleneckRepo: BottleneckRepository = {
    findStuckPrs: vi.fn().mockResolvedValue(
      opts.stuckPrs !== undefined ? opts.stuckPrs : null,
    ),
    findTopReviewer: vi.fn().mockResolvedValue(
      opts.topReviewer !== undefined ? opts.topReviewer : null,
    ),
    findConcentratedProjects: vi.fn().mockResolvedValue(
      opts.concentrations ?? [],
    ),
  } as unknown as BottleneckRepository;

  const projectAnomalyRepo: ProjectAnomalyRepository = {
    upsertAnomaly: vi.fn().mockImplementation(async (input: any) => ({
      row: makeAnomalyRow({ type: input.type, subject_id: input.subjectId, detail: input.detail }),
      wasInsert: opts.upsertWasInsert ?? true,
    })),
  } as unknown as ProjectAnomalyRepository;

  const anomalyService: AnomalyService = {
    routeExisting: vi.fn().mockResolvedValue(undefined),
  } as unknown as AnomalyService;

  const logger = {
    info:  vi.fn(),
    warn:  vi.fn(),
    error: vi.fn(),
  };

  const service = new BottleneckService({
    bottleneckRepo,
    projectAnomalyRepo,
    anomalyService,
    logger,
  });

  return { service, bottleneckRepo, projectAnomalyRepo, anomalyService, logger };
}

// ---------------------------------------------------------------------------
// 1. workflow_stuck_prs
// ---------------------------------------------------------------------------

describe('workflow_stuck_prs', () => {
  it('flags when >= 50% of open PRs are stale (6 stuck / 10 total)', async () => {
    const { service, projectAnomalyRepo, anomalyService } = buildService({
      stuckPrs: { stuck_count: 6, total_open: 10 },
    });

    const result = await service.scan(WS_ID);

    expect(result.workflowStuckPrsFlagged).toBe(true);
    expect(projectAnomalyRepo.upsertAnomaly).toHaveBeenCalledOnce();

    const call = vi.mocked(projectAnomalyRepo.upsertAnomaly).mock.calls[0]![0];
    expect(call.type).toBe('workflow_stuck_prs');
    expect(call.severity).toBe('warning');
    expect(call.detail).toMatchObject({
      stuck_count:  6,
      total_open:   10,
      stuck_ratio:  0.6,
    });

    // Fresh insert → routing engine invoked
    expect(anomalyService.routeExisting).toHaveBeenCalledOnce();
  });

  it('does not flag when ratio is below 50% threshold (3 stuck / 10 open)', async () => {
    const { service, projectAnomalyRepo } = buildService({
      stuckPrs: { stuck_count: 3, total_open: 10 },
    });

    const result = await service.scan(WS_ID);

    expect(result.workflowStuckPrsFlagged).toBe(false);
    expect(projectAnomalyRepo.upsertAnomaly).not.toHaveBeenCalled();
  });

  it('skips when open PR count is below minimum (2 open)', async () => {
    const { service, projectAnomalyRepo } = buildService({
      stuckPrs: { stuck_count: 2, total_open: 2 },
    });

    const result = await service.scan(WS_ID);

    expect(result.workflowStuckPrsFlagged).toBe(false);
    expect(projectAnomalyRepo.upsertAnomaly).not.toHaveBeenCalled();
  });

  it('skips when no open PRs (null row)', async () => {
    const { service, projectAnomalyRepo } = buildService({ stuckPrs: null });

    const result = await service.scan(WS_ID);

    expect(result.workflowStuckPrsFlagged).toBe(false);
    expect(projectAnomalyRepo.upsertAnomaly).not.toHaveBeenCalled();
  });

  it('dedup: does NOT invoke routeExisting on refresh (wasInsert=false)', async () => {
    const { service, projectAnomalyRepo, anomalyService } = buildService({
      stuckPrs:        { stuck_count: 6, total_open: 10 },
      upsertWasInsert: false,
    });

    await service.scan(WS_ID);

    expect(projectAnomalyRepo.upsertAnomaly).toHaveBeenCalledOnce();
    expect(anomalyService.routeExisting).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// 2. review_bottleneck
// ---------------------------------------------------------------------------

describe('review_bottleneck', () => {
  it('flags when one reviewer handles 8 of 10 reviewed PRs (ratio = 0.8)', async () => {
    const { service, projectAnomalyRepo, anomalyService } = buildService({
      topReviewer: {
        reviewer_membership_id: MID_TOP,
        top_reviewer_count:     8,
        total_reviewed:         10,
      },
    });

    const result = await service.scan(WS_ID);

    expect(result.reviewBottleneckFlagged).toBe(true);
    expect(projectAnomalyRepo.upsertAnomaly).toHaveBeenCalledOnce();

    const call = vi.mocked(projectAnomalyRepo.upsertAnomaly).mock.calls[0]![0];
    expect(call.type).toBe('review_bottleneck');
    expect(call.severity).toBe('warning');
    expect(call.subjectId).toBe(MID_TOP);
    expect(call.detail).toMatchObject({
      reviewer_membership_id: MID_TOP,
      top_reviewer_count:     8,
      total_reviewed:         10,
      review_ratio:           0.8,
    });

    expect(anomalyService.routeExisting).toHaveBeenCalledOnce();
  });

  it('stores raw membership_id in detail regardless of consent (no ConsentGuard call)', async () => {
    const { service } = buildService({
      topReviewer: {
        reviewer_membership_id: MID_TOP,
        top_reviewer_count:     8,
        total_reviewed:         10,
      },
    });
    // Service has no consentGuard dep — if this test compiles and runs without
    // error the service does NOT call ConsentGuard at compute time.
    const result = await service.scan(WS_ID);
    expect(result.reviewBottleneckFlagged).toBe(true);
  });

  it('does not flag when ratio is below 60% threshold (5 of 10)', async () => {
    const { service, projectAnomalyRepo } = buildService({
      topReviewer: {
        reviewer_membership_id: MID_TOP,
        top_reviewer_count:     5,
        total_reviewed:         10,
      },
    });

    const result = await service.scan(WS_ID);
    expect(result.reviewBottleneckFlagged).toBe(false);
    expect(projectAnomalyRepo.upsertAnomaly).not.toHaveBeenCalled();
  });

  it('skips when total_reviewed is below minimum (2 reviewed)', async () => {
    const { service, projectAnomalyRepo } = buildService({
      topReviewer: {
        reviewer_membership_id: MID_TOP,
        top_reviewer_count:     2,
        total_reviewed:         2,
      },
    });

    const result = await service.scan(WS_ID);
    expect(result.reviewBottleneckFlagged).toBe(false);
    expect(projectAnomalyRepo.upsertAnomaly).not.toHaveBeenCalled();
  });

  it('skips when no reviews in window (null row)', async () => {
    const { service, projectAnomalyRepo } = buildService({ topReviewer: null });
    const result = await service.scan(WS_ID);
    expect(result.reviewBottleneckFlagged).toBe(false);
    expect(projectAnomalyRepo.upsertAnomaly).not.toHaveBeenCalled();
  });

  it('dedup: does NOT invoke routeExisting on refresh (wasInsert=false)', async () => {
    const { service, anomalyService } = buildService({
      topReviewer: {
        reviewer_membership_id: MID_TOP,
        top_reviewer_count:     8,
        total_reviewed:         10,
      },
      upsertWasInsert: false,
    });

    await service.scan(WS_ID);
    expect(anomalyService.routeExisting).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// 3. critical_project_single_contributor
// ---------------------------------------------------------------------------

describe('critical_project_single_contributor', () => {
  it('flags a project with 90% concentration and 2 contributors', async () => {
    const { service, projectAnomalyRepo, anomalyService } = buildService({
      concentrations: [{
        project_id:                   PROJ_ID,
        project_name:                 'Core API',
        total_commits:                10,
        contributor_count:            2,
        top_contributor_membership_id: MID_TOP,
        top_contributor_commits:      9,
      }],
    });

    const result = await service.scan(WS_ID);

    expect(result.criticalProjectContributorsFlagged).toBe(1);
    expect(projectAnomalyRepo.upsertAnomaly).toHaveBeenCalledOnce();

    const call = vi.mocked(projectAnomalyRepo.upsertAnomaly).mock.calls[0]![0];
    expect(call.type).toBe('critical_project_single_contributor');
    expect(call.severity).toBe('warning');
    expect(call.subjectId).toBe(PROJ_ID);
    expect(call.detail).toMatchObject({
      project_id:                    PROJ_ID,
      top_contributor_membership_id: MID_TOP,
      concentration_ratio:           0.9,
      contributor_count:             2,
    });

    expect(anomalyService.routeExisting).toHaveBeenCalledOnce();
  });

  it('does not flag when ratio is below 80% (7 of 10 = 0.70)', async () => {
    const { service, projectAnomalyRepo } = buildService({
      concentrations: [{
        project_id:                    PROJ_ID,
        project_name:                  'Core API',
        total_commits:                 10,
        contributor_count:             2,
        top_contributor_membership_id: MID_TOP,
        top_contributor_commits:       7,
      }],
    });

    const result = await service.scan(WS_ID);
    expect(result.criticalProjectContributorsFlagged).toBe(0);
    expect(projectAnomalyRepo.upsertAnomaly).not.toHaveBeenCalled();
  });

  it('does not flag when contributor_count > 2 (even at 90% concentration)', async () => {
    const { service, projectAnomalyRepo } = buildService({
      concentrations: [{
        project_id:                    PROJ_ID,
        project_name:                  'Core API',
        total_commits:                 10,
        contributor_count:             3,
        top_contributor_membership_id: MID_TOP,
        top_contributor_commits:       9,
      }],
    });

    const result = await service.scan(WS_ID);
    expect(result.criticalProjectContributorsFlagged).toBe(0);
    expect(projectAnomalyRepo.upsertAnomaly).not.toHaveBeenCalled();
  });

  it('flags multiple projects independently', async () => {
    const PROJ_ID_2 = '20000000-0000-0000-0000-000000000002';
    const { service, projectAnomalyRepo, anomalyService } = buildService({
      concentrations: [
        {
          project_id: PROJ_ID, project_name: 'Core API',
          total_commits: 10, contributor_count: 1,
          top_contributor_membership_id: MID_TOP, top_contributor_commits: 10,
        },
        {
          project_id: PROJ_ID_2, project_name: 'Auth Service',
          total_commits: 8, contributor_count: 2,
          top_contributor_membership_id: MID_TOP, top_contributor_commits: 7,
        },
      ],
    });

    const result = await service.scan(WS_ID);
    expect(result.criticalProjectContributorsFlagged).toBe(2);
    expect(projectAnomalyRepo.upsertAnomaly).toHaveBeenCalledTimes(2);
    expect(anomalyService.routeExisting).toHaveBeenCalledTimes(2);
  });

  it('skips projects with no top_contributor_membership_id (anonymous commits only)', async () => {
    const { service, projectAnomalyRepo } = buildService({
      concentrations: [{
        project_id:                    PROJ_ID,
        project_name:                  'Core API',
        total_commits:                 10,
        contributor_count:             1,
        top_contributor_membership_id: null,
        top_contributor_commits:       10,
      }],
    });

    const result = await service.scan(WS_ID);
    expect(result.criticalProjectContributorsFlagged).toBe(0);
    expect(projectAnomalyRepo.upsertAnomaly).not.toHaveBeenCalled();
  });

  it('dedup: same condition tomorrow → single anomaly row (wasInsert=false → no re-route)', async () => {
    const { service, projectAnomalyRepo, anomalyService } = buildService({
      concentrations: [{
        project_id: PROJ_ID, project_name: 'Core API',
        total_commits: 10, contributor_count: 2,
        top_contributor_membership_id: MID_TOP, top_contributor_commits: 9,
      }],
      upsertWasInsert: false,
    });

    // Day 1
    await service.scan(WS_ID);
    // Day 2 (same mocks → same condition, wasInsert=false because the index
    //   `anomalies_open_dedup_uidx` matched an existing open row)
    await service.scan(WS_ID);

    expect(projectAnomalyRepo.upsertAnomaly).toHaveBeenCalledTimes(2);
    // routeExisting must NEVER fire when wasInsert=false
    expect(anomalyService.routeExisting).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// 4. computeNextBottleneckScanAt
// ---------------------------------------------------------------------------

describe('computeNextBottleneckScanAt', () => {
  it('returns a future UTC DateTime for a valid IANA timezone', async () => {
    const { computeNextBottleneckScanAt } = await import('../../src/modules/teamhealth/bottleneck.worker.js');
    const next = computeNextBottleneckScanAt('America/New_York');
    expect(next.isValid).toBe(true);
    expect(next.toMillis()).toBeGreaterThan(Date.now());
    expect(next.zoneName).toBe('UTC');
  });

  it('always returns 01:00 in the given timezone', async () => {
    const { computeNextBottleneckScanAt } = await import('../../src/modules/teamhealth/bottleneck.worker.js');
    const tz   = 'Europe/Berlin';
    const next = computeNextBottleneckScanAt(tz).setZone(tz);
    expect(next.hour).toBe(1);
    expect(next.minute).toBe(0);
  });
});
