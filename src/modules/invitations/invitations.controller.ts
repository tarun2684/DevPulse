/**
 * Invitations + Consent controllers for Module 1.3.
 *
 * Route map (all under /api/v1):
 *   POST   /workspaces/:workspaceId/invitations          createInvitations
 *   GET    /workspaces/:workspaceId/invitations          listInvitations
 *   POST   /invitations/:token/accept                    acceptInvitation  (public)
 *   DELETE /invitations/:invitationId                    revokeInvitation  (admin)
 *   POST   /invitations/:invitationId/resend             resendInvitation  (admin)
 *   GET    /memberships/:membershipId/consent            getConsent
 *   PATCH  /memberships/:membershipId/consent            updateConsent     (developer only)
 *   GET    /workspaces/:workspaceId/members              listMembers       (admin/manager)
 *
 * Rules §8.1.5 — never return data outside the OpenAPI response schema.
 * Rules §8.3.1 — every request is validated with Zod at the controller boundary.
 * Rules §3.11  — no console.log; use structured logger.
 */

import { z }                          from 'zod';
import { AppError, buildErrorEnvelope } from '../../shared/errors/codes.js';
import type { Request, Response }     from '../http/types.js';
import type { InvitationsService }    from './invitations.service.js';
import type { ConsentService }        from '../consent/consent.service.js';
import type { MembershipsRepository } from '../memberships/memberships.repository.js';
import {
  CreateInvitationBodySchema,
  AcceptInvitationBodySchema,
} from './invitations.schemas.js';
import { UpdateConsentBodySchema }    from '../consent/consent.schemas.js';
import type {
  WorkspaceId, MembershipId, InvitationId, UserId,
} from '../../shared/types/branded.js';
import { pseudonymiseEmail } from '../../shared/utils/pseudonymise.js';

// ---------------------------------------------------------------------------
// Path param schemas  (Rules §8.3.2 — validate path params separately)
// ---------------------------------------------------------------------------
const WorkspaceIdParamSchema = z.object({
  workspaceId: z.string().uuid(),
});
const InvitationIdParamSchema = z.object({
  invitationId: z.string().uuid(),
});
const TokenParamSchema = z.object({
  token: z.string().min(43).max(128),
});
const MembershipIdParamSchema = z.object({
  membershipId: z.string().uuid(),
});

// ---------------------------------------------------------------------------
// Pagination cursor query param
// ---------------------------------------------------------------------------
const PaginationQuerySchema = z.object({
  cursor:    z.string().optional(),
  page_size: z.coerce.number().int().min(1).max(100).optional().default(50),
});

// ---------------------------------------------------------------------------
// POST /workspaces/:workspaceId/invitations
// Auth: admin (enforced by RbacGuard on the route registration)
// ---------------------------------------------------------------------------

/**
 * @openapi POST /api/v1/workspaces/{workspaceId}/invitations
 * Creates one invitation or a batch of invitations.
 * Returns a per-row result array; the HTTP status is 207 for mixed results
 * and 201 when all succeed.
 *
 * @example single
 * POST /api/v1/workspaces/ws-uuid/invitations
 * { "email": "alice@acme.com", "role": "developer" }
 *
 * @example bulk
 * POST /api/v1/workspaces/ws-uuid/invitations
 * [ { "email": "alice@acme.com", "role": "developer" },
 *   { "email": "bad-email", "role": "developer" } ]
 */
export async function createInvitations(
  req: Request,
  res: Response,
  invitationsService: InvitationsService,
): Promise<void> {
  const { workspaceId } = WorkspaceIdParamSchema.parse(req.params);
  const body            = CreateInvitationBodySchema.parse(req.body);
  const actorUserId     = req.user.userId as UserId;

  const result = await invitationsService.create(
    workspaceId as WorkspaceId,
    actorUserId,
    body,
  );

  const results = req.workspace.pseudonymise_names
    ? result.results.map((entry) => entry.ok
        ? { ...entry, email: null, data: { ...entry.data, email: null } }
        : { ...entry, email: null })
    : result.results;
  const allOk    = result.results.every(r => r.ok);
  const anyOk    = result.results.some(r => r.ok);
  const status   = allOk ? 201 : anyOk ? 207 : 400;
  res.status(status).json({ ...result, results });
}

// ---------------------------------------------------------------------------
// GET /workspaces/:workspaceId/invitations
// Auth: admin
// ---------------------------------------------------------------------------

/**
 * @openapi GET /api/v1/workspaces/{workspaceId}/invitations
 * Lists all invitations for the workspace with cursor pagination.
 *
 * @example
 * GET /api/v1/workspaces/ws-uuid/invitations?page_size=25
 */
export async function listInvitations(
  req: Request,
  res: Response,
  invitationsService: InvitationsService,
): Promise<void> {
  const { workspaceId } = WorkspaceIdParamSchema.parse(req.params);
  const { cursor, page_size } = PaginationQuerySchema.parse(req.query);

  let parsedCursor: { createdAt: Date; id: InvitationId } | undefined;
  if (cursor) {
    const raw = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    parsedCursor = { createdAt: new Date(raw.createdAt), id: raw.id as InvitationId };
  }

  const result = await invitationsService.list(
    workspaceId as WorkspaceId,
    page_size,
    parsedCursor,
  );
  const items = req.workspace.pseudonymise_names
    ? result.items.map((item) => ({ ...item, email: pseudonymiseEmail(item.email) }))
    : result.items;
  res.status(200).json({ ...result, items });
}

// ---------------------------------------------------------------------------
// POST /invitations/:token/accept
// Auth: PUBLIC (no AuthGuard on this route)
// ---------------------------------------------------------------------------

/**
 * @openapi POST /api/v1/invitations/{token}/accept
 * Public endpoint.  Developer accepts an invitation and sets their consent
 * level.  Issues a session token on success.
 *
 * @example
 * POST /api/v1/invitations/abc123.../accept
 * {
 *   "token": "abc123...",
 *   "metrics_consent": true,
 *   "ai_narrative_consent": false,
 *   "full_name": "Alice Nguyen",
 *   "password": "Secur3!Pass"
 * }
 */
export async function acceptInvitation(
  req: Request,
  res: Response,
  invitationsService: InvitationsService,
): Promise<void> {
  const { token } = TokenParamSchema.parse(req.params);
  const body = AcceptInvitationBodySchema.parse({ ...req.body, token });

  const result = await invitationsService.accept(body);

  // Set session as httpOnly cookie for web; also return in body for mobile clients
  res.cookie('devpulse_session', result.session_token, {
    httpOnly:  true,
    sameSite:  'strict',
    secure:    process.env['NODE_ENV'] !== 'development',
    maxAge:    7 * 24 * 60 * 60 * 1000, // 7 days default; "remember me" handled separately
  });

  res.status(201).json(result);
}

// ---------------------------------------------------------------------------
// DELETE /invitations/:invitationId
// Auth: admin
// ---------------------------------------------------------------------------

/**
 * @openapi DELETE /api/v1/invitations/{invitationId}
 * Revokes a pending invitation. Admin only.
 *
 * @example
 * DELETE /api/v1/invitations/inv-uuid
 * → 200 { ...invitationResponse, status: "revoked" }
 */
export async function revokeInvitation(
  req: Request,
  res: Response,
  invitationsService: InvitationsService,
): Promise<void> {
  const { invitationId } = InvitationIdParamSchema.parse(req.params);
  const workspaceId      = req.activeMembership.workspaceId as WorkspaceId;
  const actorUserId      = req.user.userId as UserId;

  const result = await invitationsService.revoke(
    invitationId as InvitationId,
    workspaceId,
    actorUserId,
  );
  res.status(200).json(req.workspace.pseudonymise_names
    ? { ...result, email: pseudonymiseEmail(result.email) }
    : result);
}

// ---------------------------------------------------------------------------
// POST /invitations/:invitationId/resend
// Auth: admin
// ---------------------------------------------------------------------------

/**
 * @openapi POST /api/v1/invitations/{invitationId}/resend
 * Generates a new token, resets expiry, and re-sends the invitation email.
 * Admin only; cannot pre-accept (Rules §4.4.2).
 *
 * @example
 * POST /api/v1/invitations/inv-uuid/resend
 * → 200 { ...invitationResponse, resent_count: 1, resent_at: "..." }
 */
export async function resendInvitation(
  req: Request,
  res: Response,
  invitationsService: InvitationsService,
): Promise<void> {
  const { invitationId } = InvitationIdParamSchema.parse(req.params);
  const workspaceId      = req.activeMembership.workspaceId as WorkspaceId;
  const actorUserId      = req.user.userId as UserId;

  const result = await invitationsService.resend(
    invitationId as InvitationId,
    workspaceId,
    actorUserId,
  );
  res.status(200).json(req.workspace.pseudonymise_names
    ? { ...result, email: pseudonymiseEmail(result.email) }
    : result);
}

// ---------------------------------------------------------------------------
// GET /memberships/:membershipId/consent
// Auth: developer (own) or admin
// ---------------------------------------------------------------------------

/**
 * @openapi GET /api/v1/memberships/{membershipId}/consent
 * Returns the consent state for a membership.
 * Developer may read their own state; admin may read any state in their workspace.
 *
 * @example
 * GET /api/v1/memberships/m-uuid/consent
 * → 200 { membership_id, state, metrics_consent, ai_narrative_consent, ... }
 */
export async function getConsent(
  req: Request,
  res: Response,
  consentService: ConsentService,
): Promise<void> {
  const { membershipId } = MembershipIdParamSchema.parse(req.params);

  // Developer can only read their own consent; admin can read any in workspace.
  // RBAC guard has already limited the route to ['admin', 'developer'].
  // Further scope: developer must own the membership.
  if (req.activeMembership.role === 'developer') {
    if (req.activeMembership.membershipId !== membershipId) {
      throw new AppError('FORBIDDEN_ROLE', { reason: 'Developers may only view their own consent.' });
    }
  }

  const state = await consentService.getConsentState(
    membershipId as MembershipId,
    req.activeMembership.workspaceId,
  );
  if (!state) throw new AppError('MEMBERSHIP_NOT_FOUND');

  res.status(200).json({
    membership_id:        state.membership_id,
    state:                state.state,
    metrics_consent:      state.metrics_consent,
    ai_narrative_consent: state.ai_narrative_consent,
    invited_at:           state.invited_at?.toISOString()         ?? null,
    accepted_at:          state.accepted_at?.toISOString()        ?? null,
    consent_granted_at:   state.consent_granted_at?.toISOString() ?? null,
    paused_at:            state.paused_at?.toISOString()          ?? null,
    updated_at:           state.updated_at.toISOString(),
  });
}

// ---------------------------------------------------------------------------
// PATCH /memberships/:membershipId/consent
// Auth: developer (own) ONLY — Rules §4.4.1
// ---------------------------------------------------------------------------

/**
 * @openapi PATCH /api/v1/memberships/{membershipId}/consent
 * Developer-only endpoint.  Updates consent scope flags, pauses, or resumes
 * tracking.  Admin/manager attempts return 403 CONSENT_SELF_ONLY.
 *
 * @example pause
 * PATCH /api/v1/memberships/m-uuid/consent
 * { "action": "pause" }
 *
 * @example grant metrics only
 * PATCH /api/v1/memberships/m-uuid/consent
 * { "action": "update", "metrics_consent": true, "ai_narrative_consent": false }
 *
 * @example resume with full consent
 * PATCH /api/v1/memberships/m-uuid/consent
 * { "action": "resume", "metrics_consent": true, "ai_narrative_consent": true }
 */
export async function updateConsent(
  req: Request,
  res: Response,
  consentService: ConsentService,
): Promise<void> {
  const { membershipId } = MembershipIdParamSchema.parse(req.params);
  const body             = UpdateConsentBodySchema.parse(req.body);
  const actorUserId      = req.user.userId as UserId;

  // Enforce developer-only (Rules §4.4.1 — reject any role that is not developer)
  if (req.activeMembership.role !== 'developer') {
    throw new AppError('CONSENT_SELF_ONLY');
  }
  if (req.activeMembership.membershipId !== membershipId) {
    throw new AppError('CONSENT_SELF_ONLY');
  }

  const updated = await consentService.updateConsent(
    membershipId as MembershipId,
    actorUserId,
    body,
  );

  res.status(200).json({
    membership_id:        updated.membership_id,
    state:                updated.state,
    metrics_consent:      updated.metrics_consent,
    ai_narrative_consent: updated.ai_narrative_consent,
    invited_at:           updated.invited_at?.toISOString()         ?? null,
    accepted_at:          updated.accepted_at?.toISOString()        ?? null,
    consent_granted_at:   updated.consent_granted_at?.toISOString() ?? null,
    paused_at:            updated.paused_at?.toISOString()          ?? null,
    updated_at:           updated.updated_at.toISOString(),
  });
}

// ---------------------------------------------------------------------------
// GET /workspaces/:workspaceId/members
// Auth: admin, manager
// ---------------------------------------------------------------------------

/**
 * @openapi GET /api/v1/workspaces/{workspaceId}/members
 * Returns all active members with their consent states.
 * Admin/manager only.  Applies pseudonymisation if workspace.pseudonymise = true.
 *
 * @example
 * GET /api/v1/workspaces/ws-uuid/members
 * → 200 { items: [{ membership_id, role, consent_state, metrics_consent, ... }] }
 */
export async function listMembers(
  req: Request,
  res: Response,
  membershipsRepo: MembershipsRepository,
  pseudonymise:    boolean,
): Promise<void> {
  const { workspaceId } = WorkspaceIdParamSchema.parse(req.params);

  const rows = await membershipsRepo.listWithConsentForWorkspace(workspaceId as WorkspaceId);

  const items = rows.map(r => ({
    membership_id:        r.membership_id,
    user_id:              r.user_id,
    role:                 r.role,
    membership_status:    r.membership_status,
    // Pseudonymisation (Rules §4.10.3): replace name/email with null when flag is on
    full_name:            pseudonymise ? null : r.full_name,
    email:                pseudonymise ? null : r.email,
    consent_state:        r.consent_state,
    metrics_consent:      r.metrics_consent,
    ai_narrative_consent: r.ai_narrative_consent,
    invited_at:           r.invited_at?.toISOString()         ?? null,
    accepted_at:          r.accepted_at?.toISOString()        ?? null,
    consent_granted_at:   r.consent_granted_at?.toISOString() ?? null,
    paused_at:            r.paused_at?.toISOString()          ?? null,
  }));

  res.status(200).json({ items });
}

// ---------------------------------------------------------------------------
// Global error handler (register once on the framework, not per controller)
// ---------------------------------------------------------------------------

/**
 * Converts AppError and validation errors into the standard envelope.
 * Unexpected errors are mapped to INTERNAL_ERROR — no stack traces in responses.
 * (Rules §8.4.4, §8.4.5)
 */
export function errorHandler(
  err: unknown,
  req: Request,
  res: Response,
): void {
  const correlationId: string = (req.headers?.['x-correlation-id'] as string) ?? 'unknown';

  if (err instanceof AppError) {
    res.status(err.status).json(buildErrorEnvelope(err, correlationId));
    return;
  }

  if (err instanceof z.ZodError) {
    const appErr = new AppError('VALIDATION_ERROR', { issues: err.issues });
    res.status(400).json(buildErrorEnvelope(appErr, correlationId));
    return;
  }

  // Unknown error — log internally, respond generically (Rules §8.4.5)
  const appErr = new AppError('INTERNAL_ERROR');
  res.status(500).json(buildErrorEnvelope(appErr, correlationId));
}
