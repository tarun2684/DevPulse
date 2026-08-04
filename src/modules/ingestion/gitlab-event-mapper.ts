/**
 * gitlab-event-mapper.ts — Maps raw GitLab webhook payloads to DevPulse's
 * internal normalized event data shapes (PRD §2.2).
 *
 * Entry point:
 *   mapGitlabPayload(eventHeader, rawPayload) → NormalizedEventData | null
 *
 * Returns null for unsupported or non-actionable payloads.
 *
 * Rules §5.7: No source code content extracted.  Commit messages are reduced
 *             to character length only.
 *
 * GitLab webhook documentation:
 * https://docs.gitlab.com/ee/user/project/integrations/webhook_events.html
 *
 * GitLab event header values (X-Gitlab-Event):
 *   "Push Hook"             — push events (including force push)
 *   "Tag Push Hook"         — tag creation
 *   "Merge Request Hook"    — MR lifecycle
 *   "Note Hook"             — comments and review notes
 *   "Member Hook"           — member changes (not tracked)
 *   "Confidential Note Hook"— confidential comments (not tracked)
 *   "Pipeline Hook"         — CI/CD (Phase 2, excluded from v1)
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
  type MrAction,
} from './event-types.js';
import { extractIssueRefs } from './issue-ref-extractor.js';

// ---------------------------------------------------------------------------
// Raw GitLab payload type hints (minimal — only fields we extract)
// ---------------------------------------------------------------------------

interface GlActor {
  username:    string;
  name?:       string;
  email?:      string;
}

interface GlCommit {
  id:          string;
  message:     string;
  timestamp:   string;
  author:      { name: string; email: string };
  added:       string[];
  removed:     string[];
  modified:    string[];
}

interface GlObjectAttributes {
  id:           number;
  iid:          number;          // Internal issue/MR number within the project
  title:        string;
  state:        string;
  action:       string;
  source_branch: string;
  target_branch: string;
  merge_status?: string;
  work_in_progress?: boolean;   // draft flag (older GitLab API)
  draft?:        boolean;       // newer GitLab API
  author_id?:    number;
  merge_user?:   GlActor;
  created_at:   string;
  updated_at:   string | null;
  merged_at:    string | null;
  closed_at:    string | null;
  changes?:     {
    additions?: number;
    deletions?: number;
  };
}

interface GlNote {
  id:           number;
  noteable_type: string;         // 'MergeRequest', 'Commit', etc.
  noteable_id?:  number;
  position?:    Record<string, unknown>;   // present on diff notes (inline)
  note:         string;          // the comment body — NOT stored
  created_at:   string;
  author:       GlActor;
}

// ---------------------------------------------------------------------------
// Main entry point
// ---------------------------------------------------------------------------

/**
 * Maps a raw GitLab webhook payload to DevPulse's internal normalized shape.
 *
 * @param eventHeader  Value of the X-Gitlab-Event header
 * @param payload      Parsed (already-stripped) webhook JSON body
 *
 * @example push event
 * const data = mapGitlabPayload('Push Hook', strippedPayload);
 * // data?.event_type === 'push'
 *
 * @example MR opened
 * const data = mapGitlabPayload('Merge Request Hook', mrOpenedPayload);
 * // data?.event_type === 'mr_opened'
 */
export function mapGitlabPayload(
  eventHeader: string,
  payload:     Record<string, unknown>,
): NormalizedEventData | null {
  switch (eventHeader) {
    case 'Push Hook':
      return mapGitlabPush(payload);

    case 'Tag Push Hook':
      return mapGitlabTagPush(payload);

    case 'Merge Request Hook':
      return mapGitlabMergeRequest(payload);

    case 'Note Hook':
    case 'Confidential Note Hook':
      return mapGitlabNote(payload);

    // GitLab sends approval events as a separate "Member" or embedded in MR hooks
    // For v1, approvals come through the Note Hook with object_kind = 'note'
    // and the MR hook with action = 'approved' / 'unapproved'

    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Push / Force push
// ---------------------------------------------------------------------------

function mapGitlabPush(payload: Record<string, unknown>): NormalizedEventData | null {
  const ref          = str(payload['ref']);
  const before       = str(payload['before']) ?? '';
  const after        = str(payload['after'])  ?? '';
  const totalCommits = num(payload['total_commits_count']) ?? 0;
  const rawCommits   = (payload['commits'] as GlCommit[] | undefined) ?? [];
  const userUsername = (payload['user_username'] as string | undefined) ?? '';
  const userName     = (payload['user_name']     as string | undefined) ?? null;
  const userEmail    = (payload['user_email']    as string | undefined) ?? null;

  const ZERO_SHA = '0000000000000000000000000000000000000000';

  // Branch created via push (before = zero SHA)
  if (before === ZERO_SHA && after !== ZERO_SHA) {
    return {
      event_type:   'branch_created',
      branch_name:  (ref ?? '').replace(/^refs\/heads\//, ''),
      actor:        { login: userUsername, email: userEmail, display_name: userName },
      sha:          after,
      occurred_at:  str(payload['checkout_sha']) ?? new Date().toISOString(),
    };
  }

  // Branch deleted via push (after = zero SHA)
  if (before !== ZERO_SHA && after === ZERO_SHA) {
    return {
      event_type:   'branch_deleted',
      branch_name:  (ref ?? '').replace(/^refs\/heads\//, ''),
      actor:        { login: userUsername, email: userEmail, display_name: userName },
      sha:          before,
      occurred_at:  new Date().toISOString(),
    };
  }

  const branch_name = (ref ?? '').replace(/^refs\/heads\//, '');
  const pusher: PlatformActor = {
    login:        userUsername,
    email:        userEmail,
    display_name: userName,
  };

  const commits: CommitRecord[] = rawCommits.map(c => mapGitlabCommit(c));

  // Force push detection: GitLab sets 'checkout_sha' when commits array is
  // smaller than total_commits_count, but the clearest signal is when the
  // payload contains 'forced' = true (GitLab ≥ 15.x) or when before != parent(after).
  // We check the explicit forced field; fall back to empty commits with non-zero total.
  const forced = payload['forced'] === true || (totalCommits === 0 && before !== ZERO_SHA && after !== ZERO_SHA);

  if (forced) {
    return {
      event_type:          'force_push',
      ref:                 ref ?? '',
      branch_name,
      before_sha:          before,
      after_sha:           after,
      pusher,
      is_protected_branch: isProtectedBranch(ref ?? ''),
      commit_count:        totalCommits,
      commits,
    };
  }

  return {
    event_type:   'push',
    ref:          ref ?? '',
    branch_name,
    before_sha:   before,
    after_sha:    after,
    pusher,
    commits,
    commit_count: totalCommits,
  };
}

function mapGitlabCommit(c: GlCommit): CommitRecord {
  const message   = c.message ?? '';
  // Extract issue refs NOW — before message is discarded (Rules §5.7.1)
  const issueRefs = extractIssueRefs(message);
  // Collect file paths for ExclusionMatcher
  const filePaths = [
    ...(c.added    ?? []),
    ...(c.modified ?? []),
    ...(c.removed  ?? []),
  ];

  return {
    sha:            c.id,
    message_length: message.length,
    lines_added:    0,   // GitLab push hook doesn't include per-commit diff stats
    lines_removed:  0,
    files_added:    (c.added    ?? []).length,
    files_modified: (c.modified ?? []).length,
    files_deleted:  (c.removed  ?? []).length,
    files_renamed:  0,   // GitLab push hook doesn't separate renames
    author: {
      login:        '',      // GitLab push commits don't include login in commit object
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
// Tag push
// ---------------------------------------------------------------------------

function mapGitlabTagPush(payload: Record<string, unknown>): NormalizedEventData | null {
  const ref    = str(payload['ref']);
  const after  = str(payload['after']);
  const ZERO   = '0000000000000000000000000000000000000000';

  // Tag deletion — not tracked
  if (!after || after === ZERO) return null;

  const userUsername = str(payload['user_username']) ?? '';
  const userName     = str(payload['user_name'])     ?? null;
  const userEmail    = str(payload['user_email'])    ?? null;

  return {
    event_type:   'tag_created',
    tag_name:     (ref ?? '').replace(/^refs\/tags\//, ''),
    actor: {
      login:        userUsername,
      email:        userEmail,
      display_name: userName,
    },
    target_sha:  after,
    occurred_at: new Date().toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Merge request
// ---------------------------------------------------------------------------

function mapGitlabMergeRequest(payload: Record<string, unknown>): NormalizedEventData | null {
  const attrs = payload['object_attributes'] as GlObjectAttributes | undefined;
  if (!attrs) return null;

  const action = str(attrs.action);
  let event_type: MrAction;

  switch (action) {
    case 'open':     event_type = 'mr_opened';  break;
    case 'reopen':
    case 'update':   event_type = 'mr_updated'; break;
    case 'merge':    event_type = 'mr_merged';  break;
    case 'close':    event_type = 'mr_closed';  break;

    case 'approved':
    case 'unapproved': {
      // GitLab sends approvals as MR Hook events with action = 'approved'
      const user = payload['user'] as GlActor | undefined;
      return {
        event_type:         'mr_review',
        mr_external_id:     String(attrs.iid),
        external_review_id: null,    // GitLab approval events have no separate review ID
        reviewer: {
          login:        user?.username   ?? '',
          email:        user?.email      ?? null,
          display_name: user?.name       ?? null,
        },
        verdict:     action === 'approved' ? 'approved' : 'dismissed',
        submitted_at: attrs.updated_at ?? new Date().toISOString(),
      };
    }

    default:
      return null;
  }

  const state = event_type === 'mr_merged' ? 'merged'
    : event_type === 'mr_closed' ? 'closed'
    : 'opened';

  const user    = payload['user'] as GlActor | undefined;
  const changes = attrs.changes;

  const isDraft = attrs.draft === true || attrs.work_in_progress === true;

  return {
    event_type,
    external_id:   String(attrs.iid),
    title:         attrs.title,
    state:         state as 'opened' | 'merged' | 'closed',
    author: {
      login:        user?.username   ?? '',
      email:        user?.email      ?? null,
      display_name: user?.name       ?? null,
    },
    head_branch:   attrs.source_branch,
    base_branch:   attrs.target_branch,
    is_draft:      isDraft,
    lines_added:   changes?.additions ?? 0,
    lines_removed: changes?.deletions  ?? 0,
    opened_at:     attrs.created_at,
    updated_at:    attrs.updated_at ?? null,
    merged_at:     attrs.merged_at  ?? null,
    closed_at:     attrs.closed_at  ?? null,
    merged_by:     attrs.merge_user ? glActorToPlatformActor(attrs.merge_user) : null,
  };
}

// ---------------------------------------------------------------------------
// Note (comment / review note)
// ---------------------------------------------------------------------------

function mapGitlabNote(payload: Record<string, unknown>): NormalizedEventData | null {
  const note          = payload['object_attributes'] as GlNote | undefined;
  const noteableType  = str(note?.noteable_type);
  if (!note) return null;

  // Only map notes on Merge Requests
  if (noteableType !== 'MergeRequest') return null;

  const mr = payload['merge_request'] as Record<string, unknown> | undefined;
  const mrIid = mr?.['iid'] as number | undefined;
  if (!mrIid) return null;

  const isInline = Boolean(note.position);
  const commentType: CommentType = isInline ? 'inline' : 'general';

  return {
    event_type:          'mr_comment',
    mr_external_id:      String(mrIid),
    external_comment_id: String(note.id),
    commenter:           glActorToPlatformActor(payload['user'] as GlActor | undefined),
    comment_type:        commentType,
    commented_at:        note.created_at,
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function glActorToPlatformActor(actor: GlActor | undefined): PlatformActor {
  return {
    login:        actor?.username    ?? '',
    email:        actor?.email       ?? null,
    display_name: actor?.name        ?? null,
  };
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

function num(v: unknown): number | undefined {
  return typeof v === 'number' ? v : undefined;
}

// (ISSUE_REF_PATTERN removed — full extraction done via issue-ref-extractor.ts imported above)
