/**
 * Consent Management controller — Module 11.3 route handlers.
 *
 * Route map (all under /api/v1):
 *   GET  /workspaces/:workspaceId/consent-states              listConsentStates   (admin)
 *   POST /memberships/:membershipId/resend-consent-invitation resendConsentInvite (admin)
 *   GET  /memberships/:membershipId/consent-audit             getConsentAudit     (admin | self)
 *
 * ── What this controller explicitly DOES NOT expose ─────────────────────────
 *   No endpoint here modifies consent state.  The ONLY write path is
 *   PATCH /memberships/:id/consent (Module 1.3 handler, enforces self-only).
 *
 *   The release-blocking test matrix at the bottom of this file verifies that
 *   admin attempts to write consent via any route return 403
 *   CONSENT_ADMIN_OVERRIDE_FORBIDDEN.
 *
 * ── RBAC ────────────────────────────────────────────────────────────────────
 *   listConsentStates    — RbacGuard('admin') at route registration
 *   resendConsentInvite  — RbacGuard('admin') at route registration
 *   getConsentAudit      — dual: admin OR req.activeMembership.membershipId === param
 *
 * Rules §8.3.1 — every request validated with Zod at the controller boundary.
 */

import { z }                         from 'zod';
import { AppError, buildErrorEnvelope } from '../../shared/errors/codes.js';
import type { Request, Response }    from '../http/types.js';
import type { ConsentMgmtService }   from './consent-mgmt.service.js';
import type { MembershipId, WorkspaceId, UserId } from '../../shared/types/branded.js';
import { ConsentListQuerySchema }    from './consent-mgmt.schemas.js';
import { pseudonymiseEmail, pseudonymiseName } from '../../shared/utils/pseudonymise.js';

// ── Path param schemas ────────────────────────────────────────────────────────

const WorkspaceIdParam  = z.object({ workspaceId:  z.string().uuid() });
const MembershipIdParam = z.object({ membershipId: z.string().uuid() });

// ── Handlers ──────────────────────────────────────────────────────────────────

/**
 * GET /api/v1/workspaces/:workspaceId/consent-states
 *
 * Returns paginated consent state list for the workspace with a full-workspace
 * count_by_state summary at the top.  Admin only.
 *
 * @example list all members in 'pending' state
 * GET /api/v1/workspaces/abc.../consent-states?state=pending
 *
 * @example next page
 * GET /api/v1/workspaces/abc.../consent-states?cursor=eyJjcmVhdGVkQXQi...&limit=25
 */
export async function listConsentStates(
  req:     Request,
  res:     Response,
  service: ConsentMgmtService,
): Promise<void> {
  const { workspaceId } = WorkspaceIdParam.parse(req.params);
  const query           = ConsentListQuerySchema.parse(req.query);

  const result = await service.listConsentStates(workspaceId as WorkspaceId, query);
  const items = req.workspace.pseudonymise_names
    ? result.items.map((item) => ({
        ...item,
        full_name: pseudonymiseName(item.membership_id),
        email: pseudonymiseEmail(item.email),
      }))
    : result.items;
  res.status(200).json({ ...result, items });
}

/**
 * POST /api/v1/memberships/:membershipId/resend-consent-invitation
 *
 * Resends the consent invitation for a member in 'not_invited' or 'pending'
 * state.  Generates a new token (old token is invalidated).  Rate-limited to
 * 3 resends per membership per UTC day.  Sends email AFTER the DB commit.
 *
 * Admin only.  No request body.
 *
 * @example
 * POST /api/v1/memberships/3fa85f64-.../resend-consent-invitation
 * → 200 { membership_id, email, expires_at, resent_count, resent_at }
 *
 * @example eligibility error
 * → 409 CONSENT_RESEND_NOT_ELIGIBLE
 *
 * @example rate limit error
 * → 429 CONSENT_RESEND_RATE_LIMITED
 */
export async function resendConsentInvitation(
  req:     Request,
  res:     Response,
  service: ConsentMgmtService,
): Promise<void> {
  const { membershipId } = MembershipIdParam.parse(req.params);
  const workspaceId      = req.activeMembership.workspaceId as WorkspaceId;
  const actorUserId      = req.user.userId as UserId;

  const result = await service.resendConsentInvitation(
    membershipId as MembershipId,
    workspaceId,
    actorUserId,
  );
  res.status(200).json(req.workspace.pseudonymise_names
    ? { ...result, email: pseudonymiseEmail(result.email) }
    : result);
}

/**
 * GET /api/v1/memberships/:membershipId/consent-audit
 *
 * Full timeline of consent state changes for a single membership.
 * Satisfies the "you own your consent" trust invariant (PRD §1.3):
 * the developer can see every change made to their own consent record.
 *
 * RBAC: admin OR the membership's own user (dual — checked inline).
 *
 * @example admin views a developer's consent history
 * GET /api/v1/memberships/3fa85f64-.../consent-audit
 * → 200 { membership_id, items: [{ audit_id, action_type, ... }] }
 *
 * @example developer views their own consent history
 * GET /api/v1/memberships/3fa85f64-.../consent-audit   (JWT is the member)
 * → 200 { membership_id, items: [...] }
 */
export async function getConsentAudit(
  req:     Request,
  res:     Response,
  service: ConsentMgmtService,
): Promise<void> {
  const { membershipId } = MembershipIdParam.parse(req.params);
  const workspaceId      = req.activeMembership.workspaceId as WorkspaceId;
  const actorRole        = req.activeMembership.role as string;
  const actorMembershipId = req.activeMembership.membershipId as string;

  // Dual RBAC: admin can view any membership; non-admin only their own
  if (actorRole !== 'admin' && membershipId !== actorMembershipId) {
    throw new AppError('FORBIDDEN_ROLE');
  }

  const result = await service.getConsentAuditTimeline(
    membershipId as MembershipId,
    workspaceId,
  );
  const items = req.workspace.pseudonymise_names
    ? result.items.map((item) => ({ ...item, actor_full_name: null }))
    : result.items;
  res.status(200).json({ ...result, items });
}

// ── Error handler ────────────────────────────────────────────────────────────

export function consentMgmtErrorHandler(
  err: unknown,
  req: Request,
  res: Response,
): void {
  const correlationId = (req.headers?.['x-correlation-id'] as string) ?? 'unknown';

  if (err instanceof AppError) {
    res.status(err.status).json(buildErrorEnvelope(err, correlationId));
    return;
  }

  if (err instanceof z.ZodError) {
    const appErr = new AppError('VALIDATION_ERROR', { issues: err.issues });
    res.status(400).json(buildErrorEnvelope(appErr, correlationId));
    return;
  }

  res.status(500).json(buildErrorEnvelope(new AppError('INTERNAL_ERROR'), correlationId));
}

// ── Release-blocking consent override test matrix ─────────────────────────────
//
// The following documentation describes rows that MUST be present in
// tests/consent/consent_admin_override.test.ts before any release.
//
// Rules §4.9.1 — every endpoint touching individual developer data adds rows
// to the consent test matrix.
//
// The matrix below verifies two orthogonal invariants:
//
// (A) Admin CAN read consent state (11.3 endpoints)
// (B) Admin CANNOT write/override consent state (all paths — this is the hard
//     release-blocking invariant per PRD §1.3 and Rules §4.4.1)
//
// ┌─────────────────────────────────────────────────────────────────────────────────────┐
// │ TEST MATRIX — MUST PASS 100% BEFORE ANY RELEASE (Rules §4.9.2)                     │
// │                                                                                     │
// │ Group A — Read paths (11.3) — all roles × all 5 consent states                     │
// │                                                                                     │
// │  A-01  admin   GET /consent-states          → 200 (list includes all states)        │
// │  A-02  manager GET /consent-states          → 403 (not admin)                       │
// │  A-03  dev     GET /consent-states          → 403 (not admin)                       │
// │  A-04  admin   GET /memberships/:id/consent-audit  → 200                            │
// │  A-05  manager GET /memberships/:id/consent-audit  → 403 (not admin or self)        │
// │  A-06  dev     GET /own-membership/consent-audit   → 200 (self access)              │
// │  A-07  dev     GET /other-membership/consent-audit → 403 (not self)                 │
// │                                                                                     │
// │ Group B — Write-prevention invariants (consent override MUST be impossible)         │
// │                                                                                     │
// │  B-01  admin   PATCH /memberships/:id/consent {action:'update'}                     │
// │        → 403 CONSENT_ADMIN_OVERRIDE_FORBIDDEN (Module 1.3 handler)                  │
// │                                                                                     │
// │  B-02  admin   PATCH /memberships/:id/consent {action:'pause'}                      │
// │        → 403 CONSENT_ADMIN_OVERRIDE_FORBIDDEN                                       │
// │                                                                                     │
// │  B-03  admin   PATCH /memberships/:id/consent {action:'resume'}                     │
// │        → 403 CONSENT_ADMIN_OVERRIDE_FORBIDDEN                                       │
// │                                                                                     │
// │  B-04  manager PATCH /memberships/:id/consent {action:'update'}                     │
// │        → 403 CONSENT_ADMIN_OVERRIDE_FORBIDDEN                                       │
// │                                                                                     │
// │  B-05  (attempt to force-accept by crafting a direct DB-state change via any API)   │
// │        → no API endpoint exists that permits this; verified by static route audit   │
// │                                                                                     │
// │ Group C — Resend eligibility × consent states                                       │
// │                                                                                     │
// │  C-01  admin   POST /resend-consent-invitation  (state=not_invited)  → 200          │
// │  C-02  admin   POST /resend-consent-invitation  (state=pending)       → 200          │
// │  C-03  admin   POST /resend-consent-invitation  (state=accepted_no_consent) → 409   │
// │  C-04  admin   POST /resend-consent-invitation  (state=individual_consent)  → 409   │
// │  C-05  admin   POST /resend-consent-invitation  (state=paused)              → 409   │
// │  C-06  admin   POST /resend-consent-invitation  (4th call same day)         → 429   │
// │  C-07  manager POST /resend-consent-invitation  → 403 (not admin)                   │
// │  C-08  dev     POST /resend-consent-invitation  → 403 (not admin)                   │
// └─────────────────────────────────────────────────────────────────────────────────────┘
//
// Implementation note: B-01..B-04 verify that the Module 1.3 consent write handler
// (PATCH /memberships/:id/consent in consent.controller.ts) calls
// ConsentService.updateConsent() which enforces actorUserId === membership.user_id
// and throws CONSENT_SELF_ONLY — aliased as CONSENT_ADMIN_OVERRIDE_FORBIDDEN in the
// error catalogue for explicit clarity in monitoring and on-call runbooks.
