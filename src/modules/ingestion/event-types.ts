/**
 * event-types.ts — Canonical internal event type definitions for DevPulse.
 *
 * PRD §2.2 — Event Types Captured
 *
 * This file is the single source of truth for:
 *   1. The closed set of internal event types (INTERNAL_EVENT_TYPES)
 *   2. TypeScript interfaces for each normalized event's extracted metadata
 *   3. Type guards for narrowing at the normalization layer
 *
 * The normalization worker (normalization.worker.ts) extracts these fields
 * from raw webhook payloads.  The platform-specific mappers
 * (github-event-mapper.ts, gitlab-event-mapper.ts) produce these shapes.
 *
 * No source code content is ever stored in any of these interfaces.
 * All fields are metadata: identifiers, timestamps, counts, labels.
 */

// ---------------------------------------------------------------------------
// Closed set of internal event types
// ---------------------------------------------------------------------------

/**
 * All event types DevPulse captures from GitHub and GitLab.
 * Must match the CHECK constraint in 0013_normalized_events.up.sql.
 */
export const INTERNAL_EVENT_TYPES = [
  'push',
  'force_push',
  'pr_opened',   'pr_updated',   'pr_merged',   'pr_closed',
  'pr_review',   'pr_comment',
  'mr_opened',   'mr_updated',   'mr_merged',   'mr_closed',
  'mr_review',   'mr_comment',
  'branch_created', 'branch_deleted',
  'tag_created',
] as const;

export type InternalEventType = typeof INTERNAL_EVENT_TYPES[number];

/** True when the value is a known internal event type. */
export function isInternalEventType(value: string): value is InternalEventType {
  return (INTERNAL_EVENT_TYPES as readonly string[]).includes(value);
}

/** Events that relate to pull requests / merge requests. */
export const PR_EVENT_TYPES = new Set<InternalEventType>([
  'pr_opened', 'pr_updated', 'pr_merged', 'pr_closed',
  'mr_opened', 'mr_updated', 'mr_merged', 'mr_closed',
]);

/** Events that relate to review submissions. */
export const REVIEW_EVENT_TYPES = new Set<InternalEventType>([
  'pr_review', 'mr_review',
]);

/** Events that relate to comments. */
export const COMMENT_EVENT_TYPES = new Set<InternalEventType>([
  'pr_comment', 'mr_comment',
]);

/** Events that modify branches. */
export const BRANCH_EVENT_TYPES = new Set<InternalEventType>([
  'branch_created', 'branch_deleted',
]);

// ---------------------------------------------------------------------------
// Author identity — common to most event types
// ---------------------------------------------------------------------------

/** Minimal author / actor identity as extracted from the platform payload. */
export interface PlatformActor {
  /** Platform login / username (used for identity resolution). */
  login: string;
  /** Commit email address — present on commit events; null elsewhere. */
  email: string | null;
  /** Display name (GitHub: name, GitLab: name). Never logged as PII. */
  display_name: string | null;
}

// ---------------------------------------------------------------------------
// 1. Push event (non-force)
// ---------------------------------------------------------------------------

/** A single commit extracted from a push event payload. */
export interface CommitRecord {
  sha:           string;
  message_length: number;        // character count of commit message (not the message itself)
  lines_added:   number;
  lines_removed: number;
  files_added:   number;
  files_modified: number;
  files_deleted: number;
  files_renamed: number;
  /** Commit author identity — may differ from the push actor. */
  author:        PlatformActor;
  committed_at:  string;         // ISO 8601
  /** Whether the commit message matches is_revert heuristic. */
  is_revert:     boolean;
  /** Whether the commit message contains any issue references. */
  has_issue_ref: boolean;
  /**
   * Structured issue references extracted by issue-ref-extractor.ts.
   * Populated by the platform mapper when the commit message is available
   * (before the message is discarded per Rules §5.7.1).
   * Empty array when has_issue_ref = false.
   */
  issue_refs:    IssueRef[];
  /**
   * File paths touched by this commit (basename only — no directory structure
   * that could leak project layout as source-code metadata).
   * Used by ExclusionMatcher to apply path/extension exclusion rules.
   * Stored temporarily in memory; NOT persisted to any table.
   */
  file_paths:    string[];
}

export interface PushEventData {
  event_type:    'push';
  /** Git ref that was pushed (e.g. refs/heads/main). */
  ref:           string;
  /** Simplified branch name (e.g. main, feature/auth). */
  branch_name:   string;
  /** Commit SHA before the push (all zeros = new branch). */
  before_sha:    string;
  /** Commit SHA after the push (all zeros = branch deleted). */
  after_sha:     string;
  /** The git actor who performed the push. */
  pusher:        PlatformActor;
  /** All commits in this push. May be truncated by the platform (GitHub caps at 20). */
  commits:       CommitRecord[];
  /** Total commit count as reported by the platform (may exceed commits.length). */
  commit_count:  number;
}

// ---------------------------------------------------------------------------
// 2. Force push
// ---------------------------------------------------------------------------

export interface ForcePushEventData {
  event_type:           'force_push';
  ref:                  string;
  branch_name:          string;
  before_sha:           string;
  after_sha:            string;
  pusher:               PlatformActor;
  /** Whether the target branch is a protected/default branch. */
  is_protected_branch:  boolean;
  commit_count:         number;
  commits:              CommitRecord[];
}

// ---------------------------------------------------------------------------
// 3–6. Pull request events (GitHub PR)
// ---------------------------------------------------------------------------

export type PrAction = 'pr_opened' | 'pr_updated' | 'pr_merged' | 'pr_closed';

export interface PrEventData {
  event_type:     PrAction;
  /** Platform PR number (integer as string for consistency). */
  external_id:    string;
  title:          string;
  state:          'open' | 'merged' | 'closed';
  author:         PlatformActor;
  head_branch:    string;
  base_branch:    string;
  is_draft:       boolean;
  lines_added:    number;
  lines_removed:  number;
  opened_at:      string;
  updated_at:     string | null;
  merged_at:      string | null;
  closed_at:      string | null;
  merged_by:      PlatformActor | null;
}

// ---------------------------------------------------------------------------
// 7–10. Merge request events (GitLab MR)
// ---------------------------------------------------------------------------

export type MrAction = 'mr_opened' | 'mr_updated' | 'mr_merged' | 'mr_closed';

export interface MrEventData {
  event_type:    MrAction;
  external_id:   string;
  title:         string;
  state:         'opened' | 'merged' | 'closed';
  author:        PlatformActor;
  head_branch:   string;
  base_branch:   string;
  is_draft:      boolean;
  lines_added:   number;
  lines_removed: number;
  opened_at:     string;
  updated_at:    string | null;
  merged_at:     string | null;
  closed_at:     string | null;
  merged_by:     PlatformActor | null;
}

// ---------------------------------------------------------------------------
// 11. PR review submitted (GitHub)
// ---------------------------------------------------------------------------

export type ReviewVerdict = 'approved' | 'changes_requested' | 'commented' | 'dismissed';

export interface PrReviewEventData {
  event_type:         'pr_review';
  pr_external_id:     string;
  external_review_id: string;
  reviewer:           PlatformActor;
  verdict:            ReviewVerdict;
  submitted_at:       string;
}

// ---------------------------------------------------------------------------
// 12. MR review submitted (GitLab — approval event)
// ---------------------------------------------------------------------------

export interface MrReviewEventData {
  event_type:         'mr_review';
  mr_external_id:     string;
  external_review_id: string | null;
  reviewer:           PlatformActor;
  /** GitLab: 'approved' or 'unapproved' */
  verdict:            ReviewVerdict;
  submitted_at:       string;
}

// ---------------------------------------------------------------------------
// 13. PR comment added (GitHub)
// ---------------------------------------------------------------------------

export type CommentType = 'general' | 'inline' | 'review_note';

export interface PrCommentEventData {
  event_type:          'pr_comment';
  pr_external_id:      string;
  external_comment_id: string;
  commenter:           PlatformActor;
  comment_type:        CommentType;
  commented_at:        string;
}

// ---------------------------------------------------------------------------
// 14. MR comment added (GitLab)
// ---------------------------------------------------------------------------

export interface MrCommentEventData {
  event_type:          'mr_comment';
  mr_external_id:      string;
  external_comment_id: string;
  commenter:           PlatformActor;
  comment_type:        CommentType;
  commented_at:        string;
}

// ---------------------------------------------------------------------------
// 15–16. Branch events
// ---------------------------------------------------------------------------

export interface BranchCreatedEventData {
  event_type:   'branch_created';
  branch_name:  string;
  actor:        PlatformActor;
  /** SHA of the commit the new branch points to. */
  sha:          string;
  occurred_at:  string;
}

export interface BranchDeletedEventData {
  event_type:   'branch_deleted';
  branch_name:  string;
  actor:        PlatformActor;
  /** SHA before deletion (for reference). */
  sha:          string;
  occurred_at:  string;
}

// ---------------------------------------------------------------------------
// 17. Tag created
// ---------------------------------------------------------------------------

export interface TagCreatedEventData {
  event_type:   'tag_created';
  tag_name:     string;
  actor:        PlatformActor;
  /** The commit SHA the tag points to. */
  target_sha:   string | null;
  occurred_at:  string;
}

// ---------------------------------------------------------------------------
// Union type — the full set of normalized event data shapes
// ---------------------------------------------------------------------------

export type NormalizedEventData =
  | PushEventData
  | ForcePushEventData
  | PrEventData
  | MrEventData
  | PrReviewEventData
  | MrReviewEventData
  | PrCommentEventData
  | MrCommentEventData
  | BranchCreatedEventData
  | BranchDeletedEventData
  | TagCreatedEventData;

// ---------------------------------------------------------------------------
// Issue reference type (extracted by issue-ref-extractor.ts)
// ---------------------------------------------------------------------------

export type IssueRefKeyword = 'fixes' | 'closes' | 'resolves';

export interface IssueRef {
  keyword:      IssueRefKeyword;
  raw_ref:      string;          // e.g. "#123", "gh-123"
  issue_number: number | null;
}

// ---------------------------------------------------------------------------
// Branch target classification
// ---------------------------------------------------------------------------

export type BranchTarget = 'main' | 'release' | 'feature' | 'hotfix' | 'other';

/**
 * Classifies a git ref or branch name into a BranchTarget category.
 *
 * @example
 * classifyBranch('refs/heads/main')     // 'main'
 * classifyBranch('refs/heads/master')   // 'main'
 * classifyBranch('release/2.0')         // 'release'
 * classifyBranch('feature/auth')        // 'feature'
 * classifyBranch('hotfix/cve-2024-001') // 'hotfix'
 * classifyBranch('refs/heads/fix/typo') // 'other'
 */
export function classifyBranch(refOrBranchName: string): BranchTarget {
  // Normalise: strip refs/heads/ prefix if present
  const name = refOrBranchName.replace(/^refs\/heads\//, '');

  if (name === 'main' || name === 'master' || name === 'trunk') return 'main';
  if (/^(release|releases)\//i.test(name)) return 'release';
  if (/^(hotfix|fix)\//i.test(name))       return 'hotfix';
  if (/^(feature|feat|feature-|feat-)/i.test(name)) return 'feature';
  // v1.0, v2.0.0 — release tags pushed to main
  if (/^v\d+\.\d+/.test(name)) return 'release';
  return 'other';
}

/**
 * Returns true when the branch name indicates a protected branch.
 * Used to classify force pushes as critical.
 */
export function isProtectedBranch(refOrBranchName: string): boolean {
  const name = refOrBranchName.replace(/^refs\/heads\//, '');
  return (
    name === 'main' ||
    name === 'master' ||
    name === 'trunk' ||
    /^(release|releases|hotfix)\//i.test(name)
  );
}

/**
 * Returns true when the commit message looks like a revert commit.
 * GitHub produces: 'Revert "<original message>"'
 * Git CLI produces: 'Revert "<original message>"\n\nThis reverts commit <sha>.'
 */
export function isRevertMessage(message: string): boolean {
  return /^Revert\s+[""]/i.test(message.trimStart());
}
