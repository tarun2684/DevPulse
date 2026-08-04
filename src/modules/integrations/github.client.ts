/**
 * GitHubClient — all GitHub API calls for the integrations module.
 *
 * Rules §11.5.2: Base URL is hardcoded (GITHUB_API_BASE, GITHUB_OAUTH_BASE).
 *               Never use user-supplied URLs (SSRF defense).
 * Rules §8.5.1:  All calls go through RetryClient.
 *
 * Scopes requested:
 *   repo       — read/write access to repos (required for webhook management in Phase 3)
 *   read:org   — list org memberships (needed to validate org-level connections)
 */

import { AppError }      from '../../shared/errors/codes.js';
import type { RetryClient } from '../../shared/http/retry-client.js';

// Hardcoded base URLs (Rules §11.5.2 — never derived from user input)
const GITHUB_API_BASE   = 'https://api.github.com';
const GITHUB_OAUTH_BASE = 'https://github.com';
const GITHUB_SCOPES     = 'repo,read:org';

export interface GitHubUser {
  id:         number;
  login:      string;
  name:       string | null;
  avatar_url: string;
  html_url:   string;
}

export interface GitHubOrg {
  id:         number;
  login:      string;
  description: string | null;
  avatar_url: string;
  html_url:   string;
}

// ---------------------------------------------------------------------------
// Backfill API types
// ---------------------------------------------------------------------------

/** Minimal commit shape from GET /repos/:owner/:repo/commits */
export interface GitHubCommit {
  sha:    string;
  commit: {
    author:    { name: string; email: string; date: string } | null;
    committer: { name: string; email: string; date: string } | null;
    message:   string;
  };
  author:    { login: string } | null;
  committer: { login: string } | null;
  files?: Array<{ filename: string; status: string }>;
  stats?: { additions: number; deletions: number; total: number };
}

/** Minimal pull request shape from GET /repos/:owner/:repo/pulls */
export interface GitHubPullRequest {
  number:     number;
  title:      string;
  state:      'open' | 'closed';
  merged_at:  string | null;
  created_at: string;
  updated_at: string;
  closed_at:  string | null;
  user:       { login: string } | null;
  head:       { ref: string; sha: string };
  base:       { ref: string; sha: string };
  body:       string | null;
}

/** Review shape from GET /repos/:owner/:repo/pulls/:number/reviews */
export interface GitHubReview {
  id:          number;
  user:        { login: string } | null;
  body:        string;
  state:       string;
  submitted_at: string | null;
  commit_id:   string;
}

/** PR comment shape from GET /repos/:owner/:repo/pulls/:number/comments */
export interface GitHubPRComment {
  id:         number;
  user:       { login: string } | null;
  body:       string;
  created_at: string;
  updated_at: string;
  commit_id:  string;
  path:       string | null;
  line:       number | null;
}

/** Minimal repository shape returned by the GitHub list endpoints. */
export interface GitHubRepo {
  id:             number;
  full_name:      string;     // "owner/repo"
  name:           string;
  description:    string | null;
  default_branch: string;
  archived:       boolean;
  fork:           boolean;
  private:        boolean;
  html_url:       string;
  pushed_at:      string | null;
}

export interface GitHubTokenExchangeResult {
  access_token: string;
  token_type:   string;
  scope:        string;
}

export class GitHubClient {
  constructor(
    private readonly retryClient: RetryClient,
    private readonly clientId:     string,
    private readonly clientSecret: string,
    private readonly redirectUri:  string,
  ) {}

  // ── OAuth URL construction ─────────────────────────────────────────────────

  /**
   * Builds the GitHub OAuth authorization URL.
   * The `login` param pre-selects the org when scope = 'org'.
   *
   * @example
   * const url = client.buildAuthUrl(state, 'acme-corp');
   * // → https://github.com/login/oauth/authorize?client_id=...&state=...&login=acme-corp
   */
  buildAuthUrl(state: string, orgLogin?: string): string {
    const params = new URLSearchParams({
      client_id:    this.clientId,
      redirect_uri: this.redirectUri,
      scope:        GITHUB_SCOPES,
      state,
    });
    if (orgLogin) params.set('login', orgLogin);
    return `${GITHUB_OAUTH_BASE}/login/oauth/authorize?${params.toString()}`;
  }

  // ── Token exchange ─────────────────────────────────────────────────────────

  /**
   * Exchanges an OAuth code for an access token.
   * Called once in the callback handler — the code is single-use.
   * Returns PLATFORM_API_ERROR on GitHub-side failures.
   */
  async exchangeCode(code: string): Promise<GitHubTokenExchangeResult> {
    const res = await this.retryClient.fetch(
      `${GITHUB_OAUTH_BASE}/login/oauth/access_token`,
      {
        method:  'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept':       'application/json',
        },
        body: JSON.stringify({
          client_id:     this.clientId,
          client_secret: this.clientSecret,
          code,
          redirect_uri:  this.redirectUri,
        }),
      },
      'github-oauth',
    );

    if (!res.ok) {
      throw new AppError('PLATFORM_API_ERROR', { platform: 'github', status: res.status });
    }

    const data = await res.json() as Record<string, unknown>;
    if (typeof data['error'] === 'string') {
      throw new AppError('PLATFORM_API_ERROR', {
        platform: 'github',
        error:    data['error'],
        description: data['error_description'],
      });
    }

    return {
      access_token: data['access_token'] as string,
      token_type:   data['token_type']   as string,
      scope:        data['scope']        as string,
    };
  }

  // ── Account info ──────────────────────────────────────────────────────────

  /**
   * Fetches the authenticated user's GitHub profile.
   * Returns 401 → token is invalid/expired.
   */
  async getAuthenticatedUser(token: string): Promise<GitHubUser> {
    const res = await this.retryClient.fetch(
      `${GITHUB_API_BASE}/user`,
      { headers: this.#authHeaders(token) },
      'github-api',
    );
    if (res.status === 401) throw new AppError('INTEGRATION_TOKEN_EXPIRED', { platform: 'github' });
    if (!res.ok)            throw new AppError('PLATFORM_API_ERROR', { platform: 'github', status: res.status });
    return res.json() as Promise<GitHubUser>;
  }

  /**
   * Fetches an org's details and validates the token has access to it.
   */
  async getOrganization(token: string, orgLogin: string): Promise<GitHubOrg> {
    const res = await this.retryClient.fetch(
      `${GITHUB_API_BASE}/orgs/${encodeURIComponent(orgLogin)}`,
      { headers: this.#authHeaders(token) },
      'github-api',
    );
    if (res.status === 401) throw new AppError('INTEGRATION_TOKEN_EXPIRED', { platform: 'github' });
    if (res.status === 404) throw new AppError('PLATFORM_API_ERROR', { platform: 'github', reason: `Org not found: ${orgLogin}` });
    if (!res.ok)            throw new AppError('PLATFORM_API_ERROR', { platform: 'github', status: res.status });
    return res.json() as Promise<GitHubOrg>;
  }

  /**
   * Validates a token by calling /user.
   * Returns 'connected' when the call succeeds, 'token_expired' on 401.
   */
  async checkHealth(token: string): Promise<'connected' | 'token_expired'> {
    try {
      const res = await this.retryClient.fetch(
        `${GITHUB_API_BASE}/user`,
        { headers: this.#authHeaders(token) },
        'github-api',
      );
      if (res.status === 401 || res.status === 403) return 'token_expired';
      if (res.ok) return 'connected';
      return 'token_expired';
    } catch {
      return 'token_expired';
    }
  }

  // ── Repository listing ────────────────────────────────────────────────────

  /**
   * Yields batches of repositories for a personal user account.
   * Uses cursor-based pagination via the GitHub Link header.
   * Rules §11.5.2: URL is constructed from hardcoded base + encoded user input.
   *
   * @example
   * for await (const batch of client.listReposForUser(token)) {
   *   await bulkUpsert(batch);
   * }
   */
  async *listReposForUser(token: string): AsyncGenerator<GitHubRepo[]> {
    let url: string | null = `${GITHUB_API_BASE}/user/repos?per_page=100&sort=updated&type=all`;
    while (url) {
      const res = await this.retryClient.fetch(url, { headers: this.#authHeaders(token) }, 'github-api');
      if (res.status === 401) throw new AppError('INTEGRATION_TOKEN_EXPIRED', { platform: 'github' });
      if (!res.ok) throw new AppError('PLATFORM_API_ERROR', { platform: 'github', status: res.status });

      const repos = await res.json() as GitHubRepo[];
      if (repos.length > 0) yield repos;
      url = this.#nextPageUrl(res.headers.get('Link'));
    }
  }

  /**
   * Yields batches of repositories for a GitHub organisation.
   * Rules §11.5.2: orgLogin is encoded with encodeURIComponent.
   */
  async *listReposForOrg(token: string, orgLogin: string): AsyncGenerator<GitHubRepo[]> {
    let url: string | null = `${GITHUB_API_BASE}/orgs/${encodeURIComponent(orgLogin)}/repos?per_page=100&sort=updated&type=all`;
    while (url) {
      const res = await this.retryClient.fetch(url, { headers: this.#authHeaders(token) }, 'github-api');
      if (res.status === 401) throw new AppError('INTEGRATION_TOKEN_EXPIRED', { platform: 'github' });
      if (res.status === 404) throw new AppError('PLATFORM_API_ERROR', { platform: 'github', reason: `Org not found: ${orgLogin}` });
      if (!res.ok) throw new AppError('PLATFORM_API_ERROR', { platform: 'github', status: res.status });

      const repos = await res.json() as GitHubRepo[];
      if (repos.length > 0) yield repos;
      url = this.#nextPageUrl(res.headers.get('Link'));
    }
  }

  // ── Webhook management ────────────────────────────────────────────────────

  /**
   * Registers a webhook on a GitHub repository.
   * Returns the platform-assigned hook ID on success.
   *
   * Events subscribed: push, pull_request, pull_request_review,
   * pull_request_review_comment, create (branches/tags), delete, check_run.
   *
   * Rules §11.5.2: repoFullName is encoded via encodeURIComponent on each part.
   *
   * @example
   * const hookId = await client.registerWebhook(token, 'acme-corp/backend', secret, url);
   */
  async registerWebhook(
    token:        string,
    repoFullName: string,  // "owner/repo"
    secret:       string,
    deliveryUrl:  string,
  ): Promise<string> {
    const [owner, repo] = repoFullName.split('/');
    if (!owner || !repo) {
      throw new Error(`Invalid repoFullName format: ${repoFullName}`);
    }

    const res = await this.retryClient.fetch(
      `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/hooks`,
      {
        method:  'POST',
        headers: { ...this.#authHeaders(token), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name:   'web',
          active: true,
          events: [
            'push',
            'pull_request',
            'pull_request_review',
            'pull_request_review_comment',
            'create',
            'delete',
          ],
          config: {
            url:          deliveryUrl,
            content_type: 'json',
            secret,
            insecure_ssl: '0',
          },
        }),
      },
      'github-api',
    );

    if (res.status === 401 || res.status === 403) {
      throw new AppError('INTEGRATION_TOKEN_EXPIRED', { platform: 'github' });
    }
    if (res.status === 422) {
      // Hook already exists — fetch and return the existing ID
      return this.#findExistingWebhook(token, owner, repo, deliveryUrl);
    }
    if (!res.ok) {
      throw new AppError('PLATFORM_API_ERROR', { platform: 'github', status: res.status, action: 'register_webhook' });
    }

    const data = await res.json() as { id: number };
    return String(data.id);
  }

  /**
   * Deregisters a webhook from a GitHub repository.
   * No-ops gracefully if the hook no longer exists (404).
   */
  async deregisterWebhook(
    token:             string,
    repoFullName:      string,
    externalWebhookId: string,
  ): Promise<void> {
    const [owner, repo] = repoFullName.split('/');
    if (!owner || !repo) return;

    const res = await this.retryClient.fetch(
      `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/hooks/${encodeURIComponent(externalWebhookId)}`,
      {
        method:  'DELETE',
        headers: this.#authHeaders(token),
      },
      'github-api',
    );

    if (res.status === 404 || res.status === 204) return; // already gone or success
    if (res.status === 401 || res.status === 403) {
      throw new AppError('INTEGRATION_TOKEN_EXPIRED', { platform: 'github' });
    }
    if (!res.ok) {
      throw new AppError('PLATFORM_API_ERROR', { platform: 'github', status: res.status, action: 'deregister_webhook' });
    }
  }

  // ---------------------------------------------------------------------------
  // Historical Backfill API — PRD §2.3
  // ---------------------------------------------------------------------------

  /**
   * Yields pages of commits for a repository within [since, until].
   * Pagination via GitHub Link header "next" cursor — stops when no next page
   * or when all commits on the page predate `since`.
   *
   * Caller must call `bucket.acquireOrWait()` before iterating each page.
   *
   * @example
   * for await (const page of client.listCommitsForRepo(token, 'owner/repo', since, until)) {
   *   await bucket.acquireOrWait(1);
   *   processPage(page);
   * }
   */
  async *listCommitsForRepo(
    token:       string,
    repoFullName: string,
    since:       Date,
    until:       Date,
  ): AsyncGenerator<GitHubCommit[]> {
    const [owner, repo] = repoFullName.split('/');
    if (!owner || !repo) return;

    const params = new URLSearchParams({
      since:    since.toISOString(),
      until:    until.toISOString(),
      per_page: '100',
    });
    let url: string | null =
      `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits?${params}`;

    while (url) {
      const res = await this.retryClient.fetch(url, { headers: this.#authHeaders(token) }, 'github-api');

      if (res.status === 401 || res.status === 403) {
        throw new AppError('INTEGRATION_TOKEN_EXPIRED', { platform: 'github' });
      }
      if (res.status === 409) return; // Empty repository — stop gracefully
      if (!res.ok) {
        throw new AppError('PLATFORM_API_ERROR', { platform: 'github', status: res.status, action: 'list_commits' });
      }

      const commits = await res.json() as GitHubCommit[];
      if (commits.length === 0) return;

      yield commits;

      url = this.#nextPageUrl(res.headers.get('Link'));
    }
  }

  /**
   * Yields pages of pull requests (open + closed) updated after `since`.
   * Sorted by `updated` descending so the most recent PRs come first.
   *
   * @example
   * for await (const page of client.listPullRequestsForRepo(token, 'owner/repo', since)) {
   *   await bucket.acquireOrWait(1);
   *   processPage(page);
   * }
   */
  async *listPullRequestsForRepo(
    token:        string,
    repoFullName: string,
    since:        Date,
  ): AsyncGenerator<GitHubPullRequest[]> {
    const [owner, repo] = repoFullName.split('/');
    if (!owner || !repo) return;

    const params = new URLSearchParams({
      state:    'all',
      sort:     'updated',
      direction: 'desc',
      per_page: '100',
    });
    let url: string | null =
      `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls?${params}`;

    while (url) {
      const res = await this.retryClient.fetch(url, { headers: this.#authHeaders(token) }, 'github-api');

      if (res.status === 401 || res.status === 403) {
        throw new AppError('INTEGRATION_TOKEN_EXPIRED', { platform: 'github' });
      }
      if (!res.ok) {
        throw new AppError('PLATFORM_API_ERROR', { platform: 'github', status: res.status, action: 'list_prs' });
      }

      const prs = await res.json() as GitHubPullRequest[];
      if (prs.length === 0) return;

      // PRs are sorted by updated_at desc; once we see PRs older than `since`, stop
      const filtered = prs.filter(pr => new Date(pr.updated_at) >= since);
      if (filtered.length > 0) yield filtered;
      if (filtered.length < prs.length) return; // hit the cutoff

      url = this.#nextPageUrl(res.headers.get('Link'));
    }
  }

  /**
   * Fetches all reviews for a single pull request.
   * Reviews don't paginate in practice but the API supports it; we follow Link.
   */
  async listReviewsForPR(
    token:        string,
    repoFullName: string,
    prNumber:     number,
  ): Promise<GitHubReview[]> {
    const [owner, repo] = repoFullName.split('/');
    if (!owner || !repo) return [];

    const results: GitHubReview[] = [];
    let url: string | null =
      `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${prNumber}/reviews?per_page=100`;

    while (url) {
      const res = await this.retryClient.fetch(url, { headers: this.#authHeaders(token) }, 'github-api');

      if (res.status === 401 || res.status === 403) {
        throw new AppError('INTEGRATION_TOKEN_EXPIRED', { platform: 'github' });
      }
      if (!res.ok) {
        throw new AppError('PLATFORM_API_ERROR', { platform: 'github', status: res.status, action: 'list_reviews' });
      }

      const page = await res.json() as GitHubReview[];
      results.push(...page);
      url = this.#nextPageUrl(res.headers.get('Link'));
    }

    return results;
  }

  /**
   * Fetches all inline PR review comments for a single pull request.
   */
  async listCommentsForPR(
    token:        string,
    repoFullName: string,
    prNumber:     number,
  ): Promise<GitHubPRComment[]> {
    const [owner, repo] = repoFullName.split('/');
    if (!owner || !repo) return [];

    const results: GitHubPRComment[] = [];
    let url: string | null =
      `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${prNumber}/comments?per_page=100`;

    while (url) {
      const res = await this.retryClient.fetch(url, { headers: this.#authHeaders(token) }, 'github-api');

      if (res.status === 401 || res.status === 403) {
        throw new AppError('INTEGRATION_TOKEN_EXPIRED', { platform: 'github' });
      }
      if (!res.ok) {
        throw new AppError('PLATFORM_API_ERROR', { platform: 'github', status: res.status, action: 'list_pr_comments' });
      }

      const page = await res.json() as GitHubPRComment[];
      results.push(...page);
      url = this.#nextPageUrl(res.headers.get('Link'));
    }

    return results;
  }

  /**
   * Looks up an existing webhook by delivery URL and returns its ID.
   * Called when the 422 conflict means the hook is already registered.
   */
  async #findExistingWebhook(token: string, owner: string, repo: string, deliveryUrl: string): Promise<string> {
    const res = await this.retryClient.fetch(
      `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/hooks?per_page=100`,
      { headers: this.#authHeaders(token) },
      'github-api',
    );
    if (!res.ok) {
      throw new AppError('PLATFORM_API_ERROR', { platform: 'github', status: res.status, action: 'list_webhooks' });
    }
    const hooks = await res.json() as Array<{ id: number; config: { url: string } }>;
    const match = hooks.find(h => h.config.url === deliveryUrl);
    if (!match) {
      throw new AppError('PLATFORM_API_ERROR', { platform: 'github', reason: 'Hook already exists but could not be identified' });
    }
    return String(match.id);
  }

  /** Parses the GitHub Link header and extracts the "next" URL, or null. */
  #nextPageUrl(linkHeader: string | null): string | null {
    if (!linkHeader) return null;
    const match = linkHeader.match(/<([^>]+)>;\s*rel="next"/);
    return match?.[1] ?? null;
  }

  #authHeaders(token: string): Record<string, string> {
    return {
      'Authorization': `Bearer ${token}`,
      'Accept':        'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    };
  }
}
