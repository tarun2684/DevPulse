/**
 * bottleneck.service.ts — Module 15.3 Bottleneck Detection.
 *
 * Three daily checks per workspace. Each writes into the existing `anomalies`
 * table via ProjectAnomalyRepository.upsertAnomaly so the dedup index
 * `anomalies_open_dedup_uidx` (migration 0049) is honoured and the §8.5
 * notification router fires only on fresh inserts (via anomalyService.routeExisting).
 *
 * Detection thresholds (code-level constants — not workspace-configurable per
 * PRD §15.3):
 *
 *   STUCK_PR_HOURS              72   PRs open longer than this are "stuck".
 *   STUCK_PR_RATIO_THRESHOLD  0.50   Flag when stuck / total_open >= 50%.
 *   STUCK_PR_MIN_OPEN            3   Skip if fewer than 3 PRs are open.
 *
 *   REVIEW_WINDOW_DAYS           7   Trailing window for review distribution.
 *   REVIEW_RATIO_THRESHOLD     0.60  Flag when top_reviewer / total >= 60%.
 *   REVIEW_MIN_TOTAL             3   Skip if fewer than 3 PRs were reviewed.
 *
 *   CONCENTRATION_WINDOW_DAYS    7   Trailing commit window per project.
 *   CONCENTRATION_MIN_COMMITS    5   Min commits in window to evaluate.
 *   CONCENTRATION_RATIO_THRESHOLD 0.80  Top contributor's share >= 80%.
 *   CONCENTRATION_MAX_CONTRIBUTORS 2 AND contributor_count <= 2.
 *
 * ConsentGuard note (PRD §15.3, Rules §4.10.1):
 *   Detection ALWAYS runs over raw membership_ids (compute/read split).
 *   The `detail` field stores raw membership_ids regardless of consent.
 *   Consent-aware naming is applied at READ time by anomaly.service.ts's
 *   ConsentGuard projection — NOT here.
 *
 * Deduplication:
 *   All three types use the ON CONFLICT upsert path (same as Module 8.4).
 *   A condition that persists across runs refreshes the same open anomaly row
 *   rather than inserting duplicates.
 */

import type { BottleneckRepository, ProjectConcentrationRow } from './bottleneck.repository.js';
import type { ProjectAnomalyRepository, ProjectId }           from '../anomaly/project-anomaly.repository.js';
import type { AnomalyService }                                 from '../anomaly/anomaly.service.js';
import type { WorkspaceId }                                    from '../../shared/types/branded.js';

// ---------------------------------------------------------------------------
// Detection thresholds
// ---------------------------------------------------------------------------

const STUCK_PR_HOURS                  = 72;
const STUCK_PR_RATIO_THRESHOLD        = 0.50;
const STUCK_PR_MIN_OPEN               = 3;

const REVIEW_WINDOW_DAYS              = 7;
const REVIEW_RATIO_THRESHOLD          = 0.60;
const REVIEW_MIN_TOTAL                = 3;

const CONCENTRATION_WINDOW_DAYS       = 7;
const CONCENTRATION_MIN_COMMITS       = 5;
const CONCENTRATION_RATIO_THRESHOLD   = 0.80;
const CONCENTRATION_MAX_CONTRIBUTORS  = 2;

// ---------------------------------------------------------------------------
// Deps interface (injected — Rules §7.5, testable without BullMQ)
// ---------------------------------------------------------------------------

export interface BottleneckServiceDeps {
  bottleneckRepo:     BottleneckRepository;
  projectAnomalyRepo: ProjectAnomalyRepository;
  anomalyService:     AnomalyService;
  logger: {
    info:  (m: string, ctx?: object) => void;
    warn:  (m: string, ctx?: object) => void;
    error: (m: string, ctx?: object) => void;
  };
}

export interface BottleneckScanResult {
  workflowStuckPrsFlagged:            boolean;
  reviewBottleneckFlagged:            boolean;
  criticalProjectContributorsFlagged: number;
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export class BottleneckService {
  constructor(private readonly deps: BottleneckServiceDeps) {}

  /**
   * Runs all three bottleneck checks concurrently for one workspace.
   * Idempotent — safe to re-run if the worker retries.
   */
  async scan(workspaceId: WorkspaceId, correlationId?: string): Promise<BottleneckScanResult> {
    const ctx = { workspaceId, correlationId };
    const [stuckFlagged, reviewFlagged, concentrationCount] = await Promise.all([
      this.#detectStuckPrs(workspaceId, ctx),
      this.#detectReviewBottleneck(workspaceId, ctx),
      this.#detectProjectConcentration(workspaceId, ctx),
    ]);

    return {
      workflowStuckPrsFlagged:            stuckFlagged,
      reviewBottleneckFlagged:            reviewFlagged,
      criticalProjectContributorsFlagged: concentrationCount,
    };
  }

  // ── workflow_stuck_prs ────────────────────────────────────────────────────

  async #detectStuckPrs(workspaceId: WorkspaceId, ctx: object): Promise<boolean> {
    const row = await this.deps.bottleneckRepo.findStuckPrs(workspaceId, STUCK_PR_HOURS);

    if (!row || row.total_open < STUCK_PR_MIN_OPEN) {
      this.deps.logger.info('bottleneck.scan: workflow_stuck_prs skipped — below min open PRs', {
        ...ctx, total_open: row?.total_open ?? 0,
      });
      return false;
    }

    const ratio = row.stuck_count / row.total_open;
    if (ratio < STUCK_PR_RATIO_THRESHOLD) {
      return false;
    }

    // subject_type='workspace', subject_id=workspaceId — no individual data
    const { row: anomalyRow, wasInsert } = await this.deps.projectAnomalyRepo.upsertAnomaly({
      workspaceId,
      type:      'workflow_stuck_prs',
      severity:  'warning',
      subjectId: workspaceId as unknown as ProjectId,
      detail: {
        stuck_count:            row.stuck_count,
        total_open:             row.total_open,
        stuck_ratio:            ratio,
        stale_threshold_hours:  STUCK_PR_HOURS,
      },
    });

    if (wasInsert) {
      await this.deps.anomalyService.routeExisting(anomalyRow);
    }

    this.deps.logger.info('bottleneck.scan: workflow_stuck_prs', {
      ...ctx, stuck_count: row.stuck_count, total_open: row.total_open, ratio, wasInsert,
    });
    return true;
  }

  // ── review_bottleneck ─────────────────────────────────────────────────────

  async #detectReviewBottleneck(workspaceId: WorkspaceId, ctx: object): Promise<boolean> {
    const row = await this.deps.bottleneckRepo.findTopReviewer(workspaceId, REVIEW_WINDOW_DAYS);

    if (!row || row.total_reviewed < REVIEW_MIN_TOTAL) {
      this.deps.logger.info('bottleneck.scan: review_bottleneck skipped — insufficient reviews', {
        ...ctx, total_reviewed: row?.total_reviewed ?? 0,
      });
      return false;
    }

    const ratio = row.top_reviewer_count / row.total_reviewed;
    if (ratio < REVIEW_RATIO_THRESHOLD) {
      return false;
    }

    // subject_type='developer', subject_id=reviewer membership_id
    // Raw id stored — consent projection applied at READ time (Rules §4.10.1)
    const { row: anomalyRow, wasInsert } = await this.deps.projectAnomalyRepo.upsertAnomaly({
      workspaceId,
      type:      'review_bottleneck',
      severity:  'warning',
      subjectId: row.reviewer_membership_id as unknown as ProjectId,
      detail: {
        reviewer_membership_id: row.reviewer_membership_id,
        top_reviewer_count:     row.top_reviewer_count,
        total_reviewed:         row.total_reviewed,
        review_ratio:           ratio,
        window_days:            REVIEW_WINDOW_DAYS,
      },
    });

    if (wasInsert) {
      await this.deps.anomalyService.routeExisting(anomalyRow);
    }

    this.deps.logger.info('bottleneck.scan: review_bottleneck', {
      ...ctx,
      reviewer_membership_id: row.reviewer_membership_id,
      review_ratio:           ratio,
      wasInsert,
    });
    return true;
  }

  // ── critical_project_single_contributor ───────────────────────────────────

  async #detectProjectConcentration(workspaceId: WorkspaceId, ctx: object): Promise<number> {
    const projects = await this.deps.bottleneckRepo.findConcentratedProjects(
      workspaceId,
      CONCENTRATION_WINDOW_DAYS,
      CONCENTRATION_MIN_COMMITS,
    );

    let flaggedCount = 0;

    for (const proj of projects) {
      if (
        proj.contributor_count > CONCENTRATION_MAX_CONTRIBUTORS ||
        !proj.top_contributor_membership_id
      ) {
        continue;
      }

      const ratio = proj.top_contributor_commits / proj.total_commits;
      if (ratio < CONCENTRATION_RATIO_THRESHOLD) {
        continue;
      }

      // subject_type='project', subject_id=project_id — no individual data
      // (top_contributor_membership_id is stored in detail, not subject_id)
      const { row: anomalyRow, wasInsert } = await this.deps.projectAnomalyRepo.upsertAnomaly({
        workspaceId,
        type:      'critical_project_single_contributor',
        severity:  'warning',
        subjectId: proj.project_id as unknown as ProjectId,
        detail: {
          project_id:                    proj.project_id,
          project_name:                  proj.project_name,
          top_contributor_membership_id: proj.top_contributor_membership_id,
          top_contributor_commits:       proj.top_contributor_commits,
          total_commits:                 proj.total_commits,
          contributor_count:             proj.contributor_count,
          concentration_ratio:           ratio,
          window_days:                   CONCENTRATION_WINDOW_DAYS,
        },
      });

      if (wasInsert) {
        await this.deps.anomalyService.routeExisting(anomalyRow);
      }

      this.deps.logger.info('bottleneck.scan: critical_project_single_contributor', {
        ...ctx,
        project_id:   proj.project_id,
        project_name: proj.project_name,
        ratio,
        wasInsert,
      });

      flaggedCount++;
    }

    return flaggedCount;
  }
}
