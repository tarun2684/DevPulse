/**
 * NormalizationService — orchestrates the full Module 2.5 normalization pipeline.
 *
 * This service owns the per-event normalization logic and is called by the
 * normalization.worker.ts BullMQ handler.  It can also be called directly
 * for administrative purposes (e.g. re-processing a raw event).
 *
 * Full normalization pipeline (PRD §2.5):
 *   1. Fetch raw event from raw_events by BIGINT id.
 *   2. Assert payload is source-code-free (§5.7.3 — SEV-1 if violated).
 *   3. Map platform-specific payload → NormalizedEventData via platform mapper.
 *   4. Resolve workspace timezone → compute occurred_at (UTC) + occurred_local_date.
 *   5. Resolve author identity from git_identities (login → email → users.email).
 *      Unresolved authors → upsert unresolved_authors bucket + warn log.
 *   6. Consent check: if author consent_state = 'paused' → DROP event (§4.5.1).
 *   7. For push/force_push: apply ExclusionMatcher per commit:
 *      a. Bot account check — skip bot-authored commits.
 *      b. Path/extension exclusion rules.
 *      c. min_lines threshold.
 *   8. INSERT INTO normalized_events (ON CONFLICT DO NOTHING — idempotent).
 *   9. Branch by event_type → insert into commits/pull_requests/reviews/comments/etc.
 *      For commits: persist issue refs from commit.issue_refs.
 *  10. Force push → insert force_push_events + schedule critical anomaly notification.
 *  11. Return NormalizationResult with outcome and stats.
 *
 * Rules §5.7.3:  isSourceCodeFree() assertion on every raw payload before processing.
 * Rules §4.5.1:  paused consent drops events BEFORE normalized_events insert.
 * Rules §5.4.3:  All external I/O (vault, platform) outside DB transactions.
 * Rules §4.7.1:  No audit entries here — normalization is system-internal.
 *                Admin-visible link operations (linkUnresolvedAuthor) write audit.
 * Rules §13.3:   No PII logged (login/email suppressed in structured logs).
 */

import { DateTime }                       from 'luxon';
import { mapGithubPayload }               from './github-event-mapper.js';
import { mapGitlabPayload }               from './gitlab-event-mapper.js';
import { isSourceCodeFree }               from './payload-stripper.js';
import { ExclusionMatcher }               from '../exclusion-rules/exclusion-rules.matcher.js';
import {
  classifyBranch,
  isProtectedBranch,
  type NormalizedEventData,
  type PushEventData,
  type ForcePushEventData,
  type PrEventData,
  type MrEventData,
  type PrReviewEventData,
  type MrReviewEventData,
  type PrCommentEventData,
  type MrCommentEventData,
  type BranchCreatedEventData,
  type TagCreatedEventData,
  type CommitRecord,
} from './event-types.js';
import { AppError }                       from '../../shared/errors/codes.js';
import type { DatabaseClient, DatabaseTransaction } from '../../shared/db/types.js';
import type { RawEventsRepository }       from './raw-events.repository.js';
import type { NormalizedEventsRepository, MembershipId, NormalizedEventId, CommitId, PullRequestId } from './normalized-events.repository.js';
import type { ExclusionRulesRepository }  from '../exclusion-rules/exclusion-rules.repository.js';
import type { ConsentRepository }         from '../consent/consent.repository.js';
import type { WorkspaceId }               from '../../shared/types/branded.js';
import type { RepositoryId }              from '../repositories/repositories.repository.js';
import type { IntegrationId }             from '../integrations/integrations.repository.js';
import type { AuditRepository }           from '../audit/audit.repository.js';

// ---------------------------------------------------------------------------
// Result type
// ---------------------------------------------------------------------------

export type NormalizationOutcome =
  | 'normalized'          // successfully processed and stored
  | 'duplicate'           // platform_event_id already in normalized_events
  | 'dropped_consent'     // author consent is paused
  | 'dropped_unsupported' // event type not tracked
  | 'dropped_no_commits'  // push event, all commits excluded by rules
  | 'error';              // unexpected failure

export interface NormalizationResult {
  rawEventId:           bigint;
  outcome:              NormalizationOutcome;
  normalizedEventId?:   NormalizedEventId;
  authorMembershipId?:  MembershipId | null;
  commitsInserted:      number;
  commitsExcluded:      number;
  issueRefsInserted:    number;
  errorMessage?:        string;
}

// ---------------------------------------------------------------------------
// Dependencies
// ---------------------------------------------------------------------------

export interface NormalizationServiceDeps {
  rawEventsRepo:       RawEventsRepository;
  normalizedRepo:      NormalizedEventsRepository;
  exclusionRulesRepo:  ExclusionRulesRepository;
  consentRepo:         ConsentRepository;
  auditRepo:           AuditRepository;
  withTransaction:     DatabaseTransaction;
  /**
   * Resolves the IANA timezone for a workspace.
   * Implementation must cache: called once per event, never once per commit.
   */
  getWorkspaceTimezone: (workspaceId: WorkspaceId) => Promise<string>;
  /**
   * Returns the set of lowercase bot account identifiers for a workspace.
   * Cached per-batch.
   */
  getBotIdentifiers:   (workspaceId: WorkspaceId) => Promise<ReadonlySet<string>>;
  /** Stub for Phase 9 — Phase 9 wires the real anomaly consumer. */
  enqueueForcePushAlert: (data: ForcePushAlertData) => Promise<void>;
  /**
   * Module 8.3 pr_complex — called once a PR's review_cycles crosses the
   * 10-cycle threshold (PullRequestAnomalyService.recordPrComplex is itself
   * idempotent/no-op below threshold; this stub crosses the ingestion →
   * anomaly module boundary, mirroring enqueueForcePushAlert, Rules §7.1/§7.2).
   */
  enqueuePrComplexCheck: (data: PrComplexAlertData) => Promise<void>;
  /**
   * Module 8.3 pr_merged_without_review — called when a PR transitions to
   * state='merged' with merged_without_review newly set. Listed in
   * anomaly_rules.immediate_alert_types by default — the anomaly module
   * routes this through §8.5 immediate admin+manager notification.
   */
  enqueuePrMergedWithoutReviewAlert: (data: PrMergedWithoutReviewAlertData) => Promise<void>;
  /**
   * Module 8.3 pr_closed_no_merge — called when a PR transitions to
   * state='closed' (not merged). PullRequestAnomalyService.recordPrClosedNoMerge
   * itself no-ops if the open-to-close duration is below the 5-day threshold.
   */
  enqueuePrClosedNoMergeCheck: (data: PrClosedNoMergeAlertData) => Promise<void>;
  /** Stub for Phase 6 — Phase 6 wires the real AI classification consumer. */
  enqueueClassify:     (commitId: CommitId) => Promise<void>;
  /**
   * Module 8.2 unusual-activity checks — called post-TX for every commit row
   * successfully inserted by #handlePush/#handleForcePush (Rules §5.4.3).
   * Runs all five checks concurrently via Promise.allSettled inside the service.
   * Skipped when membershipId is null (unresolved author).
   */
  enqueueUnusualActivityCheck: (data: UnusualActivityCheckData) => Promise<void>;
  /**
   * Enqueues a metrics.recompute_daily job for the (membership, local-date)
   * pair affected by this event. `membershipId: null` means the actor could
   * not be resolved to a membership — nothing to recompute, callers should
   * skip enqueuing in that case (Module 3.2).
   */
  enqueueMetricsRecompute: (
    workspaceId:       string,
    membershipId:      string | null,
    occurredLocalDate: string,
  ) => Promise<void>;
  logger: {
    info:  (m: string, ctx?: object) => void;
    warn:  (m: string, ctx?: object) => void;
    error: (m: string, ctx?: object) => void;
  };
}

export interface ForcePushAlertData {
  workspaceId:        string;
  repositoryId:       string;
  actorMembershipId:  string | null;
  branchName:         string;
  isProtectedBranch:  boolean;
  occurredAt:         string;
  correlationId?:     string;
}

export interface PrComplexAlertData {
  workspaceId:         string;
  prId:                 string;
  authorMembershipId:   string | null;
  title:                string;
  reviewCycles:         number;
  correlationId?:       string;
}

export interface PrMergedWithoutReviewAlertData {
  workspaceId:         string;
  prId:                 string;
  authorMembershipId:   string | null;
  title:                string;
  correlationId?:       string;
}

export interface PrClosedNoMergeAlertData {
  workspaceId:         string;
  prId:                 string;
  authorMembershipId:   string | null;
  title:                string;
  openedAt:             string;
  closedAt:             string;
  correlationId?:       string;
}
export interface UnusualActivityCheckData {
  workspaceId:       string;
  membershipId:      string;
  commitId:          string;
  sha:               string;
  linesAdded:        number;
  linesRemoved:      number;
  filesDeleted:      number;
  commitHour:        number;
  isForcePush:       boolean;
  isProtectedBranch: boolean;
  branchName:        string;
  isRevert:          boolean;
  committedAt:       string; // ISO
  correlationId?:    string;
}

/** Internal trigger descriptor returned by #dispatchEvent's PR/review handlers, consumed at Step 10 (post-commit, Rules §5.4.3). */
type PrAnomalyTrigger =
  | { kind: 'complex'; prId: string; workspaceId: string; authorMembershipId: string | null; title: string; reviewCycles: number }
  | { kind: 'merged_without_review'; prId: string; workspaceId: string; authorMembershipId: string | null; title: string }
  | { kind: 'closed_no_merge'; prId: string; workspaceId: string; authorMembershipId: string | null; title: string; openedAt: string; closedAt: string };

// ---------------------------------------------------------------------------
// Main service
// ---------------------------------------------------------------------------

export class NormalizationService {
  constructor(private readonly deps: NormalizationServiceDeps) {}

  // ──────────────────────────────────────────────────────────────────────────
  // normalizeRawEvent — full pipeline
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Runs the full normalization pipeline for a single raw_events row.
   * Idempotent — safe to call multiple times for the same rawEventId.
   *
   * @example
   * const result = await service.normalizeRawEvent(847234n, correlationId);
   * if (result.outcome === 'normalized') {
   *   // process result.normalizedEventId, etc.
   * }
   */
  async normalizeRawEvent(
    rawEventId:    bigint,
    correlationId: string = 'unknown',
  ): Promise<NormalizationResult> {
    const { rawEventsRepo, normalizedRepo, exclusionRulesRepo, consentRepo,
            withTransaction, getWorkspaceTimezone, getBotIdentifiers, logger } = this.deps;
    const ctx = { rawEventId: String(rawEventId), correlationId, svc: 'NormalizationService' };

    const baseResult: NormalizationResult = {
      rawEventId,
      outcome:           'error',
      commitsInserted:   0,
      commitsExcluded:   0,
      issueRefsInserted: 0,
    };

    // ── Step 1: Fetch raw event ──────────────────────────────────────────────
    const rawRow = await rawEventsRepo.findById(rawEventId);
    if (!rawRow) {
      logger.warn('normalization: raw event not found', ctx);
      return { ...baseResult, outcome: 'error', errorMessage: 'Raw event not found' };
    }

    const workspaceId   = rawRow.workspace_id;
    const repositoryId  = rawRow.repository_id as RepositoryId | null;
    const integrationId = rawRow.integration_id as IntegrationId;
    const platform      = rawRow.platform;
    const rawPayload    = rawRow.raw_payload;

    // ── Step 2: Source-code assertion (§5.7.3) ───────────────────────────────
    if (!isSourceCodeFree(rawPayload)) {
      // SEV-1 incident — the payload-stripper missed something.
      // Log as error; do NOT insert into normalized_events.
      logger.error('normalization: SEV-1 — payload contains source code content!', {
        ...ctx, workspace_id: workspaceId as string,
      });
      return { ...baseResult, outcome: 'error', errorMessage: 'SEV-1: payload contains source code' };
    }

    // ── Step 3: Map payload to NormalizedEventData ───────────────────────────
    const eventHeader = rawRow.event_header ?? rawRow.event_type;
    let eventData: NormalizedEventData | null;
    if (platform === 'github') {
      eventData = mapGithubPayload(eventHeader, rawPayload);
    } else {
      eventData = mapGitlabPayload(eventHeader, rawPayload);
    }

    if (!eventData) {
      logger.info('normalization: unsupported event type — discarding', {
        ...ctx, event_type: rawRow.event_type,
      });
      return { ...baseResult, outcome: 'dropped_unsupported' };
    }

    // ── Step 4: Timezone → occurred_at, occurred_local_date ─────────────────
    const tz              = await getWorkspaceTimezone(workspaceId);
    const occurredAt      = resolveOccurredAt(eventData);
    const localDt         = DateTime.fromJSDate(occurredAt, { zone: 'UTC' }).setZone(tz);
    const occurredLocalDate = localDt.toISODate()!;

    // ── Step 5: Author identity resolution ──────────────────────────────────
    const authorIdentity  = extractAuthorIdentity(eventData);
    let authorMembershipId: MembershipId | null = null;

    if (authorIdentity && repositoryId) {
      authorMembershipId = await normalizedRepo.findMembershipByIdentity(
        workspaceId, platform, authorIdentity.login, authorIdentity.email,
      );

      if (!authorMembershipId) {
        const rawId = authorIdentity.email ?? (authorIdentity.login || null);
        if (rawId) {
          await normalizedRepo.upsertUnresolvedAuthor({ workspaceId, platform, rawIdentifier: rawId });
          logger.warn('normalization: unresolved author — flagged in bucket', {
            ...ctx, platform,
            // No login/email at info level (§13.3) — only log that there IS one
            has_login: Boolean(authorIdentity.login),
            has_email: Boolean(authorIdentity.email),
          });
        }
      }
    }

    // ── Step 6: Consent check — paused = drop ────────────────────────────────
    if (authorMembershipId) {
      const consentRow = await consentRepo.findByMembershipId(authorMembershipId);
      if (consentRow?.state === 'paused') {
        logger.info('normalization: dropping event — author tracking paused', ctx);
        return { ...baseResult, outcome: 'dropped_consent', authorMembershipId };
      }
    }

    if (!repositoryId) {
      // Org-level event without repository context — cannot normalize further
      logger.info('normalization: org-level event without repo context — discarding', ctx);
      return { ...baseResult, outcome: 'dropped_unsupported' };
    }

    // ── Steps 8–10: All DB writes in one transaction ─────────────────────────
    let commitsInserted   = 0;
    let commitsExcluded   = 0;
    let issueRefsInserted = 0;
    let normalizedEventId: NormalizedEventId | undefined;
    const outcomeState: { value: NormalizationOutcome } = { value: 'normalized' };
    let prAnomalyTrigger: PrAnomalyTrigger | undefined;

    // Load resources needed for commit processing outside TX (§5.4.3)
    const exclusionRules = await exclusionRulesRepo.listEffective(workspaceId, repositoryId as string);
    const matcher        = new ExclusionMatcher(exclusionRules);
    const botIds         = await getBotIdentifiers(workspaceId);

    await withTransaction(async (tx) => {
      // Step 8: Insert normalized_events (idempotent)
      const normalizedEvent = await normalizedRepo.insertNormalizedEvent(
        {
          workspaceId, repositoryId, integrationId,
          authorMembershipId,
          platformEventId:   rawRow.platform_event_id,
          eventType:         eventData!.event_type,
          occurredAt,
          occurredLocalDate,
          rawEventId,
        },
        tx,
      );

      if (!normalizedEvent) {
        outcomeState.value = 'duplicate';
        return;
      }

      normalizedEventId = normalizedEvent.id;

      // Step 9: Event-type-specific dispatch
      const dispatchResult = await this.#dispatchEvent(eventData!, {
        normalizedId:       normalizedEventId,
        workspaceId,
        repositoryId,
        integrationId,
        authorMembershipId,
        occurredAt,
        platform,
        tz,
        matcher,
        botIds,
        tx,
        ctx,
      });

      commitsInserted   = dispatchResult.commitsInserted;
      commitsExcluded   = dispatchResult.commitsExcluded;
      issueRefsInserted = dispatchResult.issueRefsInserted;
      prAnomalyTrigger  = dispatchResult.prAnomalyTrigger;

      // Push with all commits excluded → mark outcome but still record the normalized_events row
      if (
        (eventData!.event_type === 'push' || eventData!.event_type === 'force_push') &&
        (eventData as PushEventData).commits.length > 0 &&
        commitsInserted === 0 &&
        commitsExcluded > 0
      ) {
        outcomeState.value = 'dropped_no_commits';
      }
    });

    // ── Step 10: Post-TX side effects (§5.4.3) ───────────────────────────────
    if (outcomeState.value !== 'duplicate' && normalizedEventId) {
      if (eventData.event_type === 'force_push') {
        // Force push critical anomaly notification stub
        const fp = eventData as ForcePushEventData;
        setImmediate(() => {
          this.deps.enqueueForcePushAlert({
            workspaceId:       workspaceId as string,
            repositoryId:      repositoryId as string,
            actorMembershipId: authorMembershipId as string | null,
            branchName:        fp.branch_name,
            isProtectedBranch: fp.is_protected_branch,
            occurredAt:        occurredAt.toISOString(),
            correlationId,
          }).catch((err: Error) => {
            logger.error('normalization: failed to enqueue force-push alert', { error: err.message, ...ctx });
          });
        });
      }

      // Module 8.3 — PR lifecycle / review-cycle anomaly triggers, fired
      // post-commit (Rules §5.4.3). Exactly one of these fires per event,
      // selected by prAnomalyTrigger.kind set in #handlePrEvent/#handleMrEvent/
      // #handleReview above.
      if (prAnomalyTrigger) {
        const trigger = prAnomalyTrigger;
        setImmediate(() => {
          const onError = (err: Error) => {
            logger.error('normalization: failed to enqueue PR anomaly check', {
              error: err.message, kind: trigger.kind, prId: trigger.prId, ...ctx,
            });
          };

          if (trigger.kind === 'complex') {
            this.deps.enqueuePrComplexCheck({
              workspaceId:        trigger.workspaceId,
              prId:               trigger.prId,
              authorMembershipId: trigger.authorMembershipId,
              title:              trigger.title,
              reviewCycles:       trigger.reviewCycles,
              correlationId,
            }).catch(onError);
          } else if (trigger.kind === 'merged_without_review') {
            this.deps.enqueuePrMergedWithoutReviewAlert({
              workspaceId:        trigger.workspaceId,
              prId:               trigger.prId,
              authorMembershipId: trigger.authorMembershipId,
              title:              trigger.title,
              correlationId,
            }).catch(onError);
          } else {
            this.deps.enqueuePrClosedNoMergeCheck({
              workspaceId:        trigger.workspaceId,
              prId:               trigger.prId,
              authorMembershipId: trigger.authorMembershipId,
              title:              trigger.title,
              openedAt:           trigger.openedAt,
              closedAt:           trigger.closedAt,
              correlationId,
            }).catch(onError);
          }
        });
      }

      // Module 3.2: trigger daily aggregate recompute for the affected
      // (membership, local-date). Skip when the actor could not be resolved
      // — there is no membership row to aggregate against.
      if (authorMembershipId) {
        setImmediate(() => {
          this.deps.enqueueMetricsRecompute(
            workspaceId as string,
            authorMembershipId as string,
            occurredLocalDate,
          ).catch((err: Error) => {
            logger.error('normalization: failed to enqueue metrics recompute', { error: err.message, ...ctx });
          });
        });
      }
    }

    return {
      rawEventId,
      outcome:           outcomeState.value === 'error' ? 'normalized' : outcomeState.value,
      normalizedEventId,
      authorMembershipId,
      commitsInserted,
      commitsExcluded,
      issueRefsInserted,
    };
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Admin operations
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Links an unresolved author identifier to a workspace membership.
   * Removes the unresolved_authors row and writes an audit entry.
   *
   * Called from admin settings UI when an admin clicks "Link to member."
   * Does NOT retroactively re-attribute historical events — that requires a
   * separate backfill job (Phase 4 scope).
   *
   * @example
   * await service.linkUnresolvedAuthor(wsId, 'github', 'alice@example.com', membershipId, actorUserId);
   */
  async linkUnresolvedAuthor(
    workspaceId:   WorkspaceId,
    platform:      'github' | 'gitlab',
    rawIdentifier: string,
    targetMembershipId: MembershipId,
    actorUserId:   string,
  ): Promise<void> {
    const { normalizedRepo, auditRepo, withTransaction } = this.deps;

    await withTransaction(async (tx) => {
      const deleted = await normalizedRepo.linkUnresolvedAuthor(
        workspaceId, platform, rawIdentifier, tx,
      );

      if (!deleted) throw new AppError('UNRESOLVED_AUTHOR_NOT_FOUND');

      // Audit entry for this admin action (§4.7.1 — same TX)
      await auditRepo.insert(
        {
          workspaceId,
          actorUserId:  actorUserId as import('../../shared/types/branded.js').UserId,
          actionType:   'unresolved_author.linked',
          targetType:   'membership',
          targetId:     targetMembershipId,
          priorState:   { platform, raw_identifier: rawIdentifier, status: 'unresolved' },
          newState:     { platform, membership_id: targetMembershipId, status: 'linked' },
          metadata:     { platform, raw_identifier: rawIdentifier },
        },
        tx,
      );
    });
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Private: per-event-type dispatch
  // ──────────────────────────────────────────────────────────────────────────

  async #dispatchEvent(
    eventData: NormalizedEventData,
    dc: DispatchCtx,
  ): Promise<{ commitsInserted: number; commitsExcluded: number; issueRefsInserted: number; prAnomalyTrigger?: PrAnomalyTrigger }> {
    switch (eventData.event_type) {
      case 'push':
        return this.#handlePush(eventData, dc, false);

      case 'force_push':
        return this.#handleForcePush(eventData as ForcePushEventData, dc);

      case 'pr_opened': case 'pr_updated': case 'pr_merged': case 'pr_closed': {
        const prAnomalyTrigger = await this.#handlePrEvent(eventData as PrEventData, dc);
        return { ...ZERO_COUNTS, prAnomalyTrigger };
      }

      case 'mr_opened': case 'mr_updated': case 'mr_merged': case 'mr_closed': {
        const prAnomalyTrigger = await this.#handleMrEvent(eventData as MrEventData, dc);
        return { ...ZERO_COUNTS, prAnomalyTrigger };
      }

      case 'pr_review': {
        const prAnomalyTrigger = await this.#handleReview(
          (eventData as PrReviewEventData).pr_external_id,
          (eventData as PrReviewEventData).external_review_id,
          (eventData as PrReviewEventData).reviewer,
          (eventData as PrReviewEventData).verdict,
          (eventData as PrReviewEventData).submitted_at,
          dc,
        );
        return { ...ZERO_COUNTS, prAnomalyTrigger };
      }

      case 'mr_review': {
        const prAnomalyTrigger = await this.#handleReview(
          (eventData as MrReviewEventData).mr_external_id,
          (eventData as MrReviewEventData).external_review_id,
          (eventData as MrReviewEventData).reviewer,
          (eventData as MrReviewEventData).verdict,
          (eventData as MrReviewEventData).submitted_at,
          dc,
        );
        return { ...ZERO_COUNTS, prAnomalyTrigger };
      }

      case 'pr_comment':
        await this.#handleComment(
          (eventData as PrCommentEventData).pr_external_id,
          (eventData as PrCommentEventData).external_comment_id,
          (eventData as PrCommentEventData).commenter,
          (eventData as PrCommentEventData).comment_type,
          (eventData as PrCommentEventData).commented_at,
          dc,
        );
        return ZERO_COUNTS;

      case 'mr_comment':
        await this.#handleComment(
          (eventData as MrCommentEventData).mr_external_id,
          (eventData as MrCommentEventData).external_comment_id,
          (eventData as MrCommentEventData).commenter,
          (eventData as MrCommentEventData).comment_type,
          (eventData as MrCommentEventData).commented_at,
          dc,
        );
        return ZERO_COUNTS;

      case 'branch_created':
        await this.deps.normalizedRepo.insertBranchEvent({
          normalizedEventId: dc.normalizedId, workspaceId: dc.workspaceId,
          repositoryId: dc.repositoryId, actorMembershipId: dc.authorMembershipId,
          action: 'created', branchName: (eventData as BranchCreatedEventData).branch_name,
          occurredAt: dc.occurredAt,
        }, dc.tx);
        return ZERO_COUNTS;

      case 'branch_deleted':
        await this.deps.normalizedRepo.insertBranchEvent({
          normalizedEventId: dc.normalizedId, workspaceId: dc.workspaceId,
          repositoryId: dc.repositoryId, actorMembershipId: dc.authorMembershipId,
          action: 'deleted', branchName: (eventData as any).branch_name,
          occurredAt: dc.occurredAt,
        }, dc.tx);
        return ZERO_COUNTS;

      case 'tag_created':
        await this.deps.normalizedRepo.insertTagEvent({
          normalizedEventId: dc.normalizedId, workspaceId: dc.workspaceId,
          repositoryId: dc.repositoryId, actorMembershipId: dc.authorMembershipId,
          tagName: (eventData as TagCreatedEventData).tag_name,
          targetSha: (eventData as TagCreatedEventData).target_sha,
          occurredAt: dc.occurredAt,
        }, dc.tx);
        return ZERO_COUNTS;

      default:
        return ZERO_COUNTS;
    }
  }

  // ── Push commit processing ─────────────────────────────────────────────────

  async #handlePush(
    eventData:  PushEventData | ForcePushEventData,
    dc:         DispatchCtx,
    isForcePush: boolean,
  ): Promise<{ commitsInserted: number; commitsExcluded: number; issueRefsInserted: number }> {
    const { normalizedId, workspaceId, repositoryId, occurredAt, tx, matcher, botIds, tz, ctx } = dc;
    const branchTarget = classifyBranch(eventData.branch_name);

    let inserted   = 0;
    let excluded   = 0;
    let issueRefs  = 0;

    for (const commit of eventData.commits) {
      // ── Step 7a: Bot account check ────────────────────────────────────────
      const commitEmail = commit.author.email?.toLowerCase() ?? '';
      const commitLogin = commit.author.login?.toLowerCase() ?? '';
      if (
        (commitEmail && botIds.has(commitEmail)) ||
        (commitLogin && botIds.has(commitLogin))
      ) {
        excluded++;
        continue;
      }

      // ── Step 7b/c: Exclusion rules (path + extension + min_lines) ─────────
      // Build CommitFile array from file_paths — we don't have per-file line
      // counts from push events (no diff stats per-commit in webhook payloads),
      // so we use additions=1/deletions=0 as a dummy when real counts are absent.
      const commitFiles = commit.file_paths.map(p => ({
        filename:  p,
        additions: commit.lines_added > 0 ? 1 : 0,
        deletions: commit.lines_removed > 0 ? 1 : 0,
      }));

      // Only apply exclusion rules when file lists are non-empty
      if (commitFiles.length > 0) {
        const decision = matcher.applyToCommit({ files: commitFiles });
        if (decision.exclude) {
          excluded++;
          this.deps.logger.info('normalization: commit excluded by rules', {
            ...ctx, sha: commit.sha.slice(0, 8), reason: decision.reason,
          });
          continue;
        }
      }

      // ── Resolve commit author (may differ from push actor) ─────────────────
      let commitAuthorId: MembershipId | null = dc.authorMembershipId;
      if (commit.author.email || commit.author.login) {
        commitAuthorId = await this.deps.normalizedRepo.findMembershipByIdentity(
          workspaceId, dc.platform, commit.author.login, commit.author.email,
        );
        if (!commitAuthorId && (commit.author.email || commit.author.login)) {
          const rawId = commit.author.email ?? commit.author.login;
          if (rawId) await this.deps.normalizedRepo.upsertUnresolvedAuthor({ workspaceId, platform: dc.platform, rawIdentifier: rawId });
        }
      }

      // Skip paused per-commit author check
      if (commitAuthorId) {
        const consentRow = await this.deps.consentRepo.findByMembershipId(commitAuthorId);
        if (consentRow?.state === 'paused') {
          excluded++;
          continue;
        }
      }

      // Compute commit-level time fields
      const committedAt = new Date(commit.committed_at);
      const commitLocal = DateTime.fromJSDate(committedAt, { zone: 'UTC' }).setZone(tz);
      const commitHour  = commitLocal.hour;
      const commitDow   = commitLocal.weekday;  // 1=Mon … 7=Sun

      const commitRow = await this.deps.normalizedRepo.insertCommit({
        normalizedEventId:  normalizedId,
        authorMembershipId: commitAuthorId,
        workspaceId, repositoryId,
        sha:            commit.sha,
        messageLength:  commit.message_length,
        linesAdded:     commit.lines_added,
        linesRemoved:   commit.lines_removed,
        filesAdded:     commit.files_added,
        filesModified:  commit.files_modified,
        filesDeleted:   commit.files_deleted,
        filesRenamed:   commit.files_renamed,
        commitHour,
        commitDow,
        branchTarget,
        hasIssueRef:    commit.has_issue_ref,
        isForcePush,
        isRevert:       commit.is_revert,
        committedAt,
      }, tx);

      if (!commitRow) {
        // Duplicate SHA — already stored
        excluded++;
        continue;
      }

      inserted++;

      // ── Persist issue refs extracted by the mapper ─────────────────────────
      for (const ref of commit.issue_refs) {
        await this.deps.normalizedRepo.insertIssueRef({
          commitId:    commitRow.id,
          workspaceId,
          keyword:     ref.keyword,
          rawRef:      ref.raw_ref,
          issueNumber: ref.issue_number,
        }, tx);
        issueRefs++;
      }

      // Enqueue AI classification stub (Phase 6)
      setImmediate(() => this.deps.enqueueClassify(commitRow.id).catch(() => {}));
      // Module 8.2 — unusual activity checks (post-TX via setImmediate, §5.4.3)
      if (commitAuthorId) {
        const uaData: UnusualActivityCheckData = {
          workspaceId:       workspaceId as string,
          membershipId:      commitAuthorId as string,
          commitId:          commitRow.id as string,
          sha:               commit.sha,
          linesAdded:        commit.lines_added,
          linesRemoved:      commit.lines_removed,
          filesDeleted:      commit.files_deleted,
          commitHour,
          isForcePush,
          isProtectedBranch: isForcePush && (eventData as ForcePushEventData).is_protected_branch,
          branchName:        (eventData as PushEventData).branch_name,
          isRevert:          commit.is_revert,
          committedAt:       committedAt.toISOString(),
          correlationId:     dc.ctx && (dc.ctx as { correlationId?: string }).correlationId,
        };
        setImmediate(() => this.deps.enqueueUnusualActivityCheck(uaData).catch(() => {}));
      }
    }

    return { commitsInserted: inserted, commitsExcluded: excluded, issueRefsInserted: issueRefs };
  }

  async #handleForcePush(
    eventData: ForcePushEventData,
    dc:        DispatchCtx,
  ): Promise<{ commitsInserted: number; commitsExcluded: number; issueRefsInserted: number }> {
    const counts = await this.#handlePush(eventData, dc, true);

    await this.deps.normalizedRepo.insertForcePushEvent({
      normalizedEventId:  dc.normalizedId,
      workspaceId:        dc.workspaceId,
      repositoryId:       dc.repositoryId,
      actorMembershipId:  dc.authorMembershipId,
      branchName:         eventData.branch_name,
      isProtectedBranch:  eventData.is_protected_branch,
      shaBefore:          eventData.before_sha,
      shaAfter:           eventData.after_sha,
      occurredAt:         dc.occurredAt,
    }, dc.tx);

    this.deps.logger.warn('normalization: force push recorded', {
      ...dc.ctx,
      branch:       eventData.branch_name,
      is_protected: eventData.is_protected_branch,
    });

    return counts;
  }

  // ── PR/MR handling ─────────────────────────────────────────────────────────

  async #handlePrEvent(eventData: PrEventData, dc: DispatchCtx): Promise<PrAnomalyTrigger | undefined> {
    const pr = await this.deps.normalizedRepo.upsertPullRequest({
      workspaceId:         dc.workspaceId,
      repositoryId:        dc.repositoryId,
      externalId:          eventData.external_id,
      authorMembershipId:  dc.authorMembershipId,
      title:               eventData.title,
      state:               eventData.state,
      linesAdded:          eventData.lines_added,
      linesRemoved:        eventData.lines_removed,
      isDraft:             eventData.is_draft,
      openedAt:            new Date(eventData.opened_at),
      updatedAtPlatform:   eventData.updated_at ? new Date(eventData.updated_at) : null,
      mergedAt:            eventData.merged_at   ? new Date(eventData.merged_at)   : null,
      closedAt:            eventData.closed_at   ? new Date(eventData.closed_at)   : null,
      headBranch:          eventData.head_branch,
      baseBranch:          eventData.base_branch,
      lastNormalizedEventId: dc.normalizedId,
    }, dc.tx);

    return this.#detectPrLifecycleAnomaly(eventData.event_type === 'pr_merged', eventData.event_type === 'pr_closed', pr, dc.tx);
  }

  async #handleMrEvent(eventData: MrEventData, dc: DispatchCtx): Promise<PrAnomalyTrigger | undefined> {
    const state: 'open' | 'merged' | 'closed' =
      eventData.state === 'merged' ? 'merged' :
      eventData.state === 'closed' ? 'closed' : 'open';

    const pr = await this.deps.normalizedRepo.upsertPullRequest({
      workspaceId:         dc.workspaceId,
      repositoryId:        dc.repositoryId,
      externalId:          eventData.external_id,
      authorMembershipId:  dc.authorMembershipId,
      title:               eventData.title,
      state,
      linesAdded:          eventData.lines_added,
      linesRemoved:        eventData.lines_removed,
      isDraft:             eventData.is_draft,
      openedAt:            new Date(eventData.opened_at),
      updatedAtPlatform:   eventData.updated_at ? new Date(eventData.updated_at) : null,
      mergedAt:            eventData.merged_at   ? new Date(eventData.merged_at)   : null,
      closedAt:            eventData.closed_at   ? new Date(eventData.closed_at)   : null,
      headBranch:          eventData.head_branch,
      baseBranch:          eventData.base_branch,
      lastNormalizedEventId: dc.normalizedId,
    }, dc.tx);

    return this.#detectPrLifecycleAnomaly(eventData.event_type === 'mr_merged', eventData.event_type === 'mr_closed', pr, dc.tx);
  }

  /**
   * Module 8.3 — detects the two lifecycle-transition PR anomalies
   * (pr_merged_without_review, pr_closed_no_merge) immediately after the
   * upsertPullRequest call that applied the transition. Returns a trigger
   * descriptor consumed at Step 10 (post-commit, Rules §5.4.3) rather than
   * calling PullRequestAnomalyService directly here — ingestion must not
   * import the anomaly module's repositories/services (Rules §7.1/§7.2);
   * the trigger crosses the module boundary via the
   * enqueuePrMergedWithoutReviewAlert/enqueuePrClosedNoMergeCheck deps
   * callbacks instead, mirroring the existing enqueueForcePushAlert stub
   * pattern.
   */
  async #detectPrLifecycleAnomaly(
    isMergeEvent: boolean,
    isCloseEvent: boolean,
    pr: import('./normalized-events.repository.js').PullRequestRow,
    tx: DatabaseClient,
  ): Promise<PrAnomalyTrigger | undefined> {
    if (isMergeEvent && !pr.was_reviewed) {
      await this.deps.normalizedRepo.markMergedWithoutReview(pr.id, tx);
      return {
        kind:               'merged_without_review',
        prId:                pr.id as string,
        workspaceId:         pr.workspace_id as string,
        authorMembershipId:  pr.author_membership_id as string | null,
        title:               pr.title,
      };
    }

    if (isCloseEvent && pr.state === 'closed' && pr.closed_at) {
      return {
        kind:               'closed_no_merge',
        prId:                pr.id as string,
        workspaceId:         pr.workspace_id as string,
        authorMembershipId:  pr.author_membership_id as string | null,
        title:               pr.title,
        openedAt:            pr.opened_at.toISOString(),
        closedAt:            pr.closed_at.toISOString(),
      };
    }

    return undefined;
  }

  // ── Review handling ────────────────────────────────────────────────────────

  async #handleReview(
    prExternalId:     string,
    externalReviewId: string | null,
    reviewer:         { login: string; email: string | null },
    verdict:          import('./event-types.js').ReviewVerdict,
    submittedAtStr:   string,
    dc:               DispatchCtx,
  ): Promise<PrAnomalyTrigger | undefined> {
    const pr = await this.deps.normalizedRepo.findPrByExternalId(dc.repositoryId, prExternalId);
    if (!pr) return undefined;

    const reviewerMembershipId = await this.deps.normalizedRepo.findMembershipByIdentity(
      dc.workspaceId, dc.platform, reviewer.login, reviewer.email,
    );

    await this.deps.normalizedRepo.insertPrReview({
      prId:                pr.id,
      workspaceId:         dc.workspaceId,
      normalizedEventId:   dc.normalizedId,
      reviewerMembershipId,
      externalReviewId,
      verdict,
      submittedAt:         new Date(submittedAtStr),
    }, dc.tx);

    const updatedPr = await this.deps.normalizedRepo.recordReviewOnPr(pr.id, dc.tx);

    // Module 8.3 pr_complex — flag once the review-cycle count crosses the
    // 10-cycle threshold. PullRequestAnomalyService.recordPrComplex itself
    // is a no-op below the threshold, so this trigger can fire on every
    // review past 10 without duplicate anomaly rows (DB-level dedup,
    // migration 0049) — but we still only bother enqueuing once we're at
    // or past the threshold, to avoid needless cross-module calls for the
    // common case of PRs with few review cycles.
    if (updatedPr.review_cycles >= 10) {
      return {
        kind:               'complex',
        prId:                updatedPr.id as string,
        workspaceId:         updatedPr.workspace_id as string,
        authorMembershipId:  updatedPr.author_membership_id as string | null,
        title:               updatedPr.title,
        reviewCycles:        updatedPr.review_cycles,
      };
    }
    return undefined;
  }

  // ── Comment handling ───────────────────────────────────────────────────────

  async #handleComment(
    prExternalId:      string,
    externalCommentId: string,
    commenter:         { login: string; email: string | null },
    commentType:       import('./event-types.js').CommentType,
    commentedAtStr:    string,
    dc:                DispatchCtx,
  ): Promise<void> {
    const pr = await this.deps.normalizedRepo.findPrByExternalId(dc.repositoryId, prExternalId);
    if (!pr) return;

    const commenterMembershipId = await this.deps.normalizedRepo.findMembershipByIdentity(
      dc.workspaceId, dc.platform, commenter.login, commenter.email,
    );

    await this.deps.normalizedRepo.insertPrComment({
      prId:                  pr.id,
      workspaceId:           dc.workspaceId,
      normalizedEventId:     dc.normalizedId,
      commenterMembershipId,
      externalCommentId,
      commentType,
      commentedAt:           new Date(commentedAtStr),
    }, dc.tx);
  }
}

// ---------------------------------------------------------------------------
// Internal types
// ---------------------------------------------------------------------------

interface DispatchCtx {
  normalizedId:       NormalizedEventId;
  workspaceId:        WorkspaceId;
  repositoryId:       RepositoryId;
  integrationId:      IntegrationId;
  authorMembershipId: MembershipId | null;
  occurredAt:         Date;
  platform:           'github' | 'gitlab';
  tz:                 string;
  matcher:            ExclusionMatcher;
  botIds:             ReadonlySet<string>;
  tx:                 DatabaseClient;
  ctx:                object;
}

const ZERO_COUNTS = { commitsInserted: 0, commitsExcluded: 0, issueRefsInserted: 0 };

// ---------------------------------------------------------------------------
// Helpers (moved out of worker into service)
// ---------------------------------------------------------------------------

function extractAuthorIdentity(
  eventData: NormalizedEventData,
): { login: string; email: string | null } | null {
  switch (eventData.event_type) {
    case 'push': case 'force_push':
      return { login: (eventData as PushEventData).pusher.login, email: (eventData as PushEventData).pusher.email };
    case 'pr_opened': case 'pr_updated': case 'pr_merged': case 'pr_closed':
      return { login: (eventData as PrEventData).author.login, email: (eventData as PrEventData).author.email };
    case 'mr_opened': case 'mr_updated': case 'mr_merged': case 'mr_closed':
      return { login: (eventData as MrEventData).author.login, email: (eventData as MrEventData).author.email };
    case 'pr_review':
      return { login: (eventData as PrReviewEventData).reviewer.login, email: (eventData as PrReviewEventData).reviewer.email };
    case 'mr_review':
      return { login: (eventData as MrReviewEventData).reviewer.login, email: (eventData as MrReviewEventData).reviewer.email };
    case 'pr_comment':
      return { login: (eventData as PrCommentEventData).commenter.login, email: (eventData as PrCommentEventData).commenter.email };
    case 'mr_comment':
      return { login: (eventData as MrCommentEventData).commenter.login, email: (eventData as MrCommentEventData).commenter.email };
    case 'branch_created': case 'branch_deleted':
      return { login: (eventData as BranchCreatedEventData).actor.login, email: (eventData as BranchCreatedEventData).actor.email };
    case 'tag_created':
      return { login: (eventData as TagCreatedEventData).actor.login, email: (eventData as TagCreatedEventData).actor.email };
    default: return null;
  }
}

function resolveOccurredAt(eventData: NormalizedEventData): Date {
  switch (eventData.event_type) {
    case 'push': case 'force_push': {
      const last = (eventData as PushEventData).commits.at(-1);
      return last ? new Date(last.committed_at) : new Date();
    }
    case 'pr_opened': case 'pr_updated': case 'pr_merged': case 'pr_closed':
      return new Date((eventData as PrEventData).opened_at);
    case 'mr_opened': case 'mr_updated': case 'mr_merged': case 'mr_closed':
      return new Date((eventData as MrEventData).opened_at);
    case 'pr_review':  return new Date((eventData as PrReviewEventData).submitted_at);
    case 'mr_review':  return new Date((eventData as MrReviewEventData).submitted_at);
    case 'pr_comment': return new Date((eventData as PrCommentEventData).commented_at);
    case 'mr_comment': return new Date((eventData as MrCommentEventData).commented_at);
    case 'branch_created': case 'branch_deleted':
      return new Date((eventData as BranchCreatedEventData).occurred_at);
    case 'tag_created': return new Date((eventData as TagCreatedEventData).occurred_at);
    default: return new Date();
  }
}
