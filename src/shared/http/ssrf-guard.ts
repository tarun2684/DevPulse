/**
 * ssrf-guard.ts — SSRF (Server-Side Request Forgery) defense.
 *
 * Rules §11.5.2 — MUST NOT make HTTP requests to URLs supplied by users or
 *                  webhook bodies without an allowlist (SSRF defense).
 *
 * DESIGN:
 *   The application makes outbound HTTP calls only to a closed set of
 *   well-known external services. All callers MUST resolve the base URL
 *   from this allowlist — never from user input, webhook bodies, or DB rows
 *   that could have been modified by untrusted input.
 *
 *   The `assertAllowlistedUrl` function is the enforcement point:
 *   call it before any outbound fetch/HTTP call whose URL is not a
 *   compile-time constant. The RetryClient SHOULD be the only HTTP client;
 *   raw `fetch` calls in feature code are forbidden (enforced by ESLint rule:
 *   no-restricted-globals → fetch, http.get, https.get).
 *
 * ALLOWLIST FORMAT:
 *   Each entry is a base-URL prefix. Any URL that starts with one of these
 *   (after normalisation to lowercase) is permitted. Everything else is
 *   rejected with `SSRF_BLOCKED`.
 *
 *   NOTE: The allowlist only covers base hosts — path components are NOT
 *   validated here. Callers must construct the full URL with hardcoded
 *   path patterns; they MUST NOT interpolate user input into path segments
 *   that could cause path traversal.
 *
 * @module shared/http/ssrf-guard
 */

import { AppError } from '../errors/codes.js';

// ---------------------------------------------------------------------------
// Allowlisted external service base URLs
// ---------------------------------------------------------------------------

/**
 * The complete set of external hosts the application may contact.
 * Any URL not matching a prefix in this set is rejected by `assertAllowlistedUrl`.
 *
 * Add new entries here (with a comment) when integrating a new external service.
 * Removal requires backend lead approval (§7.9 equivalent for shared/).
 */
export const OUTBOUND_ALLOWLIST: readonly string[] = [
  // GitHub REST API (integration and backfill)
  'https://api.github.com',

  // GitHub OAuth endpoints
  'https://github.com/login/oauth',

  // GitLab REST API (integration and backfill; self-hosted validated separately)
  'https://gitlab.com/api/',

  // GitLab OAuth endpoints
  'https://gitlab.com/oauth/',

  // Stripe API (billing)
  'https://api.stripe.com',

  // Anthropic Claude API (AI provider; swap key changes, not URL)
  'https://api.anthropic.com',

  // AWS Secrets Manager endpoint (runtime format: https://secretsmanager.<region>.amazonaws.com)
  // Validated by the AwsSecretsVault adapter; listed here for documentation.
  'https://secretsmanager.',

  // GCP Secret Manager endpoint
  'https://secretmanager.googleapis.com',
];

/**
 * The set of reserved/private IP ranges that MUST NEVER be the target of
 * outbound requests, even if an allowlisted hostname resolves to one.
 *
 * DNS rebinding defense: after DNS resolution (if performed by the caller),
 * check the resolved IP against BLOCKED_IP_PREFIXES before connecting.
 *
 * These checks are advisory — the primary defense is the URL allowlist above.
 * A defence-in-depth check at the OS/network level (egress firewall) is the
 * strongest mitigation and should be configured in production environments.
 */
export const BLOCKED_IP_PREFIXES: readonly string[] = [
  '10.',
  '172.16.', '172.17.', '172.18.', '172.19.', '172.20.', '172.21.',
  '172.22.', '172.23.', '172.24.', '172.25.', '172.26.', '172.27.',
  '172.28.', '172.29.', '172.30.', '172.31.',
  '192.168.',
  '127.',
  '169.254.',   // link-local (AWS metadata: 169.254.169.254)
  '::1',        // IPv6 loopback
  'fc00:',      // IPv6 unique local
  'fe80:',      // IPv6 link-local
];

// ---------------------------------------------------------------------------
// Guard function
// ---------------------------------------------------------------------------

/**
 * Asserts that `url` starts with one of the entries in `OUTBOUND_ALLOWLIST`.
 * Throws `SSRF_BLOCKED` (HTTP 403) if not.
 *
 * Call this before any dynamic outbound HTTP request. Static/hardcoded URLs
 * in service files do not require this call (they are safe by construction),
 * but it is harmless to call it on them for defence-in-depth.
 *
 * @throws AppError('SSRF_BLOCKED') if url is not on the allowlist
 *
 * @example
 * // In a service building a dynamic callback URL:
 * assertAllowlistedUrl(redirectUri);
 * const resp = await retryClient.request({ url: redirectUri, method: 'GET' });
 */
export function assertAllowlistedUrl(url: string): void {
  const normalised = url.toLowerCase();
  const permitted  = OUTBOUND_ALLOWLIST.some((prefix) =>
    normalised.startsWith(prefix.toLowerCase()),
  );
  if (!permitted) {
    // Log at warn (not error) — this is almost always a programming error, not
    // a runtime attack. Operational monitoring alerts on elevated SSRF_BLOCKED rates.
    throw new AppError('SSRF_BLOCKED', { url: '[REDACTED]' });
  }
}

/**
 * Returns true if the resolved IP falls in a blocked range.
 * Use as a secondary check after DNS resolution for defence-in-depth.
 *
 * @example
 * const ip = await dns.resolve4(hostname);
 * if (isBlockedIp(ip[0])) throw new AppError('SSRF_BLOCKED');
 */
export function isBlockedIp(ip: string): boolean {
  return BLOCKED_IP_PREFIXES.some((prefix) => ip.startsWith(prefix));
}

/**
 * Validates a GitLab self-hosted base URL provided by the user during
 * integration setup. Enforces:
 *   1. HTTPS protocol only.
 *   2. Host does not resolve to a private/loopback address (checked by caller
 *      after DNS resolution — this function only validates the URL structure).
 *   3. No credentials embedded in the URL (user:pass@host).
 *
 * Used in integrations.service.ts when storing a custom GitLab base URL.
 *
 * @throws Error if the URL is invalid or unsafe
 *
 * @example
 * validateGitlabSelfHostedUrl('https://gitlab.mycompany.com');
 * // OK — returns void
 *
 * validateGitlabSelfHostedUrl('http://gitlab.mycompany.com');
 * // throws: GitLab self-hosted URL must use HTTPS
 */
export function validateGitlabSelfHostedUrl(rawUrl: string): void {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid GitLab self-hosted URL: ${rawUrl}`);
  }

  if (parsed.protocol !== 'https:') {
    throw new Error(`GitLab self-hosted URL must use HTTPS: ${rawUrl}`);
  }

  if (parsed.username || parsed.password) {
    throw new Error('GitLab self-hosted URL must not embed credentials');
  }

  if (isBlockedIp(parsed.hostname)) {
    throw new Error(`GitLab self-hosted URL resolves to a blocked IP range: ${parsed.hostname}`);
  }
}
