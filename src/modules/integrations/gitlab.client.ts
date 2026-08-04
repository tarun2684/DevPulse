/**
 * GitLabClient — all GitLab API calls for the integrations module.
 *
 * Rules §11.5.2: GITLAB_BASE is hardcoded (gitlab.com).  Self-hosted GitLab
 *               requires a configurable base URL set at app bootstrap —
 *               the URL comes from the application config, not from user input.
 * Rules §8.5.1:  All calls go through RetryClient.
 *
 * Scopes requested for OAuth:
 *   api        — full API access (needed for repo listing + webhooks in Phase 3)
 */

import { AppError }      from '../../shared/errors/codes.js';
import type { RetryClient } from '../../shared/http/retry-client.js';

// Hardcoded base URL (Rules §11.5.2 — never derived from runtime user input).
// Self-hosted: override via constructor `baseUrl` parameter, set from app config.
const DEFAULT_GITLAB_BASE = 'https://gitlab.com';
const GITLAB_OAUTH_SCOPES = 'api';

export interface GitLabUser {
  id:         number;
  username:   string;
  name:       string;
  avatar_url: string;
  web_url:    string;
}

export interface GitLabGroup {
  id:        number;
  full_path: string;
  name:      string;
  web_url:   string;
  avatar_url: string | null;
}

/** Minimal project shape returned by the GitLab project list endpoints. */
export interface GitLabProject {
  id:                   number;
  path_with_namespace:  string;   // "group/project"
  name:                 string;
  description:          string | null;
  default_branch:       string | null;
  archived:             boolean;
  forked_from_project?: object;
  visibility:           string;   // 'private' | 'internal' | 'public'
  web_url:              string;
  last_activity_at:     string;
}

export interface GitLabTokenExchangeResult {
  access_token:  string;
  token_type:    string;
  refresh_token: string | null;
  scope:         string;
}

// ---------------------------------------------------------------------------
// Backfill API types
// ---------------------------------------------------------------------------

/** Commit shape from GET /projects/:id/repository/commits */
export interface GitLabCommit {
  id:              string;    // SHA
  short_id:        string;
  title:           string;
  author_name:     string;
  author_email:    string;
  authored_date:   string;
  committer_name:  string;
  committer_email: string;
  committed_date:  string;
  message:         string;
  stats?: { additions: number; deletions: number; total: number };
}

/** Merge request shape from GET /projects/:id/merge_requests */
export interface GitLabMergeRequest {
  iid:          number;    // project-scoped MR number (used in other API calls)
  id:           number;    // global MR id
  title:        string;
  state:        'opened' | 'closed' | 'merged' | 'locked';
  created_at:   string;
  updated_at:   string;
  merged_at:    string | null;
  closed_at:    string | null;
  source_branch: string;
  target_branch: string;
  author:       { username: string } | null;
  sha:          string | null;
  description:  string | null;
}

/** Note (comment) shape from GET /projects/:id/merge_requests/:iid/notes */
export interface GitLabMRNote {
  id:         number;
  body:       string;
  author:     { username: string } | null;
  created_at: string;
  updated_at: string;
  system:     boolean;   // true = system-generated; skip these
  resolvable: boolean;
  position?: {
    new_path: string | null;
    new_line: number | null;
  };
}

export class GitLabClient {
  private readonly baseUrl: string;

  constructor(
    private readonly retryClient:   RetryClient,
    private readonly clientId:      string,
    private readonly clientSecret:  string,
    private readonly redirectUri:   string,
    baseUrl: string = DEFAULT_GITLAB_BASE,
  ) {
    // Validate that the base URL is an https URL (additional SSRF mitigation)
    const parsed = new URL(baseUrl);
    if (parsed.protocol !== 'https:') {
      throw new Error(`GitLab base URL must use HTTPS: ${baseUrl}`);
    }
    this.baseUrl = baseUrl.replace(/\/$/, '');
  }

  // ── OAuth URL construction ─────────────────────────────────────────────────

  /**
   * Builds the GitLab OAuth authorization URL.
   * Uses Authorization Code flow (recommended by GitLab docs).
   */
  buildAuthUrl(state: string): string {
    const params = new URLSearchParams({
      client_id:     this.clientId,
      redirect_uri:  this.redirectUri,
      response_type: 'code',
      state,
      scope:         GITLAB_OAUTH_SCOPES,
    });
    return `${this.baseUrl}/oauth/authorize?${params.toString()}`;
  }

  // ── Token exchange ─────────────────────────────────────────────────────────

  async exchangeCode(code: string): Promise<GitLabTokenExchangeResult> {
    const res = await this.retryClient.fetch(
      `${this.baseUrl}/oauth/token`,
      {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_id:     this.clientId,
          client_secret: this.clientSecret,
          code,
          grant_type:    'authorization_code',
          redirect_uri:  this.redirectUri,
        }),
      },
      'gitlab-oauth',
    );

    if (!res.ok) {
      throw new AppError('PLATFORM_API_ERROR', { platform: 'gitlab', status: res.status });
    }

    return res.json() as Promise<GitLabTokenExchangeResult>;
  }

  // ── Account info ──────────────────────────────────────────────────────────

  /**
   * Fetches the authenticated user from the GitLab API.
   * Works for both OAuth tokens and PATs.
   */
  async getAuthenticatedUser(token: string, tokenType: 'oauth' | 'pat'): Promise<GitLabUser> {
    const res = await this.retryClient.fetch(
      `${this.baseUrl}/api/v4/user`,
      { headers: this.#authHeaders(token, tokenType) },
      'gitlab-api',
    );
    if (res.status === 401) throw new AppError('INTEGRATION_TOKEN_EXPIRED', { platform: 'gitlab' });
    if (res.status === 403) throw new AppError('PAT_INSUFFICIENT_SCOPE',    { platform: 'gitlab' });
    if (!res.ok)            throw new AppError('PLATFORM_API_ERROR',         { platform: 'gitlab', status: res.status });
    return res.json() as Promise<GitLabUser>;
  }

  /**
   * Fetches a GitLab group and validates token access.
   */
  async getGroup(token: string, tokenType: 'oauth' | 'pat', groupPath: string): Promise<GitLabGroup> {
    const res = await this.retryClient.fetch(
      `${this.baseUrl}/api/v4/groups/${encodeURIComponent(groupPath)}`,
      { headers: this.#authHeaders(token, tokenType) },
      'gitlab-api',
    );
    if (res.status === 401) throw new AppError('INTEGRATION_TOKEN_EXPIRED', { platform: 'gitlab' });
    if (res.status === 403) throw new AppError('PAT_INSUFFICIENT_SCOPE',    { platform: 'gitlab' });
    if (res.status === 404) throw new AppError('PLATFORM_API_ERROR',        { platform: 'gitlab', reason: `Group not found: ${groupPath}` });
    if (!res.ok)            throw new AppError('PLATFORM_API_ERROR',        { platform: 'gitlab', status: res.status });
    return res.json() as Promise<GitLabGroup>;
  }

  /**
   * Validates a PAT by calling /user.
   * Returns 'connected' when healthy, 'token_expired' on 401/403.
   */
  async checkHealth(token: string, tokenType: 'oauth' | 'pat'): Promise<'connected' | 'token_expired'> {
    try {
      const res = await this.retryClient.fetch(
        `${this.baseUrl}/api/v4/user`,
        { headers: this.#authHeaders(token, tokenType) },
        'gitlab-api',
      );
      if (res.status === 401 || res.status === 403) return 'token_expired';
      if (res.ok) return 'connected';
      return 'token_expired';
    } catch {
      return 'token_expired';
    }
  }

  // ── Project (repository) listing ──────────────────────────────────────────

  /**
   * Yields batches of projects for a personal GitLab account.
   * Paginates using X-Next-Page header (GitLab pagination).
   * Rules §11.5.2: URL constructed from hardcoded base only.
   *
   * @example
   * for await (const batch of client.listProjectsForUser(token, 'pat')) {
   *   await bulkUpsert(batch);
   * }
   */
  async *listProjectsForUser(
    token:     string,
    tokenType: 'oauth' | 'pat',
  ): AsyncGenerator<GitLabProject[]> {
    let page = 1;
    while (true) {
      const res = await this.retryClient.fetch(
        `${this.baseUrl}/api/v4/projects?membership=true&per_page=100&page=${page}&order_by=last_activity_at`,
        { headers: this.#authHeaders(token, tokenType) },
        'gitlab-api',
      );
      if (res.status === 401) throw new AppError('INTEGRATION_TOKEN_EXPIRED', { platform: 'gitlab' });
      if (!res.ok) throw new AppError('PLATFORM_API_ERROR', { platform: 'gitlab', status: res.status });

      const projects = await res.json() as GitLabProject[];
      if (projects.length > 0) yield projects;

      const nextPage = res.headers.get('X-Next-Page');
      if (!nextPage || nextPage === '') break;
      page = Number(nextPage);
    }
  }

  /**
   * Yields batches of projects for a GitLab group.
   * Rules §11.5.2: groupId is the numeric ID (not user-supplied path in URL).
   */
  async *listProjectsForGroup(
    token:     string,
    tokenType: 'oauth' | 'pat',
    groupId:   number,
  ): AsyncGenerator<GitLabProject[]> {
    let page = 1;
    while (true) {
      const res = await this.retryClient.fetch(
        `${this.baseUrl}/api/v4/groups/${groupId}/projects?per_page=100&page=${page}&include_subgroups=true`,
        { headers: this.#authHeaders(token, tokenType) },
        'gitlab-api',
      );
      if (res.status === 401) throw new AppError('INTEGRATION_TOKEN_EXPIRED', { platform: 'gitlab' });
      if (res.status === 404) throw new AppError('PLATFORM_API_ERROR', { platform: 'gitlab', reason: `Group not found: ${groupId}` });
      if (!res.ok) throw new AppError('PLATFORM_API_ERROR', { platform: 'gitlab', status: res.status });

      const projects = await res.json() as GitLabProject[];
      if (projects.length > 0) yield projects;

      const nextPage = res.headers.get('X-Next-Page');
      if (!nextPage || nextPage === '') break;
      page = Number(nextPage);
    }
  }

  // ── Webhook management ────────────────────────────────────────────────────

  /**
   * Registers a webhook on a GitLab project.
   * Returns the platform-assigned hook ID on success.
   *
   * Events enabled: push_events, merge_requests_events, note_events,
   * tag_push_events, pipeline_events.
   *
   * Rules §11.5.2: projectId is the numeric ID (never the path from user input).
   *
   * @example
   * const hookId = await client.registerWebhook(token, 'oauth', 12345, secret, url);
   */
  async registerWebhook(
    token:       string,
    tokenType:   'oauth' | 'pat',
    projectId:   number,
    secret:      string,
    deliveryUrl: string,
  ): Promise<string> {
    const res = await this.retryClient.fetch(
      `${this.baseUrl}/api/v4/projects/${encodeURIComponent(String(projectId))}/hooks`,
      {
        method:  'POST',
        headers: { ...this.#authHeaders(token, tokenType), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url:                    deliveryUrl,
          token:                  secret,
          push_events:            true,
          merge_requests_events:  true,
          note_events:            true,
          tag_push_events:        true,
          pipeline_events:        false,  // Phase 2 — CI/CD pipeline not in v1
          enable_ssl_verification: true,
        }),
      },
      'gitlab-api',
    );

    if (res.status === 401) throw new AppError('INTEGRATION_TOKEN_EXPIRED', { platform: 'gitlab' });
    if (res.status === 403) throw new AppError('PAT_INSUFFICIENT_SCOPE',    { platform: 'gitlab' });
    if (!res.ok) {
      throw new AppError('PLATFORM_API_ERROR', { platform: 'gitlab', status: res.status, action: 'register_webhook' });
    }

    const data = await res.json() as { id: number };
    return String(data.id);
  }

  /**
   * Deregisters a webhook from a GitLab project.
   * No-ops gracefully on 404 (already removed).
   */
  async deregisterWebhook(
    token:             string,
    tokenType:         'oauth' | 'pat',
    projectId:         number,
    externalWebhookId: string,
  ): Promise<void> {
    const res = await this.retryClient.fetch(
      `${this.baseUrl}/api/v4/projects/${encodeURIComponent(String(projectId))}/hooks/${encodeURIComponent(externalWebhookId)}`,
      {
        method:  'DELETE',
        headers: this.#authHeaders(token, tokenType),
      },
      'gitlab-api',
    );

    if (res.status === 404 || res.status === 204 || res.status === 200) return;
    if (res.status === 401) throw new AppError('INTEGRATION_TOKEN_EXPIRED', { platform: 'gitlab' });
    if (res.status === 403) throw new AppError('PAT_INSUFFICIENT_SCOPE',    { platform: 'gitlab' });
    if (!res.ok) {
      throw new AppError('PLATFORM_API_ERROR', { platform: 'gitlab', status: res.status, action: 'deregister_webhook' });
    }
  }

  // ---------------------------------------------------------------------------
  // Historical Backfill API — PRD §2.3
  // ---------------------------------------------------------------------------

  /**
   * Yields pages of commits for a project within [since, until].
   * GitLab paginates via X-Next-Page header (page-number based).
   *
   * @example
   * for await (const page of client.listCommitsForProject(token, 'oauth', 123, since, until)) {
   *   await bucket.acquireOrWait(1);
   *   processPage(page);
   * }
   */
  async *listCommitsForProject(
    token:     string,
    tokenType: 'oauth' | 'pat',
    projectId: number,
    since:     Date,
    until:     Date,
  ): AsyncGenerator<GitLabCommit[]> {
    let page = 1;

    while (true) {
      const params = new URLSearchParams({
        since:    since.toISOString(),
        until:    until.toISOString(),
        per_page: '100',
        page:     String(page),
      });
      const url = `${this.baseUrl}/api/v4/projects/${encodeURIComponent(String(projectId))}/repository/commits?${params}`;
      const res = await this.retryClient.fetch(url, { headers: this.#authHeaders(token, tokenType) }, 'gitlab-api');

      if (res.status === 401) throw new AppError('INTEGRATION_TOKEN_EXPIRED', { platform: 'gitlab' });
      if (res.status === 403) throw new AppError('PAT_INSUFFICIENT_SCOPE', { platform: 'gitlab' });
      if (!res.ok) throw new AppError('PLATFORM_API_ERROR', { platform: 'gitlab', status: res.status, action: 'list_commits' });

      const commits = await res.json() as GitLabCommit[];
      if (commits.length === 0) return;

      yield commits;

      const nextPage = res.headers.get('X-Next-Page');
      if (!nextPage) return;
      page = parseInt(nextPage, 10);
    }
  }

  /**
   * Yields pages of merge requests updated after `since`.
   * Sorted by `updated_at` descending; stops when all MRs on a page predate `since`.
   *
   * @example
   * for await (const page of client.listMergeRequestsForProject(token, 'oauth', 123, since)) {
   *   await bucket.acquireOrWait(1);
   *   processPage(page);
   * }
   */
  async *listMergeRequestsForProject(
    token:     string,
    tokenType: 'oauth' | 'pat',
    projectId: number,
    since:     Date,
  ): AsyncGenerator<GitLabMergeRequest[]> {
    let page = 1;

    while (true) {
      const params = new URLSearchParams({
        scope:            'all',
        state:            'all',
        order_by:         'updated_at',
        sort:             'desc',
        updated_after:    since.toISOString(),
        per_page:         '100',
        page:             String(page),
      });
      const url = `${this.baseUrl}/api/v4/projects/${encodeURIComponent(String(projectId))}/merge_requests?${params}`;
      const res = await this.retryClient.fetch(url, { headers: this.#authHeaders(token, tokenType) }, 'gitlab-api');

      if (res.status === 401) throw new AppError('INTEGRATION_TOKEN_EXPIRED', { platform: 'gitlab' });
      if (res.status === 403) throw new AppError('PAT_INSUFFICIENT_SCOPE', { platform: 'gitlab' });
      if (!res.ok) throw new AppError('PLATFORM_API_ERROR', { platform: 'gitlab', status: res.status, action: 'list_mrs' });

      const mrs = await res.json() as GitLabMergeRequest[];
      if (mrs.length === 0) return;

      yield mrs;

      const nextPage = res.headers.get('X-Next-Page');
      if (!nextPage) return;
      page = parseInt(nextPage, 10);
    }
  }

  /**
   * Fetches all non-system notes (comments) for a single merge request.
   * System notes (auto-generated by GitLab) are filtered out before returning.
   */
  async listMRNotes(
    token:     string,
    tokenType: 'oauth' | 'pat',
    projectId: number,
    mrIid:     number,
  ): Promise<GitLabMRNote[]> {
    const results: GitLabMRNote[] = [];
    let page = 1;

    while (true) {
      const params = new URLSearchParams({ per_page: '100', page: String(page) });
      const url = `${this.baseUrl}/api/v4/projects/${encodeURIComponent(String(projectId))}/merge_requests/${mrIid}/notes?${params}`;
      const res = await this.retryClient.fetch(url, { headers: this.#authHeaders(token, tokenType) }, 'gitlab-api');

      if (res.status === 401) throw new AppError('INTEGRATION_TOKEN_EXPIRED', { platform: 'gitlab' });
      if (res.status === 403) throw new AppError('PAT_INSUFFICIENT_SCOPE', { platform: 'gitlab' });
      if (!res.ok) throw new AppError('PLATFORM_API_ERROR', { platform: 'gitlab', status: res.status, action: 'list_mr_notes' });

      const notes = await res.json() as GitLabMRNote[];
      if (notes.length === 0) break;

      // Filter out system-generated notes (state transitions, merges, etc.)
      results.push(...notes.filter(n => !n.system));

      const nextPage = res.headers.get('X-Next-Page');
      if (!nextPage) break;
      page = parseInt(nextPage, 10);
    }

    return results;
  }

  #authHeaders(token: string, tokenType: 'oauth' | 'pat'): Record<string, string> {
    return tokenType === 'oauth'
      ? { 'Authorization': `Bearer ${token}` }
      : { 'Private-Token': token };
  }
}
