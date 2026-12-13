/**
 * payload-stripper.ts — Source code removal at the ingestion boundary.
 *
 * Rules §5.7: No source code content is ever stored.
 *   §5.7.1  No table column stores diff content, file content, or commit patches.
 *   §5.7.2  Ingestion strips code/diff fields BEFORE persisting raw_events.
 *   §5.7.3  A test asserts that after replaying a payload containing source-code
 *            fields, the persisted raw_events.raw_payload does not contain them.
 *   §5.7.4  Violations are incidents (SEV-1), not bugs.
 *
 * Strategy:
 *   1. Blacklist removal — recursively removes keys known to carry diff content.
 *   2. Size guard — any string value > SIZE_LIMIT_BYTES is replaced with a
 *      sentinel placeholder to catch unexpected large fields (e.g. base64 blobs).
 *
 * The function is pure (no side effects) so it is safe to unit-test directly.
 */

// ---------------------------------------------------------------------------
// Known source-code field names (case-sensitive, applied recursively)
// ---------------------------------------------------------------------------

/**
 * Keys that carry diff/patch content in GitHub and GitLab webhook payloads.
 * Extend this set when new platform API versions add diff fields.
 */
const STRIP_KEYS = new Set<string>([
  // GitHub — push event file-level diff
  'patch',
  // GitLab — merge request diff objects
  'diff',
  // GitLab — file content in blob objects
  'blob_content',
  // GitLab — base64-encoded file content
  'encoded_file_content',
  // Generic diff containers
  'hunks',
  'raw_diff',
  'diff_text',
]);

/**
 * String values larger than this (in bytes / characters) are likely source code
 * and are replaced with a sentinel regardless of their key name.
 * 50 KB covers all legitimate metadata strings (commit messages, branch names, etc.).
 */
const SIZE_LIMIT_BYTES = 50_000;

/** Sentinel placed where a large or strip-key value was removed. */
const STRIPPED_SENTINEL = '[SOURCE_CODE_STRIPPED]';

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Recursively walks a webhook payload object and removes all source code fields.
 * Returns a new object (the input is not mutated).
 *
 * Must be called on every webhook payload BEFORE inserting into raw_events.
 *
 * @example
 * const safe = stripSourceCode(githubPushPayload);
 * await rawEventsRepo.insert({ raw_payload: safe, ... });
 */
export function stripSourceCode<T>(payload: T): T {
  if (payload === null || payload === undefined) return payload;

  if (typeof payload === 'string') {
    // Size guard: replace large strings regardless of key name
    return (payload.length > SIZE_LIMIT_BYTES ? STRIPPED_SENTINEL : payload) as T;
  }

  if (typeof payload !== 'object') return payload;

  if (Array.isArray(payload)) {
    return payload.map(stripSourceCode) as T;
  }

  // Object — strip known keys, recurse into values
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload as Record<string, unknown>)) {
    if (STRIP_KEYS.has(key)) {
      // Replace the entire field with the sentinel rather than deleting it,
      // so downstream code that expects the key to exist gets a safe string
      // rather than undefined.  An assertion test verifies the sentinel never
      // contains actual source code (it is a fixed string constant).
      result[key] = STRIPPED_SENTINEL;
      continue;
    }
    result[key] = stripSourceCode(value);
  }
  return result as T;
}

// ---------------------------------------------------------------------------
// Validation helper (used in assertion tests — Rules §5.7.3)
// ---------------------------------------------------------------------------

/**
 * Returns true when the payload contains NO known source-code field values.
 * Used in tests to assert that a processed payload is safe to store.
 *
 * @example (in tests)
 * const stripped = stripSourceCode(realGithubPushPayload);
 * expect(isSourceCodeFree(stripped)).toBe(true);
 */
export function isSourceCodeFree(payload: unknown): boolean {
  if (payload === null || payload === undefined) return true;
  if (typeof payload === 'string') {
    // Fail if the value looks like a diff (starts with +/- lines or contains hunks)
    if (payload.length > SIZE_LIMIT_BYTES) return false;
    if (/^@@\s+-\d/.test(payload)) return false; // unified diff hunk header
    return true;
  }
  if (Array.isArray(payload)) {
    return payload.every(isSourceCodeFree);
  }
  if (typeof payload === 'object' && payload !== null) {
    for (const [key, value] of Object.entries(payload as Record<string, unknown>)) {
      if (STRIP_KEYS.has(key) && value !== STRIPPED_SENTINEL) return false;
      if (!isSourceCodeFree(value)) return false;
    }
  }
  return true;
}

/**
 * Returns the set of source-code field names for external reference
 * (e.g. for tests that want to inject known-bad keys).
 */
export function getStripKeys(): ReadonlySet<string> {
  return STRIP_KEYS;
}

export { STRIPPED_SENTINEL, SIZE_LIMIT_BYTES };
