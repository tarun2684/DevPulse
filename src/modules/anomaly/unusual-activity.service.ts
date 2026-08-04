/**
 * unusual-activity.service.ts — Module 8.2 Unusual Activity Detection.
 *
 * Five per-commit anomaly checks triggered at Module 2.5 normalization
 * (NormalizationService post-TX side effects, Rules §5.4.3).  These are
 * point-in-time checks run at ingestion — NOT periodic scans.
 *
 * Check inventory (PRD §8.2):
 *
 *   large_diff       — diff (lines_added + lines_removed) > large_diff_multiplier
 *                      × developer's 30-day rolling avg from dev_daily_aggregates.
 *                      severity='warning'.  Skipped when baseline unavailable
 *                      (< 2 days of history) — brand-new developers cannot
 *                      trigger this; they have no baseline.
 *
 *   force_push       — is_force_push=true on a protected branch (is_protected_branch
 *                      OR branch-name pattern: main/master/release prefix).
 *                      severity='critical'.  ONLY severity='critical' case in §8.2.
 *                      Routes through §8.5 immediate fan-out.
 *
 *   outside_hours    — commit_hour falls outside the developer's p10/p90 working
 *                      window (derived from commits table, prior 30 days).
 *                      severity='info'.  NEVER punitive — surfaced in personal
 *                      view + anomaly log only, no manager notification.
 *
 *   file_deletion_spike — files_deleted > developer's 30-day p95 from commits.
 *                      severity='warning'.
 *
 *   revert_commit    — is_revert=true.  severity='info'.  No manager notification;
 *                      surfaced in personal view + anomaly log only.
 *
 * Consent (Rules §4.10.1 compute/read split):
 *   All anomalies are ALWAYS computed regardless of consent state.
 *   ConsentGuard is enforced downstream (anomaly-notification.router.ts,
 *   reports.service.ts, anomaly.controller.ts) — never here.
 *
 * subject_type='developer', subject_id=membershipId for ALL five types.
 * detail always includes membership_id for a stable downstream consent lookup.
 *
 * §8.5 routing summary:
 *   force_push severity='critical' → routeExisting → immediate fan-out.
 *   large_diff severity='warning' → risk_flags in daily report (no immediate).
 *   file_deletion_spike severity='warning' → risk_flags.
 *   outside_hours severity='info' → log only.
 *   revert_commit severity='info' → log only.
 */

import type { UnusualActivityRepository }  from './unusual-activity.repository.js';
import type { AnomalyService }             from './anomaly.service.js';
import type { AnomalyRepository }          from './anomaly.repository.js';
import type { WorkspaceId, MembershipId }  from '../../shared/types/branded.js';

// ---------------------------------------------------------------------------
// Input shapes for the five checks
// ---------------------------------------------------------------------------

export interface CommitAnomalyInput {
  workspaceId:       WorkspaceId;
  membershipId:      MembershipId;
  commitId:          string;
  sha:               string;
  linesAdded:        number;
  linesRemoved:      number;
  filesDeleted:      number;
  commitHour:        number; // 0-23 workspace-local
  isForcePush:       boolean;
  isProtectedBranch: boolean;
  branchName:        string;
  isRevert:          boolean;
  committedAt:       Date;
}

export interface UnusualActivityServiceDeps {
  unusualActivityRepo: UnusualActivityRepository;
  anomalyService:      AnomalyService;
  anomalyRepo:         AnomalyRepository;
  logger: {
    info:  (m: string, ctx?: object) => void;
    warn:  (m: string, ctx?: object) => void;
    error: (m: string, ctx?: object) => void;
  };
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export class UnusualActivityService {
  constructor(private readonly deps: UnusualActivityServiceDeps) {}

  /**
   * Runs all five unusual-activity checks against a single commit that has
   * just been inserted by Module 2.5.  Each check is independent — one
   * failing does not block the others.
   *
   * Called from NormalizationService post-TX via setImmediate (Rules §5.4.3).
   *
   * @example
   * await service.checkCommit({
   *   workspaceId, membershipId, commitId, sha,
   *   linesAdded: 1200, linesRemoved: 800,
   *   filesDeleted: 0, commitHour: 14,
   *   isForcePush: false, isProtectedBranch: false,
   *   branchName: 'feature/my-work', isRevert: false,
   *   committedAt: new Date(),
   * });
   */
  async checkCommit(input: CommitAnomalyInput): Promise<void> {
    const ctx = { workspaceId: input.workspaceId as string, sha: input.sha.slice(0, 8) };

    await Promise.allSettled([
      this.#checkLargeDiff(input, ctx),
      this.#checkForcePush(input, ctx),
      this.#checkOutsideHours(input, ctx),
      this.#checkFileDeletionSpike(input, ctx),
      this.#checkRevertCommit(input, ctx),
    ]);
  }

  // ---------------------------------------------------------------------------
  // large_diff
  // ---------------------------------------------------------------------------

  /**
   * Flags a commit whose diff (lines_added + lines_removed) exceeds
   * `large_diff_multiplier` × the developer's 30-day rolling average.
   * Severity='warning' — included in daily report risk_flags but does not
   * trigger immediate notification.
   */
  async #checkLargeDiff(input: CommitAnomalyInput, ctx: object): Promise<void> {
    const { workspaceId, membershipId, linesAdded, linesRemoved, sha, commitId } = input;
    const diffSize = linesAdded + linesRemoved;
    if (diffSize === 0) return;

    try {
      const rules = await this.deps.anomalyRepo.getRules(workspaceId);
      const multiplier = rules?.large_diff_multiplier ?? 10.0;

      const baseline = await this.deps.unusualActivityRepo.getLargeDiffBaseline(workspaceId, membershipId);
      if (!baseline) {
        // < 2 days of history — skip; no reliable baseline
        this.deps.logger.info('anomaly.large_diff.skipped_no_baseline', { ...ctx, membershipId });
        return;
      }

      const threshold = multiplier * baseline.avg_diff_per_commit;
      if (diffSize <= threshold) return;

      const { row, wasInsert } = await this.deps.unusualActivityRepo.upsertAnomaly({
        workspaceId,
        type:      'large_diff',
        severity:  'warning',
        subjectId: membershipId as string,
        detail: {
          membership_id:        membershipId,
          commit_sha:           sha,
          commit_id:            commitId,
          diff_size:            diffSize,
          avg_diff_per_commit:  Math.round(baseline.avg_diff_per_commit * 100) / 100,
          multiplier,
          threshold:            Math.round(threshold * 100) / 100,
          sample_days:          baseline.sample_days,
        },
      });

      if (wasInsert) {
        await this.deps.anomalyService.routeExisting(row);
      }

      this.deps.logger.info('anomaly.large_diff.flagged', {
        ...ctx, membershipId, diffSize, threshold, wasInsert,
      });
    } catch (err) {
      this.deps.logger.error('anomaly.large_diff.check_failed', {
        ...ctx, membershipId, error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // ---------------------------------------------------------------------------
  // force_push
  // ---------------------------------------------------------------------------

  /**
   * Flags a force-push commit on a protected branch.  "Protected" means
   * is_protected_branch=true from the webhook payload OR the branch name
   * matches the main/master/release/* naming convention.
   *
   * severity='critical' — only critical case in §8.2.  Routes through §8.5
   * immediate fan-out to all admins+managers bypassing quiet hours.
   *
   * NOTE: The NormalizationService already has its own force-push alerting
   * path (`enqueueForcePushAlert`) for the Module 8.1/original notification
   * stub.  THIS check is the definitive Module 8.2 anomaly RECORD — it
   * writes the anomaly row and routes it.  The two do not conflict: the
   * existing stub is a notification-only side channel; this writes the
   * persistent anomaly row that appears in the anomaly log.
   */
  async #checkForcePush(input: CommitAnomalyInput, ctx: object): Promise<void> {
    if (!input.isForcePush) return;

    const { workspaceId, membershipId, branchName, isProtectedBranch, sha, commitId } = input;
    const isProtected = isProtectedBranch || this.deps.unusualActivityRepo.isProtectedBranchName(branchName);
    if (!isProtected) return;

    try {
      const { row, wasInsert } = await this.deps.unusualActivityRepo.upsertAnomaly({
        workspaceId,
        type:      'force_push',
        severity:  'critical',
        subjectId: membershipId as string,
        detail: {
          membership_id:       membershipId,
          commit_sha:          sha,
          commit_id:           commitId,
          branch:              branchName,
          is_protected_branch: true,
        },
      });

      if (wasInsert) {
        await this.deps.anomalyService.routeExisting(row);
      }

      this.deps.logger.warn('anomaly.force_push.flagged', {
        ...ctx, membershipId, branch: branchName, wasInsert,
      });
    } catch (err) {
      this.deps.logger.error('anomaly.force_push.check_failed', {
        ...ctx, membershipId, error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // ---------------------------------------------------------------------------
  // outside_hours
  // ---------------------------------------------------------------------------

  /**
   * Flags a commit whose workspace-local commit_hour falls outside the
   * developer's p10/p90 working window derived from commits over the prior
   * 30 days.
   *
   * severity='info' — NEVER punitive.  Surfaced in personal view + anomaly
   * log only.  No manager notification, regardless of anomaly_rules config.
   * Uses standard §8.5 routing: info → log-only, no fan-out even if the
   * type were added to immediate_alert_types.
   */
  async #checkOutsideHours(input: CommitAnomalyInput, ctx: object): Promise<void> {
    const { workspaceId, membershipId, commitHour, sha, commitId } = input;

    try {
      const window = await this.deps.unusualActivityRepo.getCommitHourWindow(workspaceId, membershipId);
      if (!window) return; // < 10 commits — no baseline

      const isOutside = commitHour < window.p10_hour || commitHour > window.p90_hour;
      if (!isOutside) return;

      await this.deps.unusualActivityRepo.upsertAnomaly({
        workspaceId,
        type:      'outside_hours',
        severity:  'info',
        subjectId: membershipId as string,
        detail: {
          membership_id:  membershipId,
          commit_sha:     sha,
          commit_id:      commitId,
          commit_hour:    commitHour,
          p10_hour:       window.p10_hour,
          p90_hour:       window.p90_hour,
          sample_commits: window.sample_commits,
        },
      });

      // severity='info' → log-only per §8.5; no routeExisting call
      this.deps.logger.info('anomaly.outside_hours.flagged', {
        ...ctx, membershipId, commitHour, p10: window.p10_hour, p90: window.p90_hour,
      });
    } catch (err) {
      this.deps.logger.error('anomaly.outside_hours.check_failed', {
        ...ctx, membershipId, error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // ---------------------------------------------------------------------------
  // file_deletion_spike
  // ---------------------------------------------------------------------------

  /**
   * Flags a commit whose files_deleted count exceeds the developer's 30-day
   * p95 from the commits table.  Severity='warning' — risk_flags in daily
   * report; no immediate notification by default.
   */
  async #checkFileDeletionSpike(input: CommitAnomalyInput, ctx: object): Promise<void> {
    const { workspaceId, membershipId, filesDeleted, sha, commitId } = input;
    if (filesDeleted === 0) return;

    try {
      const baseline = await this.deps.unusualActivityRepo.getFileDeletionBaseline(workspaceId, membershipId);
      if (!baseline) return; // < 10 commits — no baseline

      if (filesDeleted <= baseline.p95_files_deleted) return;

      const { row, wasInsert } = await this.deps.unusualActivityRepo.upsertAnomaly({
        workspaceId,
        type:      'file_deletion_spike',
        severity:  'warning',
        subjectId: membershipId as string,
        detail: {
          membership_id:     membershipId,
          commit_sha:        sha,
          commit_id:         commitId,
          files_deleted:     filesDeleted,
          p95_files_deleted: baseline.p95_files_deleted,
          sample_commits:    baseline.sample_commits,
        },
      });

      if (wasInsert) {
        await this.deps.anomalyService.routeExisting(row);
      }

      this.deps.logger.info('anomaly.file_deletion_spike.flagged', {
        ...ctx, membershipId, filesDeleted, p95: baseline.p95_files_deleted, wasInsert,
      });
    } catch (err) {
      this.deps.logger.error('anomaly.file_deletion_spike.check_failed', {
        ...ctx, membershipId, error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // ---------------------------------------------------------------------------
  // revert_commit
  // ---------------------------------------------------------------------------

  /**
   * Records every revert commit (is_revert=true) as severity='info'.
   * Log-only — no manager notification (not in immediate_alert_types and
   * severity='info' is never routed per §8.5).  Surfaced in personal view
   * and anomaly log.
   *
   * Unlike the other four checks, there is no threshold or baseline — every
   * revert commit is flagged unconditionally, because a revert is itself a
   * meaningful signal worth recording.
   *
   * Dedup via the open anomaly partial unique index: a developer who reverts
   * multiple commits in the same period gets one open anomaly per "revert
   * session" (acknowledged=false window) — the detail is refreshed to the
   * latest revert's SHA on each occurrence.
   */
  async #checkRevertCommit(input: CommitAnomalyInput, ctx: object): Promise<void> {
    if (!input.isRevert) return;

    const { workspaceId, membershipId, sha, commitId } = input;

    try {
      await this.deps.unusualActivityRepo.upsertAnomaly({
        workspaceId,
        type:      'revert_commit',
        severity:  'info',
        subjectId: membershipId as string,
        detail: {
          membership_id: membershipId,
          commit_sha:    sha,
          commit_id:     commitId,
        },
      });

      // severity='info' → log-only per §8.5; no routeExisting call
      this.deps.logger.info('anomaly.revert_commit.flagged', { ...ctx, membershipId });
    } catch (err) {
      this.deps.logger.error('anomaly.revert_commit.check_failed', {
        ...ctx, membershipId, error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}
