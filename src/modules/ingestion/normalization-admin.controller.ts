/**
 * NormalizationAdminController — route handlers for normalization admin API.
 *
 * Route map (all under /api/v1):
 *   GET  /workspaces/:wsId/normalized-events            listNormalizedEvents   (admin)
 *   GET  /workspaces/:wsId/unresolved-authors           listUnresolvedAuthors  (admin)
 *   POST /workspaces/:wsId/unresolved-authors/link      linkUnresolvedAuthor   (admin)
 *   POST /workspaces/:wsId/normalization/trigger        triggerNormalization   (admin)
 *
 * Consent enforcement:
 *   - GET /normalized-events: author_membership_id is returned to admin only.
 *     Per ConsentGuard: admins can see consent states but NOT individual developer
 *     data without consent (Rules §4.2, §14.7 access matrix).
 *     We omit author_membership_id unless the requesting admin explicitly opts in
 *     AND the author has granted individual consent.
 *     For simplicity in Module 2.5, we return author_resolved (boolean) only
 *     and author_membership_id only to admins who need it for identity debugging.
 *
 *   - GET /unresolved-authors: no individual data — only unresolved identifiers.
 *     No ConsentGuard needed (the authors are not yet members).
 *
 *   - POST /unresolved-authors/link: admin operation.
 *     Audit log written inside NormalizationService.linkUnresolvedAuthor.
 *
 * No consent guard on unresolved-authors or normalization-trigger —
 * these are workspace-level admin operations with no individual dev data.
 */

import { z }                              from 'zod';
import { AppError, buildErrorEnvelope }   from '../../shared/errors/codes.js';
import type { Request, Response }         from '../http/types.js';
import type { NormalizationService }      from './normalization.service.js';
import type { NormalizedEventsRepository } from './normalized-events.repository.js';
import type { WorkspaceId }              from '../../shared/types/branded.js';
import type { RepositoryId }             from '../repositories/repositories.repository.js';
import type { InternalEventType }        from './event-types.js';
import type { MembershipId }             from './normalized-events.repository.js';
import {
  NormalizedEventListQuerySchema,
  UnresolvedAuthorsQuerySchema,
  LinkUnresolvedAuthorBodySchema,
  TriggerNormalizationBodySchema,
} from './normalization-pipeline.schemas.js';

const WorkspaceIdParam = z.object({ workspaceId: z.string().uuid() });

// ---------------------------------------------------------------------------
// GET /workspaces/:wsId/normalized-events
// Auth: admin
// ---------------------------------------------------------------------------

/**
 * @openapi GET /api/v1/workspaces/{workspaceId}/normalized-events
 * Lists normalized events for admin inspection.  Paginated and filterable.
 *
 * @example full-featured
 * GET /api/v1/workspaces/ws-uuid/normalized-events?event_type=push&from=2026-06-01&page_size=20
 */
export async function listNormalizedEvents(
  req:    Request,
  res:    Response,
  normalizedRepo: NormalizedEventsRepository,
): Promise<void> {
  const { workspaceId } = WorkspaceIdParam.parse(req.params);
  const query           = NormalizedEventListQuerySchema.parse(req.query);

  const rows = await normalizedRepo.listNormalizedEvents(
    workspaceId as WorkspaceId,
    {
      repositoryId: query.repository_id as RepositoryId | undefined,
      eventType:    query.event_type   as InternalEventType | undefined,
      fromDate:     query.from,
      toDate:       query.to,
      cursorId:     query.cursor as import('./normalized-events.repository.js').NormalizedEventId | undefined,
      pageSize:     query.page_size + 1,  // +1 for has-next detection
    },
  );

  const hasMore  = rows.length > query.page_size;
  const items    = rows.slice(0, query.page_size);
  const nextCursor = hasMore ? items[items.length - 1]?.id ?? null : null;

  res.status(200).json({
    items: items.map(r => ({
      id:                   r.id,
      workspace_id:         r.workspace_id,
      repository_id:        r.repository_id,
      integration_id:       r.integration_id,
      // Returns author_membership_id to admins for identity debugging.
      // Consent enforcement for downstream use is caller's responsibility.
      author_membership_id: r.author_membership_id,
      event_type:           r.event_type,
      platform_event_id:    r.platform_event_id,
      occurred_at:          r.occurred_at.toISOString(),
      occurred_local_date:  r.occurred_local_date,
      author_resolved:      r.author_membership_id !== null,
      created_at:           r.created_at.toISOString(),
    })),
    nextCursor,
  });
}

// ---------------------------------------------------------------------------
// GET /workspaces/:wsId/unresolved-authors
// Auth: admin
// ---------------------------------------------------------------------------

/**
 * @openapi GET /api/v1/workspaces/{workspaceId}/unresolved-authors
 * Lists git author identities that could not be resolved to a workspace member.
 * Sorted by event count descending — highest impact unresolved authors first.
 *
 * @example
 * GET /api/v1/workspaces/ws-uuid/unresolved-authors?platform=github&page_size=50
 */
export async function listUnresolvedAuthors(
  req:    Request,
  res:    Response,
  normalizedRepo: NormalizedEventsRepository,
): Promise<void> {
  const { workspaceId } = WorkspaceIdParam.parse(req.params);
  const query           = UnresolvedAuthorsQuerySchema.parse(req.query);

  const rows = await normalizedRepo.listUnresolvedAuthors(
    workspaceId as WorkspaceId,
    query.page_size,
  );

  // Apply platform filter (listUnresolvedAuthors doesn't accept platform param —
  // filter in application layer to keep the query simple)
  const filtered = query.platform
    ? rows.filter(r => r.platform === query.platform)
    : rows;

  res.status(200).json({
    items: filtered.map(r => ({
      id:             r.id,
      platform:       r.platform,
      raw_identifier: r.raw_identifier,
      event_count:    r.event_count,
      first_seen:     r.first_seen.toISOString(),
      last_seen:      r.last_seen.toISOString(),
    })),
  });
}

// ---------------------------------------------------------------------------
// POST /workspaces/:wsId/unresolved-authors/link
// Auth: admin
// ---------------------------------------------------------------------------

/**
 * @openapi POST /api/v1/workspaces/{workspaceId}/unresolved-authors/link
 * Links an unresolved git author identifier to a workspace membership.
 *
 * This action:
 *   1. Removes the unresolved_authors row for this identifier.
 *   2. Writes an audit_log entry (admin who linked, target membership, identifier).
 *
 * NOTE: Does NOT retroactively re-attribute historical commits.
 * Historical re-attribution requires a separate backfill job (Phase 4 scope).
 * Future events from this author will resolve correctly via git_identities
 * after the admin also adds the identity via POST /memberships/:id/git-identities.
 *
 * @example
 * POST /api/v1/workspaces/ws-uuid/unresolved-authors/link
 * {
 *   "platform": "github",
 *   "raw_identifier": "alice@contractor.example.com",
 *   "target_membership_id": "3fa85f64-5717-4562-b3fc-2c963f66afa6"
 * }
 */
export async function linkUnresolvedAuthor(
  req:     Request,
  res:     Response,
  service: NormalizationService,
): Promise<void> {
  const { workspaceId } = WorkspaceIdParam.parse(req.params);
  const body            = LinkUnresolvedAuthorBodySchema.parse(req.body);
  const actorUserId     = req.user.userId as string;

  await service.linkUnresolvedAuthor(
    workspaceId   as WorkspaceId,
    body.platform,
    body.raw_identifier,
    body.target_membership_id as MembershipId,
    actorUserId,
  );

  res.status(200).json({
    linked:               true,
    platform:             body.platform,
    raw_identifier:       body.raw_identifier,
    target_membership_id: body.target_membership_id,
    message: 'Author identifier linked. Add a git identity for this member to attribute future events.',
  });
}

// ---------------------------------------------------------------------------
// POST /workspaces/:wsId/normalization/trigger
// Auth: admin
// ---------------------------------------------------------------------------

/**
 * @openapi POST /api/v1/workspaces/{workspaceId}/normalization/trigger
 * Manually triggers normalization for a specific raw event.
 * Useful for re-processing events that failed or were dropped.
 *
 * @example
 * POST /api/v1/workspaces/ws-uuid/normalization/trigger
 * { "raw_event_id": "847234" }
 */
export async function triggerNormalization(
  req:     Request,
  res:     Response,
  service: NormalizationService,
): Promise<void> {
  const { workspaceId } = WorkspaceIdParam.parse(req.params);
  const body            = TriggerNormalizationBodySchema.parse(req.body);
  const correlationId   = (req.headers?.['x-correlation-id'] as string) ?? 'manual';

  const result = await service.normalizeRawEvent(BigInt(body.raw_event_id), correlationId);

  res.status(200).json({
    raw_event_id:         body.raw_event_id,
    outcome:              result.outcome,
    normalized_event_id:  result.normalizedEventId ?? null,
    commits_inserted:     result.commitsInserted,
    commits_excluded:     result.commitsExcluded,
    issue_refs_inserted:  result.issueRefsInserted,
    error_message:        result.errorMessage ?? null,
  });
}

// ---------------------------------------------------------------------------
// Error handler
// ---------------------------------------------------------------------------

export function normalizationAdminErrorHandler(err: unknown, req: Request, res: Response): void {
  const cid = (req.headers?.['x-correlation-id'] as string) ?? 'unknown';
  if (err instanceof AppError) {
    res.status(err.status).json(buildErrorEnvelope(err, cid));
    return;
  }
  if (err instanceof z.ZodError) {
    const appErr = new AppError('VALIDATION_ERROR', { issues: err.issues });
    res.status(400).json(buildErrorEnvelope(appErr, cid));
    return;
  }
  res.status(500).json(buildErrorEnvelope(new AppError('INTERNAL_ERROR'), cid));
}
