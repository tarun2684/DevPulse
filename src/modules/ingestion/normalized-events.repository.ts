/**
 * NormalizedEventsRepository — writes to and reads from the normalized event
 * storage layer introduced in migration 0013.
 *
 * Tables owned by this repository:
 *   normalized_events    — canonical event record, one row per platform event
 *   commits              — commit metadata extracted from push/force_push
 *   commit_issue_refs    — structured issue references from commit messages
 *   pull_requests        — PR / MR lifecycle rows (upserted on state change)
 *   pr_reviews           — review submissions
 *   pr_comments          — PR/MR comments
 *   branch_events        — branch created / deleted
 *   tag_events           — tag created
 *   force_push_events    — force push audit table (separate from commits)
 *   unresolved_authors   — authors not yet mapped to a membership
 *
 * Rules §7.8: No business logic — only DB↔domain mapping.
 * Rules §4.2: Consent enforcement is the caller's responsibility.
 *             These repositories do NOT enforce consent — the service layer does.
 * Rules §5.2.7: N+1 queries avoided — use the batch insert helpers.
 */

import type { DatabaseClient } from '../../shared/db/types.js';
import type { WorkspaceId }    from '../../shared/types/branded.js';
import type { RepositoryId }   from '../repositories/repositories.repository.js';
import type { IntegrationId }  from '../integrations/integrations.repository.js';
import type { InternalEventType, BranchTarget, ReviewVerdict, CommentType, IssueRefKeyword } from './event-types.js';

// ---------------------------------------------------------------------------
// Branded IDs
// ---------------------------------------------------------------------------

export type NormalizedEventId = string & { readonly __brand: 'NormalizedEventId' };
export type CommitId          = string & { readonly __brand: 'CommitId' };
export type PullRequestId     = string & { readonly __brand: 'PullRequestId' };
export type MembershipId      = string & { readonly __brand: 'MembershipId' };

// ---------------------------------------------------------------------------
// Row shapes
// ---------------------------------------------------------------------------

export interface NormalizedEventRow {
  id:                    NormalizedEventId;
  workspace_id:          WorkspaceId;
  repository_id:         RepositoryId;
  integration_id:        IntegrationId;
  author_membership_id:  MembershipId | null;
  platform_event_id:     string;
  event_type:            InternalEventType;
  occurred_at:           Date;
  occurred_local_date:   string;    // DATE as 'YYYY-MM-DD'
  raw_event_id:          bigint;
  created_at:            Date;
}

export interface CommitRow {
  id:                    CommitId;
  normalized_event_id:   NormalizedEventId;
  author_membership_id:  MembershipId | null;
  workspace_id:          WorkspaceId;
  repository_id:         RepositoryId;
  sha:                   string;
  message_length:        number;
  lines_added:           number;
  lines_removed:         number;
  net_lines_changed:     number;
  files_added:           number;
  files_modified:        number;
  files_deleted:         number;
  files_renamed:         number;
  commit_hour:           number;
  commit_dow:            number;
  branch_target:         BranchTarget;
  intent_tag:            string | null;
  intent_confidence:     number | null;
  intent_low_confidence: boolean;
  has_issue_ref:         boolean;
  is_force_push:         boolean;
  is_revert:             boolean;
  committed_at:          Date;
  created_at:            Date;
}

export interface PullRequestRow {
  id:                      PullRequestId;
  workspace_id:            WorkspaceId;
  repository_id:           RepositoryId;
  external_id:             string;
  author_membership_id:    MembershipId | null;
  title:                   string;
  state:                   'open' | 'merged' | 'closed';
  lines_added:             number;
  lines_removed:           number;
  is_draft:                boolean;
  opened_at:               Date;
  updated_at_platform:     Date | null;
  merged_at:               Date | null;
  closed_at:               Date | null;
  cycle_time_seconds:      number | null;
  review_cycles:           number;
  was_reviewed:            boolean;
  merged_without_review:   boolean;
  head_branch:             string | null;
  base_branch:             string | null;
  last_normalized_event_id: NormalizedEventId | null;
  created_at:              Date;
  updated_at:              Date;
}

// ---------------------------------------------------------------------------
// Insert normalized_events (idempotent)
// ---------------------------------------------------------------------------

export interface InsertNormalizedEventInput {
  workspaceId:         WorkspaceId;
  repositoryId:        RepositoryId;
  integrationId:       IntegrationId;
  authorMembershipId:  MembershipId | null;
  platformEventId:     string;
  eventType:           InternalEventType;
  occurredAt:          Date;
  occurredLocalDate:   string;     // 'YYYY-MM-DD'
  rawEventId:          bigint;
}

// ---------------------------------------------------------------------------
// Input types (top-level so they can be imported by the worker)
// ---------------------------------------------------------------------------

export interface InsertCommitInput {
  normalizedEventId:   NormalizedEventId;
  authorMembershipId:  MembershipId | null;
  workspaceId:         WorkspaceId;
  repositoryId:        RepositoryId;
  sha:                 string;
  messageLength:       number;
  linesAdded:          number;
  linesRemoved:        number;
  filesAdded:          number;
  filesModified:       number;
  filesDeleted:        number;
  filesRenamed:        number;
  commitHour:          number;
  commitDow:           number;
  branchTarget:        BranchTarget;
  hasIssueRef:         boolean;
  isForcePush:         boolean;
  isRevert:            boolean;
  committedAt:         Date;
}

export interface InsertIssueRefInput {
  commitId:     CommitId;
  workspaceId:  WorkspaceId;
  keyword:      IssueRefKeyword;
  rawRef:       string;
  issueNumber:  number | null;
}

export interface UpsertPullRequestInput {
  workspaceId:         WorkspaceId;
  repositoryId:        RepositoryId;
  externalId:          string;
  authorMembershipId:  MembershipId | null;
  title:               string;
  state:               'open' | 'merged' | 'closed';
  linesAdded:          number;
  linesRemoved:        number;
  isDraft:             boolean;
  openedAt:            Date;
  updatedAtPlatform:   Date | null;
  mergedAt:            Date | null;
  closedAt:            Date | null;
  headBranch:          string | null;
  baseBranch:          string | null;
  lastNormalizedEventId: NormalizedEventId | null;
}

export interface InsertPrReviewInput {
  prId:               PullRequestId;
  workspaceId:        WorkspaceId;
  normalizedEventId:  NormalizedEventId | null;
  reviewerMembershipId: MembershipId | null;
  externalReviewId:   string | null;
  verdict:            ReviewVerdict;
  submittedAt:        Date;
}

export interface InsertPrCommentInput {
  prId:                  PullRequestId;
  workspaceId:           WorkspaceId;
  normalizedEventId:     NormalizedEventId | null;
  commenterMembershipId: MembershipId | null;
  externalCommentId:     string | null;
  commentType:           CommentType;
  commentedAt:           Date;
}

// ---------------------------------------------------------------------------

export class NormalizedEventsRepository {
  constructor(private readonly db: DatabaseClient) {}

  /**
   * Inserts a normalized event row.
   * ON CONFLICT DO NOTHING makes this idempotent — replayed deliveries are no-ops.
   * Returns the existing row when there is a conflict.
   *
   * @example
   * const event = await repo.insertNormalizedEvent(input, tx);
   * // event.id can be used as foreign key for commits, PR records, etc.
   */
  async insertNormalizedEvent(
    input: InsertNormalizedEventInput,
    tx:    DatabaseClient,
  ): Promise<NormalizedEventRow | null> {
    const { rows } = await tx.query<Omit<NormalizedEventRow, 'raw_event_id'> & { raw_event_id: string }>(
      `INSERT INTO normalized_events
         (workspace_id, repository_id, integration_id, author_membership_id,
          platform_event_id, event_type, occurred_at, occurred_local_date, raw_event_id)
       VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::text,$6::text,
               $7::timestamptz,$8::date,$9::bigint)
       ON CONFLICT (repository_id, platform_event_id) DO NOTHING
       RETURNING id, workspace_id, repository_id, integration_id, author_membership_id,
                 platform_event_id, event_type, occurred_at, occurred_local_date,
                 raw_event_id::text, created_at`,
      [
        input.workspaceId, input.repositoryId, input.integrationId,
        input.authorMembershipId, input.platformEventId, input.eventType,
        input.occurredAt, input.occurredLocalDate, input.rawEventId,
      ],
    );

    if (!rows[0]) {
      // Conflict — fetch existing row for downstream use
      return this.findByDeliveryId(input.repositoryId, input.platformEventId);
    }
    return { ...rows[0], raw_event_id: BigInt(rows[0].raw_event_id) };
  }

  async findByDeliveryId(
    repositoryId:    RepositoryId,
    platformEventId: string,
    client:          DatabaseClient = this.db,
  ): Promise<NormalizedEventRow | null> {
    const { rows } = await client.query<Omit<NormalizedEventRow, 'raw_event_id'> & { raw_event_id: string }>(
      `SELECT id, workspace_id, repository_id, integration_id, author_membership_id,
              platform_event_id, event_type, occurred_at, occurred_local_date,
              raw_event_id::text, created_at
       FROM normalized_events
       WHERE repository_id = $1::uuid AND platform_event_id = $2::text
       LIMIT 1`,
      [repositoryId, platformEventId],
    );
    if (!rows[0]) return null;
    return { ...rows[0], raw_event_id: BigInt(rows[0].raw_event_id) };
  }

  // ---------------------------------------------------------------------------
  // Commits
  // ---------------------------------------------------------------------------

  /**
   * Inserts a commit row.
   * ON CONFLICT (repository_id, sha) DO NOTHING — SHA is globally unique within a repo.
   * Returns null on conflict (existing commit is authoritative).
   */
  async insertCommit(
    input: InsertCommitInput,
    tx:    DatabaseClient,
  ): Promise<CommitRow | null> {
    const { rows } = await tx.query<CommitRow>(
      `INSERT INTO commits
         (normalized_event_id, author_membership_id, workspace_id, repository_id,
          sha, message_length, lines_added, lines_removed,
          files_added, files_modified, files_deleted, files_renamed,
          commit_hour, commit_dow, branch_target,
          has_issue_ref, is_force_push, is_revert, committed_at)
       VALUES
         ($1::uuid,$2::uuid,$3::uuid,$4::uuid,
          $5::text,$6::smallint,$7::integer,$8::integer,
          $9::smallint,$10::smallint,$11::smallint,$12::smallint,
          $13::smallint,$14::smallint,$15::text,
          $16::boolean,$17::boolean,$18::boolean,$19::timestamptz)
       ON CONFLICT (repository_id, sha) DO NOTHING
       RETURNING id, normalized_event_id, author_membership_id, workspace_id, repository_id,
                 sha, message_length, lines_added, lines_removed, net_lines_changed,
                 files_added, files_modified, files_deleted, files_renamed,
                 commit_hour, commit_dow, branch_target,
                 intent_tag, intent_confidence, intent_low_confidence,
                 has_issue_ref, is_force_push, is_revert, committed_at, created_at`,
      [
        input.normalizedEventId, input.authorMembershipId, input.workspaceId, input.repositoryId,
        input.sha, input.messageLength, input.linesAdded, input.linesRemoved,
        input.filesAdded, input.filesModified, input.filesDeleted, input.filesRenamed,
        input.commitHour, input.commitDow, input.branchTarget,
        input.hasIssueRef, input.isForcePush, input.isRevert, input.committedAt,
      ],
    );
    return rows[0] ?? null;
  }

  // ---------------------------------------------------------------------------
  // Commit-level metrics listing (PRD §3.1) — individual data, consent-gated
  // by the caller via ConsentGuard before this is invoked.
  // ---------------------------------------------------------------------------

  /**
   * Lists commit-level metric rows for one membership, newest first.
   * Cursor-paginated on `id` (UUID, not time-ordered) — callers sort by
   * committed_at and use the last row's committed_at + id as the cursor pair
   * to remain stable under same-timestamp ties.
   *
   * @example
   * const rows = await repo.listCommitsForMembership(wsId, membershipId, {
   *   repositoryId: undefined, fromDate: '2026-06-01', toDate: '2026-06-07',
   *   cursorCommittedAt: undefined, cursorId: undefined, pageSize: 21,
   * });
   */
  async listCommitsForMembership(
    workspaceId:  WorkspaceId,
    membershipId: MembershipId,
    filters: {
      repositoryId?:       RepositoryId;
      fromDate?:           string;  // 'YYYY-MM-DD'
      toDate?:             string;  // 'YYYY-MM-DD'
      cursorCommittedAt?:  Date;
      cursorId?:           CommitId;
      pageSize:            number;
    },
    client: DatabaseClient = this.db,
  ): Promise<CommitRow[]> {
    const { rows } = await client.query<CommitRow>(
      `SELECT id, normalized_event_id, author_membership_id, workspace_id, repository_id,
              sha, message_length, lines_added, lines_removed, net_lines_changed,
              files_added, files_modified, files_deleted, files_renamed,
              commit_hour, commit_dow, branch_target,
              intent_tag, intent_confidence, intent_low_confidence,
              has_issue_ref, is_force_push, is_revert, committed_at, created_at
       FROM commits
       WHERE workspace_id           = $1::uuid
         AND author_membership_id   = $2::uuid
         AND ($3::uuid IS NULL      OR repository_id = $3::uuid)
         AND ($4::date IS NULL      OR committed_at >= $4::date)
         AND ($5::date IS NULL      OR committed_at <  ($5::date + INTERVAL '1 day'))
         AND ($6::timestamptz IS NULL OR $7::uuid IS NULL
              OR (committed_at, id) < ($6::timestamptz, $7::uuid))
       ORDER BY committed_at DESC, id DESC
       LIMIT LEAST($8::integer, 100)`,
      [
        workspaceId,
        membershipId,
        filters.repositoryId      ?? null,
        filters.fromDate          ?? null,
        filters.toDate            ?? null,
        filters.cursorCommittedAt ?? null,
        filters.cursorId          ?? null,
        filters.pageSize,
      ],
    );
    return rows;
  }

  /**
   * Aggregate-only summary for a membership — used when ConsentGuard returns
   * 'aggregate_only' (Rules §4.3: combined metrics only, no per-commit rows,
   * no name). Same filters as listCommitsForMembership minus pagination.
   *
   * @example
   * const { commitCount, netLinesChanged } =
   *   await repo.summarizeCommitsForMembership(wsId, membershipId, { fromDate: '2026-06-01' });
   */
  async summarizeCommitsForMembership(
    workspaceId:  WorkspaceId,
    membershipId: MembershipId,
    filters: { repositoryId?: RepositoryId; fromDate?: string; toDate?: string },
    client: DatabaseClient = this.db,
  ): Promise<{ commitCount: number; netLinesChanged: number }> {
    const { rows } = await client.query<{ commit_count: string; net_lines_changed: string | null }>(
      `SELECT COUNT(*)::text AS commit_count,
              COALESCE(SUM(net_lines_changed), 0)::text AS net_lines_changed
       FROM commits
       WHERE workspace_id         = $1::uuid
         AND author_membership_id = $2::uuid
         AND ($3::uuid IS NULL    OR repository_id = $3::uuid)
         AND ($4::date IS NULL    OR committed_at >= $4::date)
         AND ($5::date IS NULL    OR committed_at <  ($5::date + INTERVAL '1 day'))`,
      [
        workspaceId,
        membershipId,
        filters.repositoryId ?? null,
        filters.fromDate     ?? null,
        filters.toDate       ?? null,
      ],
    );
    const row = rows[0];
    return {
      commitCount:     row ? Number(row.commit_count) : 0,
      netLinesChanged: row ? Number(row.net_lines_changed) : 0,
    };
  }

  // ---------------------------------------------------------------------------
  // Commit issue refs
  // ---------------------------------------------------------------------------

  async insertIssueRef(input: InsertIssueRefInput, tx: DatabaseClient): Promise<void> {
    await tx.query(
      `INSERT INTO commit_issue_refs (commit_id, workspace_id, keyword, raw_ref, issue_number)
       VALUES ($1::uuid,$2::uuid,$3::text,$4::text,$5::integer)
       ON CONFLICT DO NOTHING`,
      [input.commitId, input.workspaceId, input.keyword, input.rawRef, input.issueNumber],
    );
  }

  // ---------------------------------------------------------------------------
  // Pull requests (upsert — idempotent on state updates)
  // ---------------------------------------------------------------------------

  async upsertPullRequest(
    input: UpsertPullRequestInput,
    tx:    DatabaseClient,
  ): Promise<PullRequestRow> {
    const cycleSeconds = input.mergedAt && input.openedAt
      ? Math.max(0, Math.floor((input.mergedAt.getTime() - input.openedAt.getTime()) / 1000))
      : null;

    const { rows } = await tx.query<PullRequestRow>(
      `INSERT INTO pull_requests
         (workspace_id, repository_id, external_id, author_membership_id,
          title, state, lines_added, lines_removed, is_draft,
          opened_at, updated_at_platform, merged_at, closed_at,
          cycle_time_seconds, head_branch, base_branch, last_normalized_event_id)
       VALUES
         ($1::uuid,$2::uuid,$3::text,$4::uuid,
          $5::text,$6::text,$7::integer,$8::integer,$9::boolean,
          $10::timestamptz,$11::timestamptz,$12::timestamptz,$13::timestamptz,
          $14::integer,$15::text,$16::text,$17::uuid)
       ON CONFLICT (repository_id, external_id) DO UPDATE
         SET state                   = EXCLUDED.state,
             title                   = EXCLUDED.title,
             lines_added             = EXCLUDED.lines_added,
             lines_removed           = EXCLUDED.lines_removed,
             is_draft                = EXCLUDED.is_draft,
             updated_at_platform     = EXCLUDED.updated_at_platform,
             merged_at               = COALESCE(EXCLUDED.merged_at, pull_requests.merged_at),
             closed_at               = COALESCE(EXCLUDED.closed_at, pull_requests.closed_at),
             cycle_time_seconds      = COALESCE(EXCLUDED.cycle_time_seconds, pull_requests.cycle_time_seconds),
             head_branch             = COALESCE(EXCLUDED.head_branch, pull_requests.head_branch),
             base_branch             = COALESCE(EXCLUDED.base_branch, pull_requests.base_branch),
             last_normalized_event_id = EXCLUDED.last_normalized_event_id,
             updated_at              = now()
       RETURNING id, workspace_id, repository_id, external_id, author_membership_id,
                 title, state, lines_added, lines_removed, is_draft,
                 opened_at, updated_at_platform, merged_at, closed_at,
                 cycle_time_seconds, review_cycles, was_reviewed, merged_without_review,
                 head_branch, base_branch, last_normalized_event_id, created_at, updated_at`,
      [
        input.workspaceId, input.repositoryId, input.externalId, input.authorMembershipId,
        input.title, input.state, input.linesAdded, input.linesRemoved, input.isDraft,
        input.openedAt, input.updatedAtPlatform, input.mergedAt, input.closedAt,
        cycleSeconds, input.headBranch, input.baseBranch, input.lastNormalizedEventId,
      ],
    );
    const row = rows[0];
    if (!row) throw new Error('upsert_pull_request returned no rows');
    return row;
  }

  /**
   * Finds a PR by external ID within a repository.
   * Used to update review/comment counts.
   */
  async findPrByExternalId(
    repositoryId: RepositoryId,
    externalId:   string,
    client:       DatabaseClient = this.db,
  ): Promise<PullRequestRow | null> {
    const { rows } = await client.query<PullRequestRow>(
      `SELECT id, workspace_id, repository_id, external_id, author_membership_id,
              title, state, lines_added, lines_removed, is_draft,
              opened_at, updated_at_platform, merged_at, closed_at,
              cycle_time_seconds, review_cycles, was_reviewed, merged_without_review,
              head_branch, base_branch, last_normalized_event_id, created_at, updated_at
       FROM pull_requests
       WHERE repository_id = $1::uuid AND external_id = $2::text
       LIMIT 1`,
      [repositoryId, externalId],
    );
    return rows[0] ?? null;
  }

  /**
   * Increments review_cycles and sets was_reviewed = true. Returns the
   * updated row (Module 8.3 pr_complex detection reads the post-increment
   * review_cycles off this return value to decide whether the 10-cycle
   * threshold was just crossed, without a second round-trip).
   */
  async recordReviewOnPr(prId: PullRequestId, tx: DatabaseClient): Promise<PullRequestRow> {
    const { rows } = await tx.query<PullRequestRow>(
      `UPDATE pull_requests
       SET review_cycles = review_cycles + 1,
           was_reviewed  = TRUE,
           updated_at    = now()
       WHERE id = $1::uuid
       RETURNING id, workspace_id, repository_id, external_id, author_membership_id,
                 title, state, lines_added, lines_removed, is_draft,
                 opened_at, updated_at_platform, merged_at, closed_at,
                 cycle_time_seconds, review_cycles, was_reviewed, merged_without_review,
                 head_branch, base_branch, last_normalized_event_id, created_at, updated_at`,
      [prId],
    );
    const row = rows[0];
    if (!row) throw new Error('record_review_on_pr returned no rows — invariant violation (pr_id not found)');
    return row;
  }

  /** Marks merged_without_review on a PR that was merged with 0 reviews. */
  async markMergedWithoutReview(prId: PullRequestId, tx: DatabaseClient): Promise<void> {
    await tx.query(
      `UPDATE pull_requests
       SET merged_without_review = TRUE,
           updated_at            = now()
       WHERE id = $1::uuid AND was_reviewed = FALSE`,
      [prId],
    );
  }

  // ---------------------------------------------------------------------------
  // PR reviews
  // ---------------------------------------------------------------------------

  async insertPrReview(input: InsertPrReviewInput, tx: DatabaseClient): Promise<void> {
    await tx.query(
      `INSERT INTO pr_reviews
         (pr_id, workspace_id, normalized_event_id, reviewer_membership_id,
          external_review_id, verdict, submitted_at)
       VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::text,$6::text,$7::timestamptz)
       ON CONFLICT (pr_id, external_review_id) WHERE external_review_id IS NOT NULL
       DO NOTHING`,
      [
        input.prId, input.workspaceId, input.normalizedEventId, input.reviewerMembershipId,
        input.externalReviewId, input.verdict, input.submittedAt,
      ],
    );
  }

  // ---------------------------------------------------------------------------
  // PR comments
  // ---------------------------------------------------------------------------

  async insertPrComment(input: InsertPrCommentInput, tx: DatabaseClient): Promise<void> {
    await tx.query(
      `INSERT INTO pr_comments
         (pr_id, workspace_id, normalized_event_id, commenter_membership_id,
          external_comment_id, comment_type, commented_at)
       VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::text,$6::text,$7::timestamptz)
       ON CONFLICT (pr_id, external_comment_id) WHERE external_comment_id IS NOT NULL
       DO NOTHING`,
      [
        input.prId, input.workspaceId, input.normalizedEventId, input.commenterMembershipId,
        input.externalCommentId, input.commentType, input.commentedAt,
      ],
    );
  }

  // ---------------------------------------------------------------------------
  // Branch events
  // ---------------------------------------------------------------------------

  async insertBranchEvent(
    input: {
      normalizedEventId:  NormalizedEventId;
      workspaceId:        WorkspaceId;
      repositoryId:       RepositoryId;
      actorMembershipId:  MembershipId | null;
      action:             'created' | 'deleted';
      branchName:         string;
      occurredAt:         Date;
    },
    tx: DatabaseClient,
  ): Promise<void> {
    await tx.query(
      `INSERT INTO branch_events
         (normalized_event_id, workspace_id, repository_id, actor_membership_id,
          action, branch_name, occurred_at)
       VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::text,$6::text,$7::timestamptz)`,
      [
        input.normalizedEventId, input.workspaceId, input.repositoryId,
        input.actorMembershipId, input.action, input.branchName, input.occurredAt,
      ],
    );
  }

  // ---------------------------------------------------------------------------
  // Tag events
  // ---------------------------------------------------------------------------

  async insertTagEvent(
    input: {
      normalizedEventId:  NormalizedEventId;
      workspaceId:        WorkspaceId;
      repositoryId:       RepositoryId;
      actorMembershipId:  MembershipId | null;
      tagName:            string;
      targetSha:          string | null;
      occurredAt:         Date;
    },
    tx: DatabaseClient,
  ): Promise<void> {
    await tx.query(
      `INSERT INTO tag_events
         (normalized_event_id, workspace_id, repository_id, actor_membership_id,
          tag_name, target_sha, occurred_at)
       VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::text,$6::text,$7::timestamptz)`,
      [
        input.normalizedEventId, input.workspaceId, input.repositoryId,
        input.actorMembershipId, input.tagName, input.targetSha, input.occurredAt,
      ],
    );
  }

  // ---------------------------------------------------------------------------
  // Force push events
  // ---------------------------------------------------------------------------

  async insertForcePushEvent(
    input: {
      normalizedEventId:  NormalizedEventId;
      workspaceId:        WorkspaceId;
      repositoryId:       RepositoryId;
      actorMembershipId:  MembershipId | null;
      branchName:         string;
      isProtectedBranch:  boolean;
      shaBefore:          string | null;
      shaAfter:           string | null;
      occurredAt:         Date;
    },
    tx: DatabaseClient,
  ): Promise<void> {
    await tx.query(
      `INSERT INTO force_push_events
         (normalized_event_id, workspace_id, repository_id, actor_membership_id,
          branch_name, is_protected_branch, sha_before, sha_after, occurred_at)
       VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::text,$6::boolean,$7::text,$8::text,$9::timestamptz)`,
      [
        input.normalizedEventId, input.workspaceId, input.repositoryId,
        input.actorMembershipId, input.branchName, input.isProtectedBranch,
        input.shaBefore, input.shaAfter, input.occurredAt,
      ],
    );
  }

  // ---------------------------------------------------------------------------
  // Unresolved authors
  // ---------------------------------------------------------------------------

  async upsertUnresolvedAuthor(
    input: {
      workspaceId:    WorkspaceId;
      platform:       'github' | 'gitlab';
      rawIdentifier:  string;
    },
    client: DatabaseClient = this.db,
  ): Promise<void> {
    await client.query(
      `INSERT INTO unresolved_authors (workspace_id, platform, raw_identifier, event_count, last_seen)
       VALUES ($1::uuid, $2::text, $3::text, 1, now())
       ON CONFLICT (workspace_id, platform, raw_identifier) DO UPDATE
         SET event_count = unresolved_authors.event_count + 1,
             last_seen   = now()`,
      [input.workspaceId, input.platform, input.rawIdentifier],
    );
  }

  // ---------------------------------------------------------------------------
  // Admin list queries
  // ---------------------------------------------------------------------------

  /**
   * Lists normalized events for admin inspection, paginated and filterable.
   * Returns a cursor-paginated page.
   *
   * Consent enforcement is at the API layer (caller must apply ConsentGuard
   * before returning author_membership_id to non-admin users).
   */
  async listNormalizedEvents(
    workspaceId:  WorkspaceId,
    filters: {
      repositoryId?:  RepositoryId;
      eventType?:     InternalEventType;
      fromDate?:      string;  // 'YYYY-MM-DD'
      toDate?:        string;  // 'YYYY-MM-DD'
      cursorId?:      NormalizedEventId;
      pageSize:       number;
    },
    client: DatabaseClient = this.db,
  ): Promise<NormalizedEventRow[]> {
    const { rows } = await client.query<Omit<NormalizedEventRow, 'raw_event_id'> & { raw_event_id: string }>(
      `SELECT id, workspace_id, repository_id, integration_id, author_membership_id,
              platform_event_id, event_type, occurred_at, occurred_local_date,
              raw_event_id::text, created_at
       FROM normalized_events
       WHERE workspace_id            = $1::uuid
         AND ($2::uuid IS NULL       OR repository_id        = $2::uuid)
         AND ($3::text IS NULL       OR event_type           = $3::text)
         AND ($4::date IS NULL       OR occurred_local_date >= $4::date)
         AND ($5::date IS NULL       OR occurred_local_date <= $5::date)
         AND ($6::uuid IS NULL       OR id                  < $6::uuid)
       ORDER BY occurred_at DESC, id DESC
       LIMIT LEAST($7::integer, 100)`,
      [
        workspaceId,
        filters.repositoryId   ?? null,
        filters.eventType      ?? null,
        filters.fromDate       ?? null,
        filters.toDate         ?? null,
        filters.cursorId       ?? null,
        filters.pageSize,
      ],
    );
    return rows.map(r => ({ ...r, raw_event_id: BigInt(r.raw_event_id) }));
  }

  /**
   * Links an unresolved author to a workspace membership.
   * Deletes the unresolved_authors row after successful linking.
   * Called by admin from settings → integration management.
   * The caller (NormalizationService) writes the audit entry in the same TX.
   */
  async linkUnresolvedAuthor(
    workspaceId:   WorkspaceId,
    platform:      'github' | 'gitlab',
    rawIdentifier: string,
    tx:            DatabaseClient,
  ): Promise<boolean> {
    const { rows } = await tx.query<{ id: string }>(
      `DELETE FROM unresolved_authors
       WHERE workspace_id     = $1::uuid
         AND platform         = $2::text
         AND raw_identifier   = $3::text
       RETURNING id`,
      [workspaceId, platform, rawIdentifier],
    );
    return rows.length > 0;
  }

  async listUnresolvedAuthors(
    workspaceId: WorkspaceId,
    limit:       number = 50,
    client:      DatabaseClient = this.db,
  ): Promise<Array<{
    id: string; platform: string; raw_identifier: string;
    event_count: number; first_seen: Date; last_seen: Date;
  }>> {
    const { rows } = await client.query<{
      id: string; platform: string; raw_identifier: string;
      event_count: number; first_seen: Date; last_seen: Date;
    }>(
      `SELECT id, platform, raw_identifier, event_count, first_seen, last_seen
       FROM unresolved_authors
       WHERE workspace_id = $1::uuid
       ORDER BY event_count DESC, last_seen DESC
       LIMIT LEAST($2::integer, 100)`,
      [workspaceId, limit],
    );
    return rows;
  }

  // ---------------------------------------------------------------------------
  // Identity resolution helper
  // ---------------------------------------------------------------------------

  /**
   * Finds the membership ID for a git identity (login or email).
   * Returns null when no matching identity is found.
   *
   * Resolution order (each step short-circuits if a match is found):
   *   1. Match git_identities.username against the platform login (case-insensitive).
   *   2. Match git_identities.username against the commit email (for cases where
   *      a user registered with their email as their username — rare but happens).
   *   3. Match users.email against the commit email (catches users who have not
   *      configured a git identity but whose registered email matches the commit).
   *
   * This three-step resolution ensures the maximum number of commits are attributed
   * to workspace members without requiring manual admin linking.
   *
   * Rules §13.3: No PII logged from this function — callers must not log the
   * login/email parameters at info level.
   */
  async findMembershipByIdentity(
    workspaceId: WorkspaceId,
    platform:    'github' | 'gitlab',
    login:       string,
    email:       string | null,
    client:      DatabaseClient = this.db,
  ): Promise<MembershipId | null> {
    const { rows } = await client.query<{ membership_id: string }>(
      `-- Step 1 & 2: match git_identities.username vs login or email
       SELECT gi.membership_id
       FROM git_identities gi
       INNER JOIN memberships m ON m.id = gi.membership_id AND m.workspace_id = $1::uuid
       WHERE gi.platform = $2::text
         AND m.status    = 'active'
         AND (
           ($3::text <> '' AND LOWER(gi.username) = LOWER($3::text))
           OR ($4::text IS NOT NULL AND LOWER(gi.username) = LOWER($4::text))
         )

       UNION ALL

       -- Step 3: match users.email vs commit email (fallback — no git identity configured)
       SELECT m.id AS membership_id
       FROM memberships m
       INNER JOIN users u ON u.id = m.user_id
       WHERE m.workspace_id = $1::uuid
         AND m.status        = 'active'
         AND $4::text IS NOT NULL
         AND LOWER(u.email)  = LOWER($4::text)

       LIMIT 1`,
      [workspaceId, platform, login, email],
    );
    return rows[0]?.membership_id as MembershipId ?? null;
  }

  /**
   * Finds the membership ID for a git identity by login only.
   * Used when no email is available (e.g. GitLab push hook commit objects).
   */
  async findMembershipByLogin(
    workspaceId: WorkspaceId,
    platform:    'github' | 'gitlab',
    login:       string,
    client:      DatabaseClient = this.db,
  ): Promise<MembershipId | null> {
    if (!login) return null;
    const { rows } = await client.query<{ membership_id: string }>(
      `SELECT gi.membership_id
       FROM git_identities gi
       INNER JOIN memberships m ON m.id = gi.membership_id AND m.workspace_id = $1::uuid
       WHERE gi.platform = $2::text
         AND m.status    = 'active'
         AND LOWER(gi.username) = LOWER($3::text)
       LIMIT 1`,
      [workspaceId, platform, login],
    );
    return rows[0]?.membership_id as MembershipId ?? null;
  }
}
