/**
 * polling.worker.ts — BullMQ ingestion.poll handler.
 *
 * This is the fallback polling job that fetches events from the platform API
 * when webhooks are degraded or failed.  It runs on a configurable repeatable
 * schedule per workspace (15–60 min) and also handles one-shot manual resyncs.
 *
 * Per poll cycle (per monitored repository):
 *   1. Fetch events from platform API since last_sync_at (token bucket throttle)
 *   2. For each fetched event: stripSourceCode → rawEventsRepo.insert → enqueue normalize
 *   3. Update repositories.last_sync_at
 *   4. Call SyncStatusService.refreshWorkspaceHealth() to update health badges
 *   5. Update workspace_polling_config.last_polled_at
 *
 * Rules §12.2  Job name: ingestion.poll
 * Rules §12.3  Idempotent — each event uses platformEventId dedup in raw_events
 * Rules §12.4  Completes within timeout; per-repo API calls are chunked
 * Rules §12.5  Propagates correlationId; logs start/end/outcome
 * Rules §12.7  2 retries, exponential backoff (polls are less critical than webhooks)
 * Rules §12.9  MUST NOT hardcode UTC offsets — workspace timezone used for scheduling
 */

import type { Job, Queue }              from 'bullmq';
import type { Pool }                    from 'pg';
import { stripSourceCode }             from './payload-stripper.js';
import { TokenBucket }                 from '../../shared/http/token-bucket.js';
import type { SyncStatusRepository }   from './sync-status.repository.js';
import type { SyncStatusService, PollJobData } from './sync-status.service.js';
import type { RawEventsRepository }    from './raw-events.repository.js';
import type { GitHubClient }           from '../integrations/github.client.js';
import type { GitLabClient }           from '../integrations/gitlab.client.js';
import type { NormalizeJobData }       from './normalization.worker.js';
import { toWorkspaceId }              from '../../shared/types/branded.js';

export interface PollingWorkerDeps {
  pool:             Pool;
  syncStatusRepo:   SyncStatusRepository;
  syncStatusService: SyncStatusService;
  rawEventsRepo:    RawEventsRepository;
  githubClient:     GitHubClient;
  gitlabClient:     GitLabClient;
  normalizeQueue:   Queue<NormalizeJobData>;
  /** Decrypts integration token from vault. */
  getToken(integrationId: string): Promise<{ token: string; tokenType: 'oauth' | 'pat' }>;
  /** Returns repo list for a workspace (monitored only, or single repo). */
  getMonitoredRepos(
    workspaceId:  string,
    repositoryId?: string,
  ): Promise<Array<{
    id:             string;
    integration_id: string;
    platform:       'github' | 'gitlab';
    name:           string;           // "owner/repo" or "group/project"
    external_id:    string;
    last_sync_at:   Date | null;
  }>>;
  logger: {
    info(msg: string, meta?: object): void;
    warn(msg: string, meta?: object): void;
    error(msg: string, meta?: object): void;
  };
}

const DEFAULT_POLL_WINDOW_MINUTES = 60; // fallback if last_sync_at is null

export function createPollingHandler(deps: PollingWorkerDeps) {
  return async (job: Job<PollJobData>): Promise<void> => {
    const { workspaceId, repositoryId, correlationId, triggeredBy } = job.data;
    const logMeta = { workspaceId, repositoryId, correlationId, triggeredBy, attempt: job.attemptsMade + 1 };

    deps.logger.info('poll_start', logMeta);
    const startMs = Date.now();

    try {
      await runPollCycle(deps, workspaceId, repositoryId, correlationId);

      // Update last_polled_at for scheduled polls (not for per-repo manual resyncs)
      if (!repositoryId) {
        await deps.syncStatusRepo.upsertPollingConfig(workspaceId, { lastPolledAt: new Date() });
      }

      // Re-evaluate health badges after the poll cycle
      const config = await deps.syncStatusRepo.getPollingConfig(workspaceId);
      await deps.syncStatusService.refreshWorkspaceHealth(
        workspaceId,
        config?.interval_minutes ?? 30,
      );

      deps.logger.info('poll_complete', { ...logMeta, durationMs: Date.now() - startMs });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      deps.logger.error('poll_error', { ...logMeta, error: msg });

      // Log to sync_errors table so admin can see it
      await deps.syncStatusRepo.insertSyncError({
        workspaceId,
        repositoryId: repositoryId ?? null,
        errorType:    'poll_failed',
        failureReason: msg.slice(0, 500),
        correlationId,
      }).catch(() => undefined); // non-fatal — don't mask original error

      throw err;
    }
  };
}

async function runPollCycle(
  deps:         PollingWorkerDeps,
  workspaceId:  string,
  repositoryId: string | undefined,
  correlationId: string | undefined,
): Promise<void> {
  const repos = await deps.getMonitoredRepos(workspaceId, repositoryId);

  for (const repo of repos) {
    await pollRepository(deps, workspaceId, repo, correlationId);
  }
}

async function pollRepository(
  deps:         PollingWorkerDeps,
  workspaceId:  string,
  repo: {
    id: string;
    integration_id: string;
    platform: 'github' | 'gitlab';
    name: string;
    external_id: string;
    last_sync_at: Date | null;
  },
  correlationId: string | undefined,
): Promise<void> {
  const { getToken, rawEventsRepo, normalizeQueue, syncStatusRepo, logger } = deps;

  // Fetch since last sync, or the default look-back window
  const since = repo.last_sync_at
    ? new Date(repo.last_sync_at.getTime() - 5 * 60 * 1_000) // 5-min overlap to avoid gaps
    : new Date(Date.now() - DEFAULT_POLL_WINDOW_MINUTES * 60 * 1_000);
  const until = new Date();

  let { token, tokenType } = await getToken(repo.integration_id);
  const bucket = TokenBucket.create(repo.platform, repo.integration_id);

  let eventsIngested = 0;

  try {
    if (repo.platform === 'github') {
      eventsIngested = await pollGitHub(deps, workspaceId, repo, token, bucket, since, until, correlationId);
    } else {
      eventsIngested = await pollGitLab(deps, workspaceId, repo, token, tokenType, bucket, since, until, correlationId);
    }

    // Update last_sync_at on success
    await syncStatusRepo.updateRepoHealth(repo.id, 'healthy', until);
    if (eventsIngested > 0) {
      await syncStatusRepo.upsertPollingConfig(workspaceId, { lastDataReceivedAt: new Date() });
    }

    logger.info('repo_poll_done', { repositoryId: repo.id, eventsIngested });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);

    // Classify error type
    let errorType: import('./sync-status.repository.js').SyncErrorType = 'poll_failed';
    let platformStatus: number | undefined;

    if (err instanceof Error && 'code' in err) {
      const appErr = err as { code?: string; details?: { status?: number } };
      if (appErr.code === 'INTEGRATION_TOKEN_EXPIRED') errorType = 'api_auth_failed';
      if (appErr.code === 'PLATFORM_API_ERROR') {
        errorType = 'api_unavailable';
        platformStatus = appErr.details?.status;
      }
    }

    await syncStatusRepo.insertSyncError({
      workspaceId,
      repositoryId: repo.id,
      errorType,
      failureReason: msg.slice(0, 500),
      platformStatus,
      correlationId,
    }).catch(() => undefined);

    logger.warn('repo_poll_failed', { repositoryId: repo.id, error: msg });
    // Don't re-throw: allow other repos in the batch to continue
  }
}

async function pollGitHub(
  deps:          PollingWorkerDeps,
  workspaceId:   string,
  repo:          { id: string; integration_id: string; name: string },
  token:         string,
  bucket:        TokenBucket,
  since:         Date,
  until:         Date,
  correlationId: string | undefined,
): Promise<number> {
  const { githubClient, rawEventsRepo, normalizeQueue } = deps;
  let ingested = 0;

  for await (const page of githubClient.listCommitsForRepo(token, repo.name, since, until)) {
    await bucket.acquireOrWait(1);

    for (const commit of page) {
      const payload = stripSourceCode({
        ref:     'refs/heads/unknown',
        commits: [{
          id:        commit.sha,
          message:   commit.commit.message,
          timestamp: commit.commit.author?.date ?? commit.commit.committer?.date ?? new Date().toISOString(),
          author:    { name: commit.commit.author?.name ?? '', email: commit.commit.author?.email ?? '' },
          added: [], modified: [], removed: [],
        }],
        head_commit: { id: commit.sha },
      });

      const raw = await rawEventsRepo.insert({
        workspaceId: toWorkspaceId(workspaceId), repositoryId: repo.id, integrationId: repo.integration_id,
        platform: 'github', eventType: 'push', eventHeader: 'push',
        platformEventId: `poll:commit:${commit.sha}`,
        rawPayload: payload, receivedAt: new Date(),
      });

      await normalizeQueue.add(
        'ingestion.normalize',
        { rawEventId: raw.id.toString(), workspaceId, correlationId },
        { jobId: `normalize:${raw.id}`, removeOnComplete: { count: 500 } },
      );
      ingested++;
    }
  }

  // Poll PRs updated since last sync
  for await (const page of githubClient.listPullRequestsForRepo(token, repo.name, since)) {
    await bucket.acquireOrWait(1);

    for (const pr of page) {
      const prAction = pr.merged_at ? 'closed' : pr.state === 'closed' ? 'closed' : 'opened';
      const payload = stripSourceCode({
        action: prAction, number: pr.number,
        pull_request: { number: pr.number, title: pr.title, state: pr.state,
          merged: !!pr.merged_at, merged_at: pr.merged_at, created_at: pr.created_at,
          updated_at: pr.updated_at, closed_at: pr.closed_at,
          user: pr.user, head: pr.head, base: pr.base },
      });

      const raw = await rawEventsRepo.insert({
        workspaceId: toWorkspaceId(workspaceId), repositoryId: repo.id, integrationId: repo.integration_id,
        platform: 'github', eventType: 'pull_request', eventHeader: 'pull_request',
        platformEventId: `poll:pr:${pr.number}:${prAction}`,
        rawPayload: payload, receivedAt: new Date(),
      });

      await normalizeQueue.add(
        'ingestion.normalize',
        { rawEventId: raw.id.toString(), workspaceId, correlationId },
        { jobId: `normalize:${raw.id}`, removeOnComplete: { count: 500 } },
      );
      ingested++;
    }
  }

  return ingested;
}

async function pollGitLab(
  deps:          PollingWorkerDeps,
  workspaceId:   string,
  repo:          { id: string; integration_id: string; name: string; external_id: string },
  token:         string,
  tokenType:     'oauth' | 'pat',
  bucket:        TokenBucket,
  since:         Date,
  until:         Date,
  correlationId: string | undefined,
): Promise<number> {
  const { gitlabClient, rawEventsRepo, normalizeQueue } = deps;
  let ingested = 0;
  const projectId = parseInt(repo.external_id, 10);
  if (isNaN(projectId)) return 0;

  for await (const page of gitlabClient.listCommitsForProject(token, tokenType, projectId, since, until)) {
    await bucket.acquireOrWait(1);

    for (const commit of page) {
      const payload = stripSourceCode({
        object_kind: 'push',
        commits: [{ id: commit.id, message: commit.message, timestamp: commit.authored_date,
          author: { name: commit.author_name, email: commit.author_email },
          added: [], modified: [], removed: [] }],
        checkout_sha: commit.id,
      });

      const raw = await rawEventsRepo.insert({
        workspaceId: toWorkspaceId(workspaceId), repositoryId: repo.id, integrationId: repo.integration_id,
        platform: 'gitlab', eventType: 'push', eventHeader: 'Push Hook',
        platformEventId: `poll:commit:${commit.id}`,
        rawPayload: payload, receivedAt: new Date(),
      });

      await normalizeQueue.add(
        'ingestion.normalize',
        { rawEventId: raw.id.toString(), workspaceId, correlationId },
        { jobId: `normalize:${raw.id}`, removeOnComplete: { count: 500 } },
      );
      ingested++;
    }
  }

  for await (const page of gitlabClient.listMergeRequestsForProject(token, tokenType, projectId, since)) {
    await bucket.acquireOrWait(1);

    for (const mr of page) {
      const action = mr.state === 'merged' ? 'merge' : mr.state === 'closed' ? 'close' : 'open';
      const payload = stripSourceCode({
        object_kind: 'merge_request',
        object_attributes: { iid: mr.iid, id: mr.id, title: mr.title, state: mr.state, action,
          created_at: mr.created_at, updated_at: mr.updated_at, merged_at: mr.merged_at,
          source_branch: mr.source_branch, target_branch: mr.target_branch,
          last_commit: mr.sha ? { id: mr.sha } : null },
        user: mr.author,
      });

      const raw = await rawEventsRepo.insert({
        workspaceId: toWorkspaceId(workspaceId), repositoryId: repo.id, integrationId: repo.integration_id,
        platform: 'gitlab', eventType: 'merge_request', eventHeader: 'Merge Request Hook',
        platformEventId: `poll:mr:${mr.iid}:${action}`,
        rawPayload: payload, receivedAt: new Date(),
      });

      await normalizeQueue.add(
        'ingestion.normalize',
        { rawEventId: raw.id.toString(), workspaceId, correlationId },
        { jobId: `normalize:${raw.id}`, removeOnComplete: { count: 500 } },
      );
      ingested++;
    }
  }

  return ingested;
}
