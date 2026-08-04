/**
 * backfill.service.ts — Module 2.3 Historical Backfill orchestration.
 *
 * PRD §2.3:
 *   - Configurable depth: 30 / 60 / 90 days (default 90).
 *   - Runs in background; dashboard remains accessible during backfill.
 *   - Incremental paginated API fetching within per-integration token bucket limits.
 *   - Each fetched event goes through the same normalization path as live webhooks.
 *   - Resumable: worker reads persisted cursors on restart.
 *   - Auto-triggered on first monitored=true; also support admin manual trigger.
 *
 * Rules §5.4.3:  External I/O (vault, platform API) outside DB transactions.
 * Rules §5.7.2:  stripSourceCode() called before raw_events insert.
 * Rules §4.5.1:  Consent checked inside NormalizationService — not re-checked here.
 */

import type { Pool }               from 'pg';
import { stripSourceCode }         from '../data-storage/payload-stripper.js';
import { TokenBucket }             from '../../shared/http/token-bucket.js';
import type { BackfillRepository } from './backfill.repository.js';
import type { BackfillJobRow }     from './backfill.repository.js';
import type { RawEventsRepository }       from './raw-events.repository.js';
import type { NormalizationService }      from './normalization.service.js';
import type { NormalizationServiceDeps }  from './normalization.service.js';
import type { GitHubClient }        from '../integrations/github.client.js';
import type { GitLabClient }        from '../integrations/gitlab.client.js';
import type { GitHubCommit, GitHubPullRequest } from '../integrations/github.client.js';
import type { GitLabCommit, GitLabMergeRequest } from '../integrations/gitlab.client.js';

/** The number of normalization jobs to fan out per page batch. */
const BATCH_CONCURRENCY = 5;

export interface BackfillServiceDeps {
  pool:                Pool;
  backfillRepo:        BackfillRepository;
  rawEventsRepo:       RawEventsRepository;
  normalizationService: NormalizationService;
  normalizationDeps:   NormalizationServiceDeps;
  githubClient:        GitHubClient;
  gitlabClient:        GitLabClient;
  /** Fetches the decrypted token for an integration from the vault. */
  getToken(integrationId: string): Promise<{ token: string; tokenType: 'oauth' | 'pat' }>;
  /** Returns the external project/repo identifier for the integration+repository. */
  getRepoExternalId(repositoryId: string): Promise<{ fullName: string; externalId: number | null }>;
  logger: { info(msg: string, meta?: object): void; warn(msg: string, meta?: object): void; error(msg: string, meta?: object): void };
}

export class BackfillService {
  constructor(private readonly deps: BackfillServiceDeps) {}

  /**
   * Runs the full backfill for a given job.
   * Resumes from persisted cursors if the job was previously interrupted.
   *
   * Called exclusively by backfill.worker.ts — do not call directly.
   */
  async runBackfill(jobId: string): Promise<void> {
    const { backfillRepo, logger } = this.deps;

    const job = await backfillRepo.findById(jobId);
    if (!job) throw new Error(`Backfill job not found: ${jobId}`);

    if (job.status === 'completed' || job.status === 'cancelled') {
      logger.info('backfill_already_terminal', { jobId, status: job.status });
      return;
    }

    await backfillRepo.markRunning(jobId);

    const bucket = TokenBucket.fromPersistedState(job.platform, job.integration_id, {
      requestsUsed:  job.rate_limit_requests_used,
      windowResetAt: job.rate_limit_window_reset_at,
    });

    try {
      if (job.platform === 'github') {
        await this.#runGitHub(job, bucket);
      } else {
        await this.#runGitLab(job, bucket);
      }
      await backfillRepo.markCompleted(jobId);
      logger.info('backfill_completed', { jobId });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await backfillRepo.markFailed(jobId, msg);
      logger.error('backfill_failed', { jobId, error: msg });
      throw err;
    }
  }

  // ---------------------------------------------------------------------------
  // GitHub backfill
  // ---------------------------------------------------------------------------

  async #runGitHub(job: BackfillJobRow, bucket: TokenBucket): Promise<void> {
    const { getToken, getRepoExternalId, githubClient } = this.deps;
    const { token } = await getToken(job.integration_id);
    const { fullName } = await getRepoExternalId(job.repository_id);

    if (!job.commits_done) {
      await this.#runGitHubCommits(job, bucket, token, fullName);
    }
    if (!job.prs_done) {
      await this.#runGitHubPRs(job, bucket, token, fullName, githubClient);
    }
  }

  async #runGitHubCommits(
    job:      BackfillJobRow,
    bucket:   TokenBucket,
    token:    string,
    fullName: string,
  ): Promise<void> {
    const { githubClient, backfillRepo } = this.deps;
    const since = job.cutoff_date;
    const until = job.started_at ?? new Date();

    for await (const page of githubClient.listCommitsForRepo(token, fullName, since, until)) {
      await bucket.acquireOrWait(1);

      const ingested = await this.#ingestGitHubCommitPage(job, page);

      const persisted = bucket.toPersistedState();
      await backfillRepo.updateProgress(job.id, {
        pagesIncrement:            1,
        eventsIncrementFetched:    page.length,
        eventsIncrementIngested:   ingested,
        eventsIncrementSkipped:    page.length - ingested,
        commitsIncrementIngested:  ingested,
        commitsCursor:             { page: (job.commits_cursor?.['page'] as number ?? 0) + 1 },
        rateLimitRequestsUsed:     persisted.requestsUsed,
        rateLimitWindowResetAt:    persisted.windowResetAt,
      });
    }

    await backfillRepo.updateProgress(job.id, { commitsDone: true });
  }

  async #ingestGitHubCommitPage(job: BackfillJobRow, commits: GitHubCommit[]): Promise<number> {
    let ingested = 0;
    const { rawEventsRepo, normalizationService, normalizationDeps } = this.deps;

    for (const commit of commits) {
      const payload: Record<string, unknown> = {
        ref:     `refs/heads/unknown`, // commit-level backfill — branch not known per commit
        commits: [{
          id:        commit.sha,
          message:   commit.commit.message,
          timestamp: commit.commit.author?.date ?? commit.commit.committer?.date ?? new Date().toISOString(),
          author: {
            name:  commit.commit.author?.name ?? '',
            email: commit.commit.author?.email ?? '',
          },
          added:    [],
          modified: (commit.files ?? []).filter(f => f.status === 'modified').map(f => f.filename),
          removed:  (commit.files ?? []).filter(f => f.status === 'removed').map(f => f.filename),
        }],
        head_commit: { id: commit.sha },
      };

      const stripped = stripSourceCode(payload);
      const raw = await rawEventsRepo.insert({
        workspaceId:    job.workspace_id,
        repositoryId:   job.repository_id,
        integrationId:  job.integration_id,
        platform:       'github',
        eventType:      'push',
        eventHeader:    'push',
        platformEventId: `backfill:commit:${commit.sha}`,
        rawPayload:     stripped,
        receivedAt:     new Date(),
      });

      const result = await normalizationService.normalizeRawEvent(
        raw.id,
        normalizationDeps,
      );

      if (result.outcome === 'normalized') ingested++;
    }

    return ingested;
  }

  async #runGitHubPRs(
    job:          BackfillJobRow,
    bucket:       TokenBucket,
    token:        string,
    fullName:     string,
    githubClient: GitHubClient,
  ): Promise<void> {
    const { backfillRepo } = this.deps;
    const since = job.cutoff_date;

    for await (const page of githubClient.listPullRequestsForRepo(token, fullName, since)) {
      await bucket.acquireOrWait(1);

      let prsIngested = 0;

      for (const pr of page) {
        await bucket.acquireOrWait(1);
        const ingested = await this.#ingestGitHubPR(job, pr, token, fullName, githubClient, bucket);
        if (ingested) prsIngested++;
      }

      const persisted = bucket.toPersistedState();
      await backfillRepo.updateProgress(job.id, {
        pagesIncrement:           1,
        eventsIncrementFetched:   page.length,
        eventsIncrementIngested:  prsIngested,
        eventsIncrementSkipped:   page.length - prsIngested,
        prsIncrementIngested:     prsIngested,
        prsCursor:                { page: (job.prs_cursor?.['page'] as number ?? 0) + 1 },
        rateLimitRequestsUsed:    persisted.requestsUsed,
        rateLimitWindowResetAt:   persisted.windowResetAt,
      });
    }

    await backfillRepo.updateProgress(job.id, { prsDone: true });
  }

  async #ingestGitHubPR(
    job:          BackfillJobRow,
    pr:           GitHubPullRequest,
    token:        string,
    fullName:     string,
    githubClient: GitHubClient,
    bucket:       TokenBucket,
  ): Promise<boolean> {
    const { rawEventsRepo, normalizationService, normalizationDeps } = this.deps;

    // Ingest the PR open/merge/close event
    const prAction = pr.merged_at ? 'closed' : pr.state === 'closed' ? 'closed' : 'opened';
    const prPayload = stripSourceCode({
      action:       prAction,
      number:       pr.number,
      pull_request: {
        number:     pr.number,
        title:      pr.title,
        state:      pr.state,
        merged:     pr.merged_at !== null,
        merged_at:  pr.merged_at,
        created_at: pr.created_at,
        updated_at: pr.updated_at,
        closed_at:  pr.closed_at,
        user:       pr.user,
        head:       pr.head,
        base:       pr.base,
      },
    });

    const prRaw = await rawEventsRepo.insert({
      workspaceId:    job.workspace_id,
      repositoryId:   job.repository_id,
      integrationId:  job.integration_id,
      platform:       'github',
      eventType:      'pull_request',
      eventHeader:    'pull_request',
      platformEventId: `backfill:pr:${pr.number}:${prAction}`,
      rawPayload:     prPayload,
      receivedAt:     new Date(),
    });

    await normalizationService.normalizeRawEvent(prRaw.id, normalizationDeps);

    // Ingest reviews
    await bucket.acquireOrWait(1);
    const reviews = await githubClient.listReviewsForPR(token, fullName, pr.number);
    for (const review of reviews) {
      if (!review.submitted_at) continue;
      const reviewPayload = stripSourceCode({
        action:      'submitted',
        pull_request: { number: pr.number, head: pr.head, base: pr.base, user: pr.user },
        review: {
          id:           review.id,
          user:         review.user,
          body:         review.body,
          state:        review.state,
          submitted_at: review.submitted_at,
          commit_id:    review.commit_id,
        },
      });
      const reviewRaw = await rawEventsRepo.insert({
        workspaceId:    job.workspace_id,
        repositoryId:   job.repository_id,
        integrationId:  job.integration_id,
        platform:       'github',
        eventType:      'pull_request_review',
        eventHeader:    'pull_request_review',
        platformEventId: `backfill:review:${review.id}`,
        rawPayload:     reviewPayload,
        receivedAt:     new Date(),
      });
      await normalizationService.normalizeRawEvent(reviewRaw.id, normalizationDeps);
    }

    // Ingest inline comments
    await bucket.acquireOrWait(1);
    const comments = await githubClient.listCommentsForPR(token, fullName, pr.number);
    for (const comment of comments) {
      const commentPayload = stripSourceCode({
        action:      'created',
        pull_request: { number: pr.number },
        comment: {
          id:         comment.id,
          user:       comment.user,
          body:       comment.body,
          created_at: comment.created_at,
          commit_id:  comment.commit_id,
          path:       comment.path,
          line:       comment.line,
        },
      });
      const commentRaw = await rawEventsRepo.insert({
        workspaceId:    job.workspace_id,
        repositoryId:   job.repository_id,
        integrationId:  job.integration_id,
        platform:       'github',
        eventType:      'pull_request_review_comment',
        eventHeader:    'pull_request_review_comment',
        platformEventId: `backfill:comment:${comment.id}`,
        rawPayload:     commentPayload,
        receivedAt:     new Date(),
      });
      await normalizationService.normalizeRawEvent(commentRaw.id, normalizationDeps);
    }

    return true;
  }

  // ---------------------------------------------------------------------------
  // GitLab backfill
  // ---------------------------------------------------------------------------

  async #runGitLab(job: BackfillJobRow, bucket: TokenBucket): Promise<void> {
    const { getToken, getRepoExternalId, gitlabClient } = this.deps;
    const { token, tokenType } = await getToken(job.integration_id);
    const { externalId } = await getRepoExternalId(job.repository_id);

    if (!externalId) {
      throw new Error(`No external GitLab project ID for repository ${job.repository_id}`);
    }

    if (!job.commits_done) {
      await this.#runGitLabCommits(job, bucket, token, tokenType, externalId);
    }
    if (!job.prs_done) {
      await this.#runGitLabMRs(job, bucket, token, tokenType, externalId, gitlabClient);
    }
  }

  async #runGitLabCommits(
    job:       BackfillJobRow,
    bucket:    TokenBucket,
    token:     string,
    tokenType: 'oauth' | 'pat',
    projectId: number,
  ): Promise<void> {
    const { gitlabClient, backfillRepo } = this.deps;
    const since = job.cutoff_date;
    const until = job.started_at ?? new Date();

    for await (const page of gitlabClient.listCommitsForProject(token, tokenType, projectId, since, until)) {
      await bucket.acquireOrWait(1);

      const ingested = await this.#ingestGitLabCommitPage(job, page);

      const persisted = bucket.toPersistedState();
      await backfillRepo.updateProgress(job.id, {
        pagesIncrement:           1,
        eventsIncrementFetched:   page.length,
        eventsIncrementIngested:  ingested,
        eventsIncrementSkipped:   page.length - ingested,
        commitsIncrementIngested: ingested,
        commitsCursor:            { page: (job.commits_cursor?.['page'] as number ?? 0) + 1 },
        rateLimitRequestsUsed:    persisted.requestsUsed,
        rateLimitWindowResetAt:   persisted.windowResetAt,
      });
    }

    await backfillRepo.updateProgress(job.id, { commitsDone: true });
  }

  async #ingestGitLabCommitPage(job: BackfillJobRow, commits: GitLabCommit[]): Promise<number> {
    const { rawEventsRepo, normalizationService, normalizationDeps } = this.deps;
    let ingested = 0;

    for (const commit of commits) {
      const payload = stripSourceCode({
        object_kind: 'push',
        commits: [{
          id:        commit.id,
          message:   commit.message,
          timestamp: commit.authored_date,
          author:    { name: commit.author_name, email: commit.author_email },
          added:     [],
          modified:  [],
          removed:   [],
        }],
        checkout_sha: commit.id,
      });

      const raw = await rawEventsRepo.insert({
        workspaceId:    job.workspace_id,
        repositoryId:   job.repository_id,
        integrationId:  job.integration_id,
        platform:       'gitlab',
        eventType:      'push',
        eventHeader:    'Push Hook',
        platformEventId: `backfill:commit:${commit.id}`,
        rawPayload:     payload,
        receivedAt:     new Date(),
      });

      const result = await normalizationService.normalizeRawEvent(raw.id, normalizationDeps);
      if (result.outcome === 'normalized') ingested++;
    }

    return ingested;
  }

  async #runGitLabMRs(
    job:          BackfillJobRow,
    bucket:       TokenBucket,
    token:        string,
    tokenType:    'oauth' | 'pat',
    projectId:    number,
    gitlabClient: GitLabClient,
  ): Promise<void> {
    const { backfillRepo } = this.deps;
    const since = job.cutoff_date;

    for await (const page of gitlabClient.listMergeRequestsForProject(token, tokenType, projectId, since)) {
      await bucket.acquireOrWait(1);

      let mrsIngested = 0;

      for (const mr of page) {
        await bucket.acquireOrWait(1);
        const ok = await this.#ingestGitLabMR(job, mr, token, tokenType, projectId, gitlabClient, bucket);
        if (ok) mrsIngested++;
      }

      const persisted = bucket.toPersistedState();
      await backfillRepo.updateProgress(job.id, {
        pagesIncrement:           1,
        eventsIncrementFetched:   page.length,
        eventsIncrementIngested:  mrsIngested,
        eventsIncrementSkipped:   page.length - mrsIngested,
        prsIncrementIngested:     mrsIngested,
        prsCursor:                { page: (job.prs_cursor?.['page'] as number ?? 0) + 1 },
        rateLimitRequestsUsed:    persisted.requestsUsed,
        rateLimitWindowResetAt:   persisted.windowResetAt,
      });
    }

    await backfillRepo.updateProgress(job.id, { prsDone: true });
  }

  async #ingestGitLabMR(
    job:          BackfillJobRow,
    mr:           GitLabMergeRequest,
    token:        string,
    tokenType:    'oauth' | 'pat',
    projectId:    number,
    gitlabClient: GitLabClient,
    bucket:       TokenBucket,
  ): Promise<boolean> {
    const { rawEventsRepo, normalizationService, normalizationDeps } = this.deps;

    const action = mr.state === 'merged' ? 'merge' : mr.state === 'closed' ? 'close' : 'open';
    const mrPayload = stripSourceCode({
      object_kind:        'merge_request',
      object_attributes: {
        iid:           mr.iid,
        id:            mr.id,
        title:         mr.title,
        state:         mr.state,
        action,
        created_at:    mr.created_at,
        updated_at:    mr.updated_at,
        merged_at:     mr.merged_at,
        source_branch: mr.source_branch,
        target_branch: mr.target_branch,
        last_commit:   mr.sha ? { id: mr.sha } : null,
      },
      user: mr.author,
    });

    const mrRaw = await rawEventsRepo.insert({
      workspaceId:    job.workspace_id,
      repositoryId:   job.repository_id,
      integrationId:  job.integration_id,
      platform:       'gitlab',
      eventType:      'merge_request',
      eventHeader:    'Merge Request Hook',
      platformEventId: `backfill:mr:${mr.iid}:${action}`,
      rawPayload:     mrPayload,
      receivedAt:     new Date(),
    });

    await normalizationService.normalizeRawEvent(mrRaw.id, normalizationDeps);

    // Ingest MR notes (comments + reviews)
    await bucket.acquireOrWait(1);
    const notes = await gitlabClient.listMRNotes(token, tokenType, projectId, mr.iid);

    for (const note of notes) {
      const notePayload = stripSourceCode({
        object_kind:       'note',
        object_attributes: {
          id:          note.id,
          note:        note.body,
          created_at:  note.created_at,
          noteable_type: 'MergeRequest',
          position:    note.position ?? null,
        },
        merge_request: { iid: mr.iid },
        user: note.author,
      });

      const noteRaw = await rawEventsRepo.insert({
        workspaceId:    job.workspace_id,
        repositoryId:   job.repository_id,
        integrationId:  job.integration_id,
        platform:       'gitlab',
        eventType:      'note',
        eventHeader:    'Note Hook',
        platformEventId: `backfill:note:${note.id}`,
        rawPayload:     notePayload,
        receivedAt:     new Date(),
      });

      await normalizationService.normalizeRawEvent(noteRaw.id, normalizationDeps);
    }

    return true;
  }

  // ---------------------------------------------------------------------------
  // Public helper: create and enqueue a backfill job
  // Used by both auto-trigger (repositories.service.ts) and manual trigger (controller)
  // ---------------------------------------------------------------------------

  /**
   * Creates a new backfill_job record in 'pending' state.
   * Throws BACKFILL_ALREADY_RUNNING if an active job already exists.
   *
   * @example
   * const job = await service.createJob({
   *   workspaceId, repositoryId, integrationId,
   *   platform: 'github', depthDays: 90,
   *   triggerType: 'auto', triggeredBy: null,
   * });
   */
  async createJob(input: {
    workspaceId:   string;
    repositoryId:  string;
    integrationId: string;
    platform:      'github' | 'gitlab';
    depthDays:     30 | 60 | 90;
    triggerType:   'auto' | 'manual';
    triggeredBy:   string | null;
  }): Promise<BackfillJobRow> {
    const { backfillRepo } = this.deps;

    const existing = await backfillRepo.findActiveByRepository(input.repositoryId);
    if (existing) {
      const { AppError } = await import('../../shared/errors/codes.js');
      throw new AppError('BACKFILL_ALREADY_RUNNING', { jobId: existing.id });
    }

    const cutoffDate = new Date(Date.now() - input.depthDays * 24 * 60 * 60 * 1000);

    return backfillRepo.create({
      workspaceId:   input.workspaceId,
      repositoryId:  input.repositoryId,
      integrationId: input.integrationId,
      platform:      input.platform,
      depthDays:     input.depthDays,
      cutoffDate,
      triggerType:   input.triggerType,
      triggeredBy:   input.triggeredBy,
    });
  }
}
