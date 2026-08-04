/**
 * Zod schemas for the integrations module (PRD §1.4).
 *
 * Covers: GitHub OAuth start, GitLab OAuth start, GitLab PAT connect,
 * and all response shapes.  The callback endpoints are browser redirects
 * with no JSON body — their query parameters are validated inline.
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// Closed sets
// ---------------------------------------------------------------------------

export const PlatformSchema    = z.enum(['github', 'gitlab']);
export const ScopeSchema       = z.enum(['org', 'group', 'personal']);
export const TokenTypeSchema   = z.enum(['oauth', 'pat']);
export const HealthSchema      = z.enum([
  'connected',
  'token_expired',
  'webhook_error',
  'disconnected',
]);

export type Platform  = z.infer<typeof PlatformSchema>;
export type Scope     = z.infer<typeof ScopeSchema>;
export type Health    = z.infer<typeof HealthSchema>;

// ---------------------------------------------------------------------------
// POST /workspaces/:wsId/integrations/github/oauth/start
// ---------------------------------------------------------------------------

/**
 * @example org-level
 * { "scope": "org", "account_name": "acme-corp", "redirect_to": "https://app.devpulse.io/settings/integrations" }
 *
 * @example personal
 * { "scope": "personal" }
 */
export const GithubOauthStartBodySchema = z.object({
  scope: z.enum(['org', 'personal']),

  /**
   * GitHub org slug — required when scope = 'org'.
   * Passed as the `login` hint in the GitHub authorization URL so the user
   * is taken directly to the org authorization page.
   */
  account_name: z.string().min(1).max(100).optional(),

  /**
   * Frontend URL to redirect the browser to after the OAuth callback completes.
   * Optional; defaults to a configured fallback URL.
   */
  redirect_to: z.string().url().max(500).optional(),
}).refine(
  (v) => v.scope === 'personal' || Boolean(v.account_name),
  { message: 'account_name is required when scope is org.', path: ['account_name'] },
);

export type GithubOauthStartBody = z.infer<typeof GithubOauthStartBodySchema>;

// ---------------------------------------------------------------------------
// POST /workspaces/:wsId/integrations/gitlab/oauth/start
// ---------------------------------------------------------------------------

/**
 * @example group-level
 * { "scope": "group", "account_name": "acme/platform-team", "redirect_to": "..." }
 *
 * @example personal
 * { "scope": "personal" }
 */
export const GitlabOauthStartBodySchema = z.object({
  scope: z.enum(['group', 'personal']),
  account_name: z.string().min(1).max(255).optional(),
  redirect_to:  z.string().url().max(500).optional(),
}).refine(
  (v) => v.scope === 'personal' || Boolean(v.account_name),
  { message: 'account_name is required when scope is group.', path: ['account_name'] },
);

export type GitlabOauthStartBody = z.infer<typeof GitlabOauthStartBodySchema>;

// ---------------------------------------------------------------------------
// POST /workspaces/:wsId/integrations/gitlab/pat
// ---------------------------------------------------------------------------

/**
 * GitLab Personal Access Token connection.
 * The PAT is validated against the GitLab API before being stored in the vault.
 * The raw PAT value MUST NOT be logged or included in any audit snapshot
 * (Rules §11.1.3).
 *
 * @example group-level PAT
 * {
 *   "pat": "glpat-xxxxxxxxxxxxxxxx",
 *   "scope": "group",
 *   "account_name": "acme/platform-team",
 *   "redirect_to": "https://app.devpulse.io/settings/integrations"
 * }
 *
 * @example personal PAT
 * { "pat": "glpat-xxxxxxxxxxxxxxxx", "scope": "personal" }
 */
export const GitlabPatBodySchema = z.object({
  /**
   * GitLab PAT with at minimum 'api' scope.
   * Pattern: glpat-* (GitLab ≥ 14.5) or legacy 20-char alphanumeric.
   */
  pat:          z.string().min(20).max(128).trim(),
  scope:        z.enum(['group', 'personal']),
  account_name: z.string().min(1).max(255).optional(),
  redirect_to:  z.string().url().max(500).optional(),
}).refine(
  (v) => v.scope === 'personal' || Boolean(v.account_name),
  { message: 'account_name is required when scope is group.', path: ['account_name'] },
);

export type GitlabPatBody = z.infer<typeof GitlabPatBodySchema>;

// ---------------------------------------------------------------------------
// OAuth callback query params (validated inline in controller)
// ---------------------------------------------------------------------------

export const OauthCallbackQuerySchema = z.object({
  code:              z.string().min(1).max(256),
  state:             z.string().min(1).max(256),
  // error fields from provider (on user decline)
  error:             z.string().optional(),
  error_description: z.string().optional(),
});

export type OauthCallbackQuery = z.infer<typeof OauthCallbackQuerySchema>;

// ---------------------------------------------------------------------------
// Response schemas
// ---------------------------------------------------------------------------

/**
 * Integration response — token_ref is intentionally EXCLUDED.
 * The vault key is an internal detail; clients never need to see it.
 */
export const IntegrationResponseSchema = z.object({
  id:                   z.string().uuid(),
  workspace_id:         z.string().uuid(),
  platform:             PlatformSchema,
  scope:                ScopeSchema,
  external_account_id:  z.string(),
  external_account_name: z.string(),
  external_account_url: z.string().url().nullable(),
  avatar_url:           z.string().url().nullable(),
  token_type:           TokenTypeSchema,
  health:               HealthSchema,
  last_health_check_at: z.string().datetime().nullable(),
  last_used_at:         z.string().datetime().nullable(),
  disconnected_at:      z.string().datetime().nullable(),
  installed_at:         z.string().datetime(),
  updated_at:           z.string().datetime(),
});

export type IntegrationResponse = z.infer<typeof IntegrationResponseSchema>;

/** Returned by OAuth start endpoints — client redirects browser to auth_url. */
export const OauthStartResponseSchema = z.object({
  auth_url: z.string().url(),
  state:    z.string(),           // echoed so the client can correlate if needed
  expires_at: z.string().datetime(),  // when the OAuth state expires
});

export type OauthStartResponse = z.infer<typeof OauthStartResponseSchema>;
