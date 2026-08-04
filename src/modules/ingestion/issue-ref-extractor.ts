/**
 * issue-ref-extractor.ts — Extracts structured issue references from commit messages.
 *
 * PRD §2.2: "Commit-to-issue references captured via regex pattern matching
 * on commit messages."  Patterns: "fixes #N", "closes #N", "resolves #N".
 *
 * The commit message itself is NOT stored (Rules §5.7.1 — metadata only).
 * This extractor is called on the raw message string before the message is
 * discarded.  Only the extracted IssueRef[] array is persisted in
 * commit_issue_refs.
 *
 * Supported patterns (case-insensitive):
 *
 *   fixes #123       → { keyword: 'fixes',   raw_ref: '#123',   issue_number: 123 }
 *   closes #456      → { keyword: 'closes',  raw_ref: '#456',   issue_number: 456 }
 *   resolves #789    → { keyword: 'resolves', raw_ref: '#789',   issue_number: 789 }
 *
 *   GitHub shorthand:
 *   fixes gh-123     → { keyword: 'fixes',   raw_ref: 'gh-123', issue_number: 123 }
 *   closes GH-456    → { keyword: 'closes',  raw_ref: 'GH-456', issue_number: 456 }
 *
 *   GitLab MR references (closing pattern for MRs):
 *   closes !789      → { keyword: 'closes',  raw_ref: '!789',   issue_number: 789 }
 *
 *   Multiple references in one commit:
 *   "fixes #12 and closes #34" → two IssueRef entries
 *
 * Non-numeric references (e.g. Jira-style ABC-123) are outside scope for v1.
 *
 * This function is pure (no side effects) and safe to unit-test directly.
 */

import type { IssueRef, IssueRefKeyword } from './event-types.js';

// ---------------------------------------------------------------------------
// Regex
// ---------------------------------------------------------------------------

/**
 * Matches closing keywords followed by an issue reference.
 *
 * Capture groups:
 *   1: keyword  (fixes | closes | resolves)
 *   2: raw_ref  (#N, gh-N, GH-N, !N)
 *   3: numeric part of the ref (optional — absent for non-numeric)
 *
 * The regex is global (/g) so all occurrences in the message are found.
 * Word-boundary (\b) on the left prevents matching "hotfixes #123".
 */
const ISSUE_REF_REGEX =
  /\b(fixes|closes|resolves)\s+(#(\d+)|gh-(\d+)|GH-(\d+)|!(\d+))/gi;

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Extracts all issue references from a commit message.
 * Returns an empty array when no references are found.
 *
 * @example basic
 * extractIssueRefs('fixes #42')
 * // [{ keyword: 'fixes', raw_ref: '#42', issue_number: 42 }]
 *
 * @example multiple
 * extractIssueRefs('closes #1 and resolves #2')
 * // [
 * //   { keyword: 'closes',   raw_ref: '#1', issue_number: 1 },
 * //   { keyword: 'resolves', raw_ref: '#2', issue_number: 2 },
 * // ]
 *
 * @example GitHub gh- shorthand
 * extractIssueRefs('fixes gh-100')
 * // [{ keyword: 'fixes', raw_ref: 'gh-100', issue_number: 100 }]
 *
 * @example GitLab MR reference
 * extractIssueRefs('closes !55')
 * // [{ keyword: 'closes', raw_ref: '!55', issue_number: 55 }]
 *
 * @example no references
 * extractIssueRefs('refactor: improve caching')
 * // []
 */
export function extractIssueRefs(commitMessage: string): IssueRef[] {
  if (!commitMessage || typeof commitMessage !== 'string') return [];

  const results: IssueRef[] = [];

  // Reset lastIndex — required when reusing a regex with /g flag
  ISSUE_REF_REGEX.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = ISSUE_REF_REGEX.exec(commitMessage)) !== null) {
    const keyword  = match[1]!.toLowerCase() as IssueRefKeyword;
    const raw_ref  = match[2]!;

    // Extract the numeric part from whichever capture group matched
    const numStr = match[3] ?? match[4] ?? match[5] ?? match[6] ?? null;
    const issue_number = numStr !== null ? parseInt(numStr, 10) : null;

    // Skip if the issue_number is NaN (shouldn't happen with this regex, but defensive)
    if (issue_number !== null && !Number.isFinite(issue_number)) continue;

    results.push({ keyword, raw_ref, issue_number });
  }

  return results;
}

/**
 * Returns true when the commit message contains at least one issue reference.
 * Cheaper than extractIssueRefs when only the boolean flag is needed.
 *
 * @example
 * hasIssueRef('closes #42')  // true
 * hasIssueRef('add tests')   // false
 */
export function hasIssueRef(commitMessage: string): boolean {
  if (!commitMessage) return false;
  ISSUE_REF_REGEX.lastIndex = 0;
  return ISSUE_REF_REGEX.test(commitMessage);
}
