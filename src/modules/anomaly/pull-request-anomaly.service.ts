/**
 * pull-request-anomaly.service.ts — Module 8.3 PR Anomalies.
 *
 * Five independent checks, each timed differently per PRD §8.3:
 *
 *   pr_stale — anomaly.pr_stale hourly BullMQ job (pull-request-anomaly
 *     .worker.ts) calls {@link checkStalePullRequests} once per workspace.
 *     Dedup via DB-level ON CONFLICT (migration 0049) — a PR that remains
 *     stale across multiple hourly runs refreshes ONE open anomaly row's
 *     `detail.age_hours`, never inserts a duplicate. Routes to risk_flags
 *     (warning, not in immediate_alert_types by default) AND a dedicated
 *     per-author in-app notification (PRD §8.3 explicit instruction — this
 *     is ADDITIVE to risk_flags inclusion, not a replacement, since the
 *     PR's author specifically benefits from a direct nudge beyond the
 *     manager-facing daily report).
 *
 *   pr_complex — {@link recordPrComplex} is called directly by
 *     NormalizationService at the pr_reviews insertion path (Module 2.5)
 *     once review_cycles crosses 10. One anomaly per PR — refreshes in
 *     place if review_cycles keeps climbing past 10.
 *
 *   pr_merged_without_review — {@link recordPrMergedWithoutReview} is
 *     called directly by NormalizationService at the PR-merge transition
 *     (Module 2.5) when pull_requests.merged_without_review is newly set.
 *     Listed in anomaly_rules.immediate_alert_types by default (migration
 *     0046) — routes through §8.5 IMMEDIATE admin+manager notification,
 *     not the daily report.
 *
 *   pr_closed_no_merge — {@link recordPrClosedNoMerge} is called directly
 *     by NormalizationService at the PR-close (non-merge) transition when
 *     closed_at - opened_at > 5 days. severity='info' — anomaly log only,
 *     no notification, no risk_flags inclusion (Module 8.5 routing: info
 *     severity is log-only).
 *
 *   pr_merge_conflict_detected — {@link recordPrMergeConflict} exists as
 *     wired plumbing for when push-event mergeable/conflict data becomes
 *     available from the platform mappers. NO CURRENT CALL SITE invokes
 *     this — GitHub/GitLab push webhooks do not report PR mergeability
 *     (that requires a separate pull_request.mergeable poll or a
 *     dedicated webhook field neither mapper currently parses). This
 *     method is intentionally unreachable until that upstream signal is
 *     added; calling it directly (e.g. from a future mapper change) is
 *     fully functional today.
 *
 * All per-PR checks store detail.author_membership_id UNCONDITIONALLY
 * (Rules §4.10.1 compute/read split) — ConsentGuard is applied entirely
 * downstream (anomaly-notification.router.ts, reports.service.ts,
 * anomaly.controller.ts), never here.
 */

import type { PullRequestAnomalyRepository } from './pull-request-anomaly.repository.js';
import type { AnomalyService } from './anomaly.service.js';
import type { NotificationsService } from '../notifications/notifications.service.js';
import type { WorkspaceId, MembershipId, UserId } from '../../shared/types/branded.js';
import { toMembershipId } from '../../shared/types/branded.js';
import type { PullRequestId } from '../ingestion/normalized-events.repository.js';

const PR_COMPLEX_THRESHOLD_CYCLES = 10;
const PR_CLOSED_NO_MERGE_THRESHOLD_DAYS = 5;
const PR_STALE_NOTIFICATION_TYPE = 'pr_stale_author_alert';

export interface AuthorContactResolver {
  /** Resolves a membership's userId + email for in-app/email delivery — null if the membership cannot be resolved (e.g. removed member). */
  resolveContact(workspaceId: WorkspaceId, membershipId: MembershipId): Promise<{ userId: UserId; email: string } | null>;
}

export interface PullRequestAnomalyServiceDeps {
  prAnomalyRepo:        PullRequestAnomalyRepository;
  anomalyService:        AnomalyService;
  notificationsService:  NotificationsService;
  authorContactResolver: AuthorContactResolver;
  logger: {
    info:  (m: string, ctx?: object) => void;
    error: (m: string, ctx?: object) => void;
  };
}

export interface StalePrCheckResult {
  prId: PullRequestId;
  flagged: boolean;
}

export class PullRequestAnomalyService {
  constructor(private readonly deps: PullRequestAnomalyServiceDeps) {}

  // ---------------------------------------------------------------------------
  // pr_stale — hourly job entry point
  // ---------------------------------------------------------------------------

  /**
   * Scans all open, zero-review PRs in the workspace older than
   * `staleHours` and upserts a pr_stale anomaly for each, then delivers a
   * per-author in-app notification (quiet-hours-respecting — this is NOT
   * the §8.5 immediate-critical bypass path) ONLY for freshly-flagged PRs,
   * never on a refresh (an author who's already been nudged about a stale
   * PR does not need a duplicate notification every hour it remains stale).
   *
   * @example
   * const results = await service.checkStalePullRequests(wsId, 72, 'Asia/Calcutta');
   */
  async checkStalePullRequests(workspaceId: WorkspaceId, staleHours: number, workspaceTimezone: string): Promise<StalePrCheckResult[]> {
    const stale = await this.deps.prAnomalyRepo.findStalePullRequests(workspaceId, staleHours);

    const results: StalePrCheckResult[] = [];
    for (const pr of stale) {
      try {
        const { row, wasInsert } = await this.deps.prAnomalyRepo.upsertAnomaly({
          workspaceId,
          type:        'pr_stale',
          severity:    'warning',
          subjectType: 'pull_request',
          subjectId:   pr.pr_id,
          detail: {
            author_membership_id: pr.author_membership_id,
            project_id:           pr.project_id,
            title:                pr.title,
            age_hours:            Math.round(pr.age_hours * 100) / 100,
            opened_at:            pr.opened_at.toISOString(),
          },
        });

        if (wasInsert) {
          await this.deps.anomalyService.routeExisting(row);
          await this.#notifyAuthorOfStalePr(workspaceId, pr, workspaceTimezone);
        }

        results.push({ prId: pr.pr_id, flagged: true });
      } catch (err) {
        // Rules §8.4.6 — one PR's failure must not abort the rest of the
        // workspace's hourly scan.
        this.deps.logger.error('anomaly.pr_stale.check_failed', {
          workspaceId, prId: pr.pr_id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return results;
  }

  /**
   * Per-author in-app notification for a newly-flagged pr_stale anomaly
   * (PRD §8.3 — additive to risk_flags, not a replacement). Consent-
   * redacted: the notification is only sent to the PR's OWN author (no
   * naming of any other developer), and is suppressed entirely if the
   * author membership cannot be resolved to a contactable user (e.g.
   * removed member) — there is nothing redacted here for OTHER viewers
   * since this is a direct-to-author nudge, not a broadcast.
   */
  async #notifyAuthorOfStalePr(
    workspaceId: WorkspaceId,
    pr: { pr_id: PullRequestId; author_membership_id: string | null; title: string; age_hours: number },
    workspaceTimezone: string,
  ): Promise<void> {
    if (!pr.author_membership_id) return; // unresolved author — nothing to notify

    const authorMembershipId = toMembershipId(pr.author_membership_id);
    const contact = await this.deps.authorContactResolver.resolveContact(workspaceId, authorMembershipId);
    if (!contact) return;

    try {
      await this.deps.notificationsService.deliverInApp({
        workspaceId,
        userId:  contact.userId,
        type:    PR_STALE_NOTIFICATION_TYPE,
        payload: {
          pr_id:     pr.pr_id,
          pr_title:  pr.title,
          age_hours: Math.round(pr.age_hours * 100) / 100,
        },
        workspaceTimezone,
      });
    } catch (err) {
      this.deps.logger.error('anomaly.pr_stale.notify_author_failed', {
        workspaceId, prId: pr.pr_id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // ---------------------------------------------------------------------------
  // pr_complex — called from Module 2.5 at the pr_reviews insertion path
  // ---------------------------------------------------------------------------

  /**
   * Called by NormalizationService immediately after recordReviewOnPr
   * returns the post-increment row. No-ops below the threshold. Routes
   * through §8.5 ONLY on the run that crosses the threshold (wasInsert) —
   * subsequent reviews past cycle 10 refresh detail.review_cycles without
   * re-routing.
   *
   * @example
   * await service.recordPrComplex(wsId, prId, { reviewCycles: 11, authorMembershipId, title });
   */
  async recordPrComplex(
    workspaceId: WorkspaceId,
    prId: PullRequestId,
    pr: { reviewCycles: number; authorMembershipId: string | null; title: string },
  ): Promise<void> {
    if (pr.reviewCycles < PR_COMPLEX_THRESHOLD_CYCLES) return;

    const { row, wasInsert } = await this.deps.prAnomalyRepo.upsertAnomaly({
      workspaceId,
      type:        'pr_complex',
      severity:    'warning',
      subjectType: 'pull_request',
      subjectId:   prId,
      detail: {
        author_membership_id: pr.authorMembershipId,
        title:                pr.title,
        review_cycles:        pr.reviewCycles,
      },
    });

    if (wasInsert) {
      try {
        await this.deps.anomalyService.routeExisting(row);
      } catch (err) {
        this.deps.logger.error('anomaly.pr_complex.routing_failed', {
          anomalyId: row.id, error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    this.deps.logger.info('anomaly.pr_complex.flagged', { workspaceId, prId, reviewCycles: pr.reviewCycles, wasInsert });
  }

  // ---------------------------------------------------------------------------
  // pr_merged_without_review — called from Module 2.5 at PR-merge transition
  // ---------------------------------------------------------------------------

  /**
   * Called by NormalizationService when pull_requests.merged_without_review
   * is newly set TRUE (transition only — never re-called for the same PR,
   * since merged_without_review is a one-way flag and a PR cannot merge
   * twice). Always a fresh insert per PR (the dedup index still applies
   * defensively in case of a job replay).
   *
   * @example
   * await service.recordPrMergedWithoutReview(wsId, prId, { authorMembershipId, title });
   */
  async recordPrMergedWithoutReview(
    workspaceId: WorkspaceId,
    prId: PullRequestId,
    pr: { authorMembershipId: string | null; title: string },
  ): Promise<void> {
    const { row, wasInsert } = await this.deps.prAnomalyRepo.upsertAnomaly({
      workspaceId,
      type:        'pr_merged_without_review',
      severity:    'warning',
      subjectType: 'pull_request',
      subjectId:   prId,
      detail: {
        author_membership_id: pr.authorMembershipId,
        title:                pr.title,
      },
    });

    if (wasInsert) {
      try {
        // immediate_alert_types includes pr_merged_without_review by default
        // (migration 0046) — routeExisting/route resolves immediate vs.
        // deferred purely from anomaly_rules, no special-casing needed here.
        await this.deps.anomalyService.routeExisting(row);
      } catch (err) {
        this.deps.logger.error('anomaly.pr_merged_without_review.routing_failed', {
          anomalyId: row.id, error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    this.deps.logger.info('anomaly.pr_merged_without_review.flagged', { workspaceId, prId, wasInsert });
  }

  // ---------------------------------------------------------------------------
  // pr_closed_no_merge — called from Module 2.5 at PR-close transition
  // ---------------------------------------------------------------------------

  /**
   * Called by NormalizationService when a PR transitions to state='closed'
   * (not merged). No-ops if the open-to-close duration is below the
   * 5-day threshold. severity='info' — never routed through §8.5
   * notification (info is log-only); still written to anomalies for the
   * log/Transparency Mode.
   *
   * @example
   * await service.recordPrClosedNoMerge(wsId, prId, { openedAt, closedAt, authorMembershipId, title });
   */
  async recordPrClosedNoMerge(
    workspaceId: WorkspaceId,
    prId: PullRequestId,
    pr: { openedAt: Date; closedAt: Date; authorMembershipId: string | null; title: string },
  ): Promise<void> {
    const openDays = (pr.closedAt.getTime() - pr.openedAt.getTime()) / (1000 * 60 * 60 * 24);
    if (openDays <= PR_CLOSED_NO_MERGE_THRESHOLD_DAYS) return;

    const { row, wasInsert } = await this.deps.prAnomalyRepo.upsertAnomaly({
      workspaceId,
      type:        'pr_closed_no_merge',
      severity:    'info',
      subjectType: 'pull_request',
      subjectId:   prId,
      detail: {
        author_membership_id: pr.authorMembershipId,
        title:                pr.title,
        open_days:            Math.round(openDays * 100) / 100,
      },
    });

    // severity='info' is log-only per §8.5 — never routed, regardless of wasInsert.
    this.deps.logger.info('anomaly.pr_closed_no_merge.flagged', { workspaceId, prId, openDays, wasInsert });
    void row;
  }

  // ---------------------------------------------------------------------------
  // pr_merge_conflict_detected — wired plumbing, no current call site
  // ---------------------------------------------------------------------------

  /**
   * Records a project-level merge-conflict flag (PRD §8.3 — subject_type=
   * 'project', no developer named, no ConsentGuard needed). severity='info'
   * — log-only, never routed through §8.5.
   *
   * NOT CURRENTLY CALLED from anywhere in the ingestion pipeline — GitHub/
   * GitLab push webhooks do not report PR mergeability, and neither
   * mapper (github-event-mapper.ts / gitlab-event-mapper.ts) currently
   * parses a conflict signal. This method is fully functional and ready
   * to wire in once an upstream signal exists (e.g. a future
   * `pull_request.mergeable=false` poll or webhook field).
   *
   * @example
   * await service.recordPrMergeConflict(wsId, projectId, { prId, prTitle });
   */
  async recordPrMergeConflict(
    workspaceId: WorkspaceId,
    projectId: string,
    detail: { prId: string; prTitle: string },
  ): Promise<void> {
    const { row } = await this.deps.prAnomalyRepo.upsertAnomaly({
      workspaceId,
      type:        'pr_merge_conflict_detected',
      severity:    'info',
      subjectType: 'project',
      subjectId:   projectId,
      detail: {
        pr_id:    detail.prId,
        pr_title: detail.prTitle,
      },
    });

    this.deps.logger.info('anomaly.pr_merge_conflict_detected.flagged', { workspaceId, projectId, prId: detail.prId });
    void row; // info severity — never routed (§8.5 log-only)
  }
}
