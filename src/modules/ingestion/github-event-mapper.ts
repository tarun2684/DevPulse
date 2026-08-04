/**
 * github-event-mapper.ts — Maps raw GitHub webhook payloads to DevPulse's
 * internal normalized event data shapes (PRD §2.2).
 *
 * Entry point:
 *   mapGithubPayload(eventType, rawPayload) → NormalizedEventData | null
 *
 * Returns null for event types DevPulse does not process (e.g. 'star', 'watch').
 * The caller (normalization worker) discards null results without error.
 *
 * Rules §5.7: No source code content is extracted or returned.
 *             Commit message bodies are not stored — only their character length.
 *             File paths are stored only as counts, not as lists (metadata only).
 *
 * Rules §13.3: No PII logged — function is pure, caller must not log return values.
 *
 * GitHub API version: 2022-11-28
 * Reference: https://docs.github.com/en/webhooks/webhook-events-and-payloads
 */

import {
  classifyBranch,
  isProtectedBranch,
  isRevertMessage,
  type NormalizedEventData,
  type PlatformActor,
  type CommitRecord,
  type ReviewVerdict,
  type CommentType,
  type PrAction,
} from './event-types.js';
import { extractIssueRefs } from './issue-ref-extractor.js';

// ---------------------------------------------------------------------------
// Types for raw GitHub payloads (minimal — only fields we extract)
// ---------------------------------------------------------------------------

interface GhActor {
  login:      string;
  name?:      string;
  email?:     string;
}

interface GhCommitFile {
  status:    'added' | 'removed' | 'modified' | 'renamed' | 'copied' | 'changed' | 'unchanged';
  additions: number;
  deletions: number;
}

interface GhCommit {
  id:        string;
  message:   string;
  timestamp: string;
  author:    { name: string; email: string };
  committer: { name: string; email: string };
  added:     string[];
  removed:   string[];
  modified:  string[];
}

interface GhPullRequest {
  number:       number;
  title:        string;
  state:        'open' | 'closed';
  draft:        boolean;
  merged:       boolean;
  user:         GhActor;
  merged_by:    GhActor | null;
  head:         { ref: string };
  base:         { ref: string };
  additions:    number;
  deletions:    number;
  created_at:   string;
  updated_at:   string | null;
  merged_at:    string | null;
  closed_at:    string | null;
}

interface GhReview {
  id:           number;
  user:         GhActor;
  state:        'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED' | 'DISMISSED' | 'PENDING';
  submitted_at: string;
}

interface GhComment {
  id:           number;
  user:         GhActor;
  created_at:   string;
  in_reply_to_id?: number;
}

// ---------------------------------------------------------------------------
// Main entry point
// ---------------------------------------------------------------------------

/**
 * Maps a raw GitHub webhook payload to DevPulse's internal normalized event
 * data shape.  Returns null for unsupported event types.
 *
 * @param eventHeader  Value of the X-GitHub-Event header
 * @param payload      Parsed (and already-stripped) webhook JSON body
 *
 * @example push event
 * const data = mapGithubPayload('push', strippedGithubPushPayload);
 * // data.event_type === 'push'
 * // data.commits[0].sha === 'abc123...'
 *
 * @example force push
 * const data = mapGithubPayload('push', { ...payload, forced: true });
 * // data.event_type === 'force_push'
 * // data.is_protected_branch === true
 */
export function mapGithubPayload(
  eventHeader: string,
  payload:     Record<string, unknown>,
): NormalizedEventData | null {
  switch (eventHeader) {
    case 'push':
      return mapGithubPush(payload);

    case 'create': {
      const refType = payload['ref_type'];
      if (refType === 'branch') return mapGithubBranchCreated(payload);
      if (refType === 'tag')    return mapGithubTagCreated(payload);
      return null;
    }

    case 'delete': {
      const refType = payload['ref_type'];
      return refType === 'branch' ? mapGithubBranchDeleted(payload) : null;
    }

    case 'pull_request':
      return mapGithubPullRequest(payload);

    case 'pull_request_review':
      return mapGithubPrReview(payload);

    case 'pull_request_review_comment':
      return mapGithubPrComment(payload, 'inline');

    case 'issue_comment': {
      // Only map when the comment is on a PR (pull_request field exists)
      const issue = payload['issue'] as Record<string, unknown> | undefined;
      if (!issue?.['pull_request']) return null;
      return mapGithubPrComment(payload, 'general');
    }

    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Push / Force push
// ---------------------------------------------------------------------------

function mapGithubPush(payload: Record<string, unknown>): NormalizedEventData | null {
  const ref      = str(payload['ref']);
  const before   = str(payload['before']) ?? '';
  const after    = str(payload['after'])  ?? '';
  const forced   = payload['forced'] === true;
  const pusher   = payload['pusher'] as GhActor | undefined;
  const rawCommits = (payload['commits'] as GhCommit[] | undefined) ?? [];
  const headCommit = payload['head_commit'] as GhCommit | null | undefined;

  // Deleted branch push — skip (branch_deleted comes via `delete` event)
  if (after === '0000000000000000000000000000000000000000') return null;

  const branch_name = (ref ?? '').replace(/^refs\/heads\//, '');

  const actor: PlatformActor = {
    login:        pusher?.login  ?? '',
    email:        pusher?.email  ?? null,
    display_name: pusher?.name   ?? null,
  };

  // Use head_commit when commits array is empty (GitHub can truncate to 20)
  const sourceCommits: GhCommit[] = rawCommits.length > 0 ? rawCommits
    : headCommit ? [headCommit] : [];

  const commits: CommitRecord[] = sourceCommits.map(c => mapGithubCommit(c, false));

  // Force push
  if (forced) {
    return {
      event_type:          'force_push',
      ref:                 ref ?? '',
      branch_name,
      before_sha:          before,
      after_sha:           after,
      pusher:              actor,
      is_protected_branch: isProtectedBranch(ref ?? ''),
      commit_count:        num(payload['total_commits_count']) ?? commits.length,
      commits,
    };
  }

  return {
    event_type:   'push',
    ref:          ref ?? '',
    branch_name,
    before_sha:   before,
    after_sha:    after,
    pusher:       actor,
    commits,
    commit_count: num(payload['total_commits_count']) ?? commits.length,
  };
}

function mapGithubCommit(c: GhCommit, _isForcePush: boolean): CommitRecord {
  const message  = c.message ?? '';
  // Extract issue refs NOW — before message is discarded (Rules §5.7.1)
  const issueRefs = extractIssueRefs(message);
  // Collect all touched file paths for ExclusionMatcher (stored in memory only)
  const filePaths = [
    ...(c.added    ?? []),
    ...(c.modified ?? []),
    ...(c.removed  ?? []),
  ];

  return {
    sha:            c.id,
    message_length: message.length,
    lines_added:    0,  // GitHub doesn't send line stats per-commit in push events
    lines_removed:  0,  // Line stats come from the Commits API (Phase 2.3 backfill)
    files_added:    (c.added    ?? []).length,
    files_modified: (c.modified ?? []).length,
    files_deleted:  (c.removed  ?? []).length,
    files_renamed:  0,  // GitHub push event doesn't report renames inline
    author: {
      login:        '',   // push commits don't carry login — resolved from email later
      email:        c.author?.email  ?? null,
      display_name: c.author?.name   ?? null,
    },
    committed_at:  c.timestamp ?? new Date().toISOString(),
    is_revert:     isRevertMessage(message),
    has_issue_ref: issueRefs.length > 0,
    issue_refs:    issueRefs,
    file_paths:    filePaths,
  };
}

// ---------------------------------------------------------------------------
// Pull request
// ---------------------------------------------------------------------------

function mapGithubPullRequest(payload: Record<string, unknown>): NormalizedEventData | null {
  const action = str(payload['action']);
  const pr     = payload['pull_request'] as GhPullRequest | undefined;
  if (!pr) return null;

  let event_type: PrAction;
  switch (action) {
    case 'opened':        event_type = 'pr_opened';  break;
    case 'synchronize':
    case 'edited':
    case 'ready_for_review':
    case 'converted_to_draft': event_type = 'pr_updated'; break;
    case 'closed':
      event_type = pr.merged ? 'pr_merged' : 'pr_closed';
      break;
    default:
      return null;
  }

  const state = event_type === 'pr_merged' ? 'merged'
    : event_type === 'pr_closed' ? 'closed'
    : 'open';

  return {
    event_type,
    external_id:   String(pr.number),
    title:         pr.title,
    state:         state as 'open' | 'merged' | 'closed',
    author:        ghActorToPlatformActor(pr.user),
    head_branch:   pr.head?.ref ?? '',
    base_branch:   pr.base?.ref ?? '',
    is_draft:      pr.draft,
    lines_added:   pr.additions ?? 0,
    lines_removed: pr.deletions  ?? 0,
    opened_at:     pr.created_at,
    updated_at:    pr.updated_at ?? null,
    merged_at:     pr.merged_at  ?? null,
    closed_at:     pr.closed_at  ?? null,
    merged_by:     pr.merged_by ? ghActorToPlatformActor(pr.merged_by) : null,
  };
}

// ---------------------------------------------------------------------------
// PR review
// ---------------------------------------------------------------------------

function mapGithubPrReview(payload: Record<string, unknown>): NormalizedEventData | null {
  const review = payload['review'] as GhReview | undefined;
  const pr     = payload['pull_request'] as GhPullRequest | undefined;
  if (!review || !pr) return null;

  const verdictMap: Record<string, ReviewVerdict> = {
    'APPROVED':           'approved',
    'CHANGES_REQUESTED':  'changes_requested',
    'COMMENTED':          'commented',
    'DISMISSED':          'dismissed',
  };
  const verdict = verdictMap[review.state ?? ''];
  if (!verdict) return null;

  return {
    event_type:         'pr_review',
    pr_external_id:     String(pr.number),
    external_review_id: String(review.id),
    reviewer:           ghActorToPlatformActor(review.user),
    verdict,
    submitted_at:       review.submitted_at,
  };
}

// ---------------------------------------------------------------------------
// PR comment
// ---------------------------------------------------------------------------

function mapGithubPrComment(
  payload:     Record<string, unknown>,
  commentType: CommentType,
): NormalizedEventData | null {
  const comment = payload['comment'] as GhComment | undefined;
  if (!comment) return null;

  // Resolve PR number: from pull_request.number or issue.number
  const pr  = payload['pull_request'] as GhPullRequest | undefined;
  const iss = payload['issue'] as Record<string, unknown> | undefined;
  const prNumber = pr?.number ?? (iss?.['number'] as number | undefined);
  if (!prNumber) return null;

  return {
    event_type:          'pr_comment',
    pr_external_id:      String(prNumber),
    external_comment_id: String(comment.id),
    commenter:           ghActorToPlatformActor(comment.user),
    comment_type:        commentType,
    commented_at:        comment.created_at,
  };
}

// ---------------------------------------------------------------------------
// Branch events
// ---------------------------------------------------------------------------

function mapGithubBranchCreated(payload: Record<string, unknown>): NormalizedEventData | null {
  const refName = str(payload['ref']);
  const sender  = payload['sender'] as GhActor | undefined;
  const sha     = str(payload['master_branch']) ?? ''; // not always present for branch create

  return {
    event_type:   'branch_created',
    branch_name:  refName ?? '',
    actor:        ghActorToPlatformActor(sender),
    sha,
    occurred_at:  new Date().toISOString(),  // GitHub create event has no timestamp field
  };
}

function mapGithubBranchDeleted(payload: Record<string, unknown>): NormalizedEventData | null {
  const refName = str(payload['ref']);
  const sender  = payload['sender'] as GhActor | undefined;

  return {
    event_type:   'branch_deleted',
    branch_name:  refName ?? '',
    actor:        ghActorToPlatformActor(sender),
    sha:          '',
    occurred_at:  new Date().toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Tag events
// ---------------------------------------------------------------------------

function mapGithubTagCreated(payload: Record<string, unknown>): NormalizedEventData | null {
  const refName = str(payload['ref']);
  const sender  = payload['sender'] as GhActor | undefined;

  return {
    event_type:   'tag_created',
    tag_name:     refName ?? '',
    actor:        ghActorToPlatformActor(sender),
    target_sha:   str(payload['master_branch']) ?? null,
    occurred_at:  new Date().toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function ghActorToPlatformActor(actor: GhActor | undefined): PlatformActor {
  return {
    login:        actor?.login        ?? '',
    email:        actor?.email        ?? null,
    display_name: actor?.name         ?? null,
  };
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

function num(v: unknown): number | undefined {
  return typeof v === 'number' ? v : undefined;
}

// (ISSUE_REF_PATTERN removed — full extraction done via issue-ref-extractor.ts imported above)
