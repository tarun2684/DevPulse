/**
 * ExclusionMatcher — applies workspace exclusion rules to commit events.
 *
 * This is the Module 2.5 (ingestion normalization) integration point.
 * The normalization worker creates one ExclusionMatcher per repository per
 * batch, loads the effective rules once, and calls applyToCommit() per commit.
 *
 * Application order (PRD §1.8):
 *   1. Filter files: remove any file matching a path-glob or extension rule.
 *   2. Compute effective lines: sum additions + deletions of remaining files.
 *   3. Apply min_lines threshold: if effective_lines < threshold → exclude commit.
 *
 * Default threshold when no min_lines rule is configured: 1
 * (any commit with ≥1 line of net change is included).
 *
 * bot_accounts (PRD §1.5) are checked separately before calling this matcher.
 * The normalization worker pattern:
 *
 *   const rules   = await exclusionRulesService.getEffectiveRules(wsId, repoId);
 *   const matcher = new ExclusionMatcher(rules);
 *
 *   for (const commit of batch) {
 *     // 1. Bot check (separate — bot_accounts table from Module 1.5)
 *     const isBot = await botAccountsService.isBot(wsId, commit.author_handle);
 *     if (isBot) { skip; continue; }
 *
 *     // 2. Exclusion rule check (this matcher)
 *     const decision = matcher.applyToCommit({ files: commit.files });
 *     if (decision.exclude) { skip; continue; }
 *
 *     // 3. Process included files
 *     processForMetrics(decision.included_files, decision.effective_lines);
 *   }
 *
 * No external dependencies — uses only built-in RegExp for glob matching
 * so the ingestion worker stays lightweight.
 */

import type { ExclusionRuleRow } from './exclusion-rules.repository.js';

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/** One file within a commit, as received from the platform webhook. */
export interface CommitFile {
  /** Relative path from repo root, e.g. "src/components/Button.tsx" */
  filename:  string;
  /** Lines added in this file. */
  additions: number;
  /** Lines removed in this file. */
  deletions: number;
}

/** Input to applyToCommit(). */
export interface CommitContext {
  files: CommitFile[];
}

/** Decision returned by applyToCommit(). */
export interface ExclusionDecision {
  /**
   * True → the entire commit should be skipped and NOT attributed to metrics.
   * This happens when:
   *   - All files are excluded by path/extension rules, OR
   *   - Effective lines after file filtering fall below the min_lines threshold.
   */
  exclude:         boolean;
  /** Files that passed all path/extension filters (empty if exclude = true). */
  included_files:  CommitFile[];
  /** Files that were removed by path/extension rules. */
  excluded_files:  CommitFile[];
  /** Net lines changed across included files. */
  effective_lines: number;
  /** Human-readable reason for the exclusion decision (for worker logging). */
  reason:          string | null;
}

// ---------------------------------------------------------------------------
// ExclusionMatcher
// ---------------------------------------------------------------------------

const DEFAULT_MIN_LINES = 1;

export class ExclusionMatcher {
  private readonly pathRules:      string[];       // glob patterns
  private readonly extensionRules: string[];       // dot-prefixed extensions
  private readonly minLines:       number;          // threshold (default 1)

  constructor(rules: ExclusionRuleRow[]) {
    this.pathRules      = rules.filter(r => r.type === 'path').map(r => r.value);
    this.extensionRules = rules.filter(r => r.type === 'extension').map(r => r.value.toLowerCase());

    const minLinesRule = rules.find(r => r.type === 'min_lines');
    this.minLines = minLinesRule ? parseInt(minLinesRule.value, 10) : DEFAULT_MIN_LINES;
  }

  // ── Public API ────────────────────────────────────────────────────────────

  /**
   * Applies all exclusion rules to a commit and returns a decision.
   *
   * @example
   * const matcher = new ExclusionMatcher(rules);
   * const decision = matcher.applyToCommit({ files: commit.files });
   * if (decision.exclude) { skip; }
   * else { processMetrics(decision.included_files); }
   */
  applyToCommit(commit: CommitContext): ExclusionDecision {
    // Step 1: file-level filtering
    const excluded_files: CommitFile[] = [];
    const included_files: CommitFile[] = [];

    for (const file of commit.files) {
      if (this.#shouldExcludeFile(file.filename)) {
        excluded_files.push(file);
      } else {
        included_files.push(file);
      }
    }

    // Step 2: recalculate effective lines from remaining files
    const effective_lines = included_files.reduce(
      (sum, f) => sum + f.additions + f.deletions,
      0,
    );

    // Step 3: min_lines check against effective lines
    if (included_files.length === 0) {
      return {
        exclude:        true,
        included_files: [],
        excluded_files,
        effective_lines: 0,
        reason:          `All ${commit.files.length} file(s) matched path/extension exclusion rules.`,
      };
    }

    if (effective_lines < this.minLines) {
      return {
        exclude:        true,
        included_files: [],
        excluded_files,
        effective_lines,
        reason:          `Effective lines (${effective_lines}) below min_lines threshold (${this.minLines}).`,
      };
    }

    return {
      exclude:        false,
      included_files,
      excluded_files,
      effective_lines,
      reason:          null,
    };
  }

  /**
   * Convenience: returns true if a single file would be excluded.
   * Used by tests and admin preview tools.
   */
  wouldExcludeFile(filename: string): boolean {
    return this.#shouldExcludeFile(filename);
  }

  /** The effective min_lines threshold (1 if no rule configured). */
  get effectiveMinLines(): number {
    return this.minLines;
  }

  // ── Private helpers ───────────────────────────────────────────────────────

  #shouldExcludeFile(filename: string): boolean {
    const normalized = filename.replace(/\\/g, '/');

    // Extension check (fast path before glob)
    if (this.extensionRules.some(ext => normalized.toLowerCase().endsWith(ext))) {
      return true;
    }

    // Path/glob check
    if (this.pathRules.some(pattern => matchGlob(pattern, normalized))) {
      return true;
    }

    return false;
  }
}

// ---------------------------------------------------------------------------
// Glob matching (no external deps)
// ---------------------------------------------------------------------------

/**
 * Matches a file path against a glob pattern.
 * Supported syntax:
 *   *     matches any chars except /
 *   **    matches any chars including /
 *   ?     matches any single char except /
 *   .[]() etc. are treated as literals
 *
 * Examples:
 *   matchGlob("package-lock.json", "package-lock.json")     → true
 *   matchGlob("**\/*.generated.ts", "src/foo.generated.ts") → true
 *   matchGlob("dist/**", "dist/index.js")                   → true
 *   matchGlob("*.lock", "yarn.lock")                        → true
 *   matchGlob("*.lock", "src/yarn.lock")                    → false  (* doesn't cross /)
 *
 * @internal exported for testing only; use ExclusionMatcher for production paths
 */
export function matchGlob(pattern: string, filepath: string): boolean {
  const normalizedPath    = filepath.replace(/\\/g, '/');
  let normalizedPattern   = pattern.replace(/\\/g, '/');

  // A pure literal pattern (no wildcards, no directory separator) is an
  // implicit "at any depth" match against the basename — e.g.
  // "package-lock.json" matches both "package-lock.json" and
  // "src/package-lock.json". Patterns containing "*" or "?" keep their
  // normal same-segment semantics (e.g. "*.lock" must NOT cross "/").
  if (!normalizedPattern.includes('/') && !/[*?]/.test(normalizedPattern)) {
    normalizedPattern = `**/${normalizedPattern}`;
  }

  let regexStr = '^';
  let i = 0;

  while (i < normalizedPattern.length) {
    const ch  = normalizedPattern[i]!;
    const ch2 = normalizedPattern[i + 1];

    if (ch === '*' && ch2 === '*') {
      // ** matches any path segment (including slashes)
      if (normalizedPattern[i + 2] === '/') {
        // **/ at a position → match zero or more directories
        regexStr += '(?:.+/)?';
        i += 3;
      } else {
        regexStr += '.*';
        i += 2;
      }
    } else if (ch === '*') {
      // * matches any chars except /
      regexStr += '[^/]*';
      i++;
    } else if (ch === '?') {
      regexStr += '[^/]';
      i++;
    } else if (/[.+^${}()|[\]\\]/.test(ch)) {
      // Escape regex special characters
      regexStr += `\\${ch}`;
      i++;
    } else {
      regexStr += ch;
      i++;
    }
  }

  regexStr += '$';

  return new RegExp(regexStr, 'i').test(normalizedPath);
}
