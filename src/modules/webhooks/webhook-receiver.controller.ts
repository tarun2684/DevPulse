/**
 * WebhookReceiverController — route handlers for incoming webhook deliveries.
 *
 * Route map (all under /api/v1, PUBLIC — no session required):
 *   POST /webhooks/github/:repositoryId    receiveGithub
 *   POST /webhooks/gitlab/:repositoryId    receiveGitlab
 *
 * Security model:
 *   These endpoints are intentionally PUBLIC — the platform delivers events
 *   to them from its own servers.  Security is provided entirely by HMAC
 *   signature validation (GitHub) or token comparison (GitLab), performed
 *   BEFORE any side effect.  A failed signature returns 401 immediately with
 *   no body details (Rules §11.5.1).
 *
 * Idempotency:
 *   The normalization layer (Phase 4, Module 2.5) deduplicates by
 *   platform_event_id — the receiver does not need to check itself.
 *   A replay of the same event ID is a no-op in normalized_events.
 *
 * Performance budget (Rules §10):
 *   Webhook receiver p95 budget: 200 ms.
 *   The handler stores the raw payload in raw_events and enqueues
 *   the normalization job — it does NOT do any heavy processing inline.
 *
 * Rules §11.5.1: Signature validated BEFORE any processing.
 * Rules §13.3:   No PII logged at the receiver (no commit message bodies, no names).
 */

import { z }                              from 'zod';
import { AppError, buildErrorEnvelope }   from '../../shared/errors/codes.js';
import type { Request, Response }         from '../http/types.js';
import type { WebhooksService }           from './webhooks.service.js';
import type { RawEventsRepository }       from '../ingestion/raw-events.repository.js';
import type { RepositoriesRepository }    from '../repositories/repositories.repository.js';
import type { WebhookId }                 from './webhooks.repository.js';
import type { WorkspaceId }               from '../../shared/types/branded.js';
import type { RepositoryId }              from '../repositories/repositories.repository.js';
import { stripSourceCode }                from '../ingestion/payload-stripper.js';

const RepositoryIdParam = z.object({ repositoryId: z.string().uuid() });

// ---------------------------------------------------------------------------
// POST /webhooks/github/:repositoryId
// ---------------------------------------------------------------------------

/**
 * @openapi POST /api/v1/webhooks/github/{repositoryId}
 * Receives a GitHub webhook delivery.
 *
 * Validates the X-Hub-Signature-256 header before any side effect.
 * On valid payload: strips source code fields, stores in raw_events,
 * enqueues ingestion.normalize job, returns 200.
 * On invalid signature: returns 401 immediately (no body details).
 *
 * This endpoint must be registered as the delivery URL in GitHub:
 *   POST https://api.devpulse.io/api/v1/webhooks/github/{repositoryId}
 *
 * @example curl
 * # (For testing — normally GitHub calls this)
 * curl -X POST https://api.devpulse.io/api/v1/webhooks/github/repo-uuid \
 *   -H "X-Hub-Signature-256: sha256=<hmac>" \
 *   -H "X-GitHub-Event: push" \
 *   -H "X-GitHub-Delivery: delivery-uuid" \
 *   -H "Content-Type: application/json" \
 *   -d '{"ref":"refs/heads/main","commits":[...]}'
 */
export async function receiveGithub(
  req:          Request,
  res:          Response,
  webhookSvc:   WebhooksService,
  rawEventsRepo: RawEventsRepository,
  reposRepo:    RepositoriesRepository,
  enqueueNormalize: (rawEventId: bigint, workspaceId: string) => Promise<void>,
): Promise<void> {
  const { repositoryId } = RepositoryIdParam.parse(req.params);

  // 1. Resolve repository to get workspace + webhook IDs
  // The receiver needs the webhook row for signature validation.
  // We look up by repository_id — the delivery URL embeds it.
  const repo = await reposRepo.findByExternalId(repositoryId as RepositoryId);
  if (!repo) {
    // Return 401 rather than 404 to avoid enumeration (Rules §8.2)
    res.status(401).json({ error: { code: 'WEBHOOK_SECRET_INVALID', message: 'Unauthorized.', details: {}, correlationId: (req.headers?.['x-correlation-id'] as string) ?? 'unknown' } });
    return;
  }

  const signature     = (req.headers?.['x-hub-signature-256'] as string) ?? '';
  const deliveryId    = (req.headers?.['x-github-delivery']   as string) ?? null;
  const eventType     = (req.headers?.['x-github-event']      as string) ?? 'unknown';

  // 2. Validate signature BEFORE any processing (Rules §11.5.1)
  // rawBody must be populated by the framework's raw body parser middleware.
  const rawBody = (req as unknown as { rawBody?: Buffer }).rawBody;
  if (!rawBody) {
    res.status(400).json(buildErrorEnvelope(new AppError('VALIDATION_ERROR', { reason: 'Raw body not available — check body parser middleware.' }), (req.headers?.['x-correlation-id'] as string) ?? 'unknown'));
    return;
  }

  // Resolve the webhook ID from the repository for secret lookup
  // We look this up separately so the service call can do the vault lookup
  const webhookId = await resolveWebhookIdForRepo(repositoryId as RepositoryId, webhookSvc);
  if (!webhookId) {
    res.status(401).json({ error: { code: 'WEBHOOK_SECRET_INVALID', message: 'Unauthorized.', details: {}, correlationId: (req.headers?.['x-correlation-id'] as string) ?? 'unknown' } });
    return;
  }

  try {
    await webhookSvc.verifyGithubSignature(rawBody, signature, webhookId, repo.workspace_id, repo.id);
  } catch (err) {
    if (err instanceof AppError && err.code === 'WEBHOOK_SECRET_INVALID') {
      res.status(401).json({ error: { code: 'WEBHOOK_SECRET_INVALID', message: 'Unauthorized.', details: {}, correlationId: (req.headers?.['x-correlation-id'] as string) ?? 'unknown' } });
      return;
    }
    throw err;
  }

  // 3. Map GitHub event type to internal event_type
  const internalEventType = mapGithubEventType(eventType, req.body as Record<string, unknown>);
  if (!internalEventType) {
    // Unsupported event — acknowledge and discard (not an error)
    res.status(200).json({ received: true, processed: false, reason: 'unsupported_event_type' });
    return;
  }

  // 4. Strip source code, store in raw_events, enqueue normalization
  const strippedPayload = stripSourceCode(req.body) as Record<string, unknown>;

  const rawEvent = await rawEventsRepo.insert({
    workspaceId:     repo.workspace_id,
    repositoryId:    repo.id as string,
    integrationId:   repo.integration_id as string,
    platform:        'github',
    eventType:       internalEventType,
    eventHeader:     eventType,   // original X-GitHub-Event value (migration 0014)
    platformEventId: deliveryId ?? `gh-${Date.now()}`,
    rawPayload:      strippedPayload,
  });

  // 5. Enqueue normalization job (Phase 4 consumer picks this up)
  await enqueueNormalize(rawEvent.id, repo.workspace_id as string);

  // 6. Record successful delivery health
  await webhookSvc.recordDeliverySuccess(webhookId);

  res.status(200).json({ received: true, processed: true, raw_event_id: String(rawEvent.id) });
}

// ---------------------------------------------------------------------------
// POST /webhooks/gitlab/:repositoryId
// ---------------------------------------------------------------------------

/**
 * @openapi POST /api/v1/webhooks/gitlab/{repositoryId}
 * Receives a GitLab webhook delivery.
 *
 * Validates the X-Gitlab-Token header before any side effect.
 * On valid payload: strips source code fields, stores in raw_events,
 * enqueues ingestion.normalize job, returns 200.
 * On invalid token: returns 401 immediately.
 *
 * @example curl
 * curl -X POST https://api.devpulse.io/api/v1/webhooks/gitlab/repo-uuid \
 *   -H "X-Gitlab-Token: <secret>" \
 *   -H "X-Gitlab-Event: Push Hook" \
 *   -H "Content-Type: application/json" \
 *   -d '{"object_kind":"push","commits":[...]}'
 */
export async function receiveGitlab(
  req:          Request,
  res:          Response,
  webhookSvc:   WebhooksService,
  rawEventsRepo: RawEventsRepository,
  reposRepo:    RepositoriesRepository,
  enqueueNormalize: (rawEventId: bigint, workspaceId: string) => Promise<void>,
): Promise<void> {
  const { repositoryId } = RepositoryIdParam.parse(req.params);

  const repo = await reposRepo.findByExternalId(repositoryId as RepositoryId);
  if (!repo) {
    res.status(401).json({ error: { code: 'WEBHOOK_SECRET_INVALID', message: 'Unauthorized.', details: {}, correlationId: (req.headers?.['x-correlation-id'] as string) ?? 'unknown' } });
    return;
  }

  const incomingToken = (req.headers?.['x-gitlab-token'] as string) ?? '';
  const eventHeader   = (req.headers?.['x-gitlab-event'] as string) ?? 'unknown';
  const deliveryId    = (req.headers?.['x-gitlab-event-uuid'] as string) ?? null;

  const webhookId = await resolveWebhookIdForRepo(repositoryId as RepositoryId, webhookSvc);
  if (!webhookId) {
    res.status(401).json({ error: { code: 'WEBHOOK_SECRET_INVALID', message: 'Unauthorized.', details: {}, correlationId: (req.headers?.['x-correlation-id'] as string) ?? 'unknown' } });
    return;
  }

  // Validate token BEFORE any processing (Rules §11.5.1)
  try {
    await webhookSvc.verifyGitlabToken(incomingToken, webhookId, repo.workspace_id, repo.id);
  } catch (err) {
    if (err instanceof AppError && err.code === 'WEBHOOK_SECRET_INVALID') {
      res.status(401).json({ error: { code: 'WEBHOOK_SECRET_INVALID', message: 'Unauthorized.', details: {}, correlationId: (req.headers?.['x-correlation-id'] as string) ?? 'unknown' } });
      return;
    }
    throw err;
  }

  const internalEventType = mapGitlabEventType(eventHeader, req.body as Record<string, unknown>);
  if (!internalEventType) {
    res.status(200).json({ received: true, processed: false, reason: 'unsupported_event_type' });
    return;
  }

  const strippedPayload = stripSourceCode(req.body) as Record<string, unknown>;

  const rawEvent = await rawEventsRepo.insert({
    workspaceId:     repo.workspace_id,
    repositoryId:    repo.id as string,
    integrationId:   repo.integration_id as string,
    platform:        'gitlab',
    eventType:       internalEventType,
    eventHeader:     eventHeader,   // original X-Gitlab-Event value (migration 0014)
    platformEventId: deliveryId ?? `gl-${Date.now()}`,
    rawPayload:      strippedPayload,
  });

  await enqueueNormalize(rawEvent.id, repo.workspace_id as string);
  await webhookSvc.recordDeliverySuccess(webhookId);

  res.status(200).json({ received: true, processed: true, raw_event_id: String(rawEvent.id) });
}

// ---------------------------------------------------------------------------
// Error handler
// ---------------------------------------------------------------------------

export function webhookReceiverErrorHandler(err: unknown, req: Request, res: Response): void {
  const cid = (req.headers?.['x-correlation-id'] as string) ?? 'unknown';
  if (err instanceof AppError) {
    // Never expose internal details on the public receiver endpoint
    res.status(err.status).json(buildErrorEnvelope(err, cid));
    return;
  }
  if (err instanceof z.ZodError) {
    res.status(400).json(buildErrorEnvelope(new AppError('VALIDATION_ERROR', { issues: err.issues }), cid));
    return;
  }
  res.status(500).json(buildErrorEnvelope(new AppError('INTERNAL_ERROR'), cid));
}

// ---------------------------------------------------------------------------
// Private helpers
// ---------------------------------------------------------------------------

/**
 * Resolves the active webhook ID for a repository.
 * Returns null when no registered webhook exists.
 * Uses a lightweight list call rather than a new repository method
 * to avoid coupling the controller to the webhooks repository directly.
 */
async function resolveWebhookIdForRepo(
  repositoryId: RepositoryId,
  webhookSvc:   WebhooksService,
): Promise<WebhookId | null> {
  const webhooks = await webhookSvc.listForRepository(repositoryId, '' as WorkspaceId);
  const active   = webhooks.find(w => w.registration_status === 'registered');
  return active ? active.id as WebhookId : null;
}

/**
 * Maps a GitHub X-GitHub-Event header + body action to DevPulse's internal event_type.
 * Returns null for events DevPulse does not process.
 *
 * All PRD §2.2 GitHub events are handled here:
 *   push (normal + force-push + tag), create (branch/tag), delete (branch),
 *   pull_request (opened/updated/merged/closed),
 *   pull_request_review (review submitted),
 *   pull_request_review_comment (inline review comment),
 *   issue_comment where issue is a PR (general PR comment).
 */
function mapGithubEventType(
  eventHeader: string,
  body:        Record<string, unknown>,
): string | null {
  switch (eventHeader) {
    case 'push': {
      const ref  = body['ref'] as string | undefined;
      const ZERO = '0000000000000000000000000000000000000000';
      const after = body['after'] as string | undefined;

      // Branch deletion via push (after = zero SHA) — we also receive a `delete` event;
      // only map it here if ref is a branch (refs/heads/...)
      if (after === ZERO && ref?.startsWith('refs/heads/')) return 'branch_deleted';

      // Force push: body.forced = true
      if (body['forced'] === true) return 'force_push';

      // Tag push: refs/tags/...
      if (ref?.startsWith('refs/tags/')) return 'tag_created';

      return 'push';
    }
    case 'create': {
      const refType = body['ref_type'];
      if (refType === 'branch') return 'branch_created';
      if (refType === 'tag')    return 'tag_created';
      return null;
    }
    case 'delete': {
      const refType = body['ref_type'];
      return refType === 'branch' ? 'branch_deleted' : null;
    }
    case 'pull_request': {
      const action = body['action'];
      if (action === 'opened')                              return 'pr_opened';
      if (action === 'synchronize' ||
          action === 'edited'      ||
          action === 'ready_for_review' ||
          action === 'converted_to_draft') return 'pr_updated';
      if (action === 'closed') {
        const merged = (body['pull_request'] as Record<string, unknown> | undefined)?.['merged'];
        return merged ? 'pr_merged' : 'pr_closed';
      }
      // All other PR actions (labeled, assigned, review_requested, etc.) — not tracked
      return null;
    }
    case 'pull_request_review':         return 'pr_review';
    // Inline review comments and replies — both map to pr_comment
    case 'pull_request_review_comment': return 'pr_comment';
    case 'issue_comment': {
      // Only track when the issue is a pull request
      const issue = body['issue'] as Record<string, unknown> | undefined;
      return issue?.['pull_request'] ? 'pr_comment' : null;
    }
    default:
      return null;
  }
}

/**
 * Maps a GitLab X-Gitlab-Event header to DevPulse's internal event_type.
 * Handles all event types from PRD §2.2 for GitLab.
 */
function mapGitlabEventType(
  eventHeader: string,
  body:        Record<string, unknown>,
): string | null {
  const kind = body['object_kind'] as string | undefined;
  const ZERO = '0000000000000000000000000000000000000000';

  switch (eventHeader) {
    case 'Push Hook': {
      const before = body['before'] as string | undefined;
      const after  = body['after']  as string | undefined;
      if (before === ZERO && after && after !== ZERO) return 'branch_created';
      if (before && before !== ZERO && after === ZERO)  return 'branch_deleted';
      // Force push: explicit flag (GitLab ≥ 15) or empty commits with non-empty range
      if (body['forced'] === true) return 'force_push';
      if ((body['total_commits_count'] as number) === 0 && before !== ZERO && after !== ZERO) return 'force_push';
      return 'push';
    }
    case 'Tag Push Hook': {
      const after = body['after'] as string | undefined;
      return (after && after !== ZERO) ? 'tag_created' : null;
    }
    case 'Merge Request Hook': {
      const attrs  = body['object_attributes'] as Record<string, unknown> | undefined;
      const action = attrs?.['action'];
      if (action === 'open')      return 'mr_opened';
      if (action === 'reopen')    return 'mr_updated';
      if (action === 'update')    return 'mr_updated';
      if (action === 'merge')     return 'mr_merged';
      if (action === 'close')     return 'mr_closed';
      // Approval events arrive as MR Hook with action = 'approved' / 'unapproved'
      if (action === 'approved')  return 'mr_review';
      if (action === 'unapproved') return 'mr_review';
      return null;
    }
    case 'Note Hook':
    case 'Confidential Note Hook': {
      // Only track notes on Merge Requests
      const noteableType = (body['object_attributes'] as Record<string, unknown> | undefined)?.['noteable_type'];
      return noteableType === 'MergeRequest' ? 'mr_comment' : null;
    }
    default:
      return null;
  }
}
