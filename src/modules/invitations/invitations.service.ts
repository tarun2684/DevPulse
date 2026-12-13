/**
 * InvitationsService — orchestrates the full invitation lifecycle.
 *
 * Every mutating operation uses withTransaction() and writes an audit_log
 * entry in the same transaction (Rules §4.7.1).
 *
 * Token generation:
 *   - 32 random bytes → base64url string (raw token, emailed only)
 *   - SHA-256 hash stored in the DB (same pattern as sessions)
 *   - TTL: 72 hours on create, reset to 72 hours on resend
 *
 * Acceptance transaction order:
 *   1. Find + validate invitation by token hash
 *   2. Find or create user account
 *   3. markAccepted on invitation row
 *   4. insertOnAcceptance on memberships
 *   5. consentService.createOnAcceptance on consent_states
 *   6. audit_log write
 *   7. create session token (returned to caller)
 *   All in one withTransaction() call.
 */

import crypto from 'node:crypto';
import { AppError }                        from '../../shared/errors/codes.js';
import { getDeveloperLimit, nextTier }     from '../../shared/billing/plan-limits.js';
import type { DatabaseTransaction }        from '../../shared/db/types.js';
import type {
  WorkspaceId, UserId, MembershipId, InvitationId,
}                                          from '../../shared/types/branded.js';
import type { PlanResolver }               from '../../shared/billing/plan-limits.js';
import type { InvitationsRepository, InvitationRow } from './invitations.repository.js';
import type { MembershipsRepository }      from '../memberships/memberships.repository.js';
import type { ConsentService }             from '../consent/consent.service.js';
import type { AuditRepository }            from '../audit/audit.repository.js';
import type { UsersRepository }            from '../auth/users.repository.js';
import type { SessionsRepository }         from '../auth/sessions.repository.js';
import type {
  CreateInvitationBody,
  AcceptInvitationBody,
  InvitationResponse,
  BulkInviteResponse,
  AcceptInvitationResponse,
} from './invitations.schemas.js';
import { hashInvitationToken }             from '../../shared/utils/invitation-token.js';

/** Duration for which an invitation token is valid. */
const INVITATION_TTL_MS = 72 * 60 * 60 * 1000; // 72 hours

export class InvitationsService {
  constructor(
    private readonly invitationsRepo:  InvitationsRepository,
    private readonly membershipsRepo:  MembershipsRepository,
    private readonly consentService:   ConsentService,
    private readonly auditRepo:        AuditRepository,
    private readonly usersRepo:        UsersRepository,
    private readonly sessionsRepo:     SessionsRepository,
    private readonly withTransaction:  DatabaseTransaction,
    private readonly emailQueue:       { enqueue: (job: unknown) => Promise<void> },
    /**
     * Plan resolver for seat-limit enforcement (PRD §1.6, Rules §8.4.8).
     * Defaults to growth (unlimited) so existing callers need no changes.
     * Tests inject StubPlanResolver('free') to verify limit behaviour.
     */
    private readonly planResolver:     PlanResolver = { resolvePlan: async () => 'growth' },
  ) {}

  // ──────────────────────────────────────────────────────────────────────────
  // Create invitation(s)
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Creates one or more invitations.
   * Returns a bulk response with per-row success/error entries so the caller
   * can surface row-level errors without aborting the whole batch (PRD §1.6).
   *
   * @example
   * // Single
   * await invitationsService.create(workspaceId, actorUserId,
   *   { email: 'alice@co.com', role: 'developer' });
   *
   * @example
   * // Bulk
   * await invitationsService.create(workspaceId, actorUserId,
   *   [{ email: 'alice@co.com', role: 'developer' }, { email: 'bad-email', role: 'developer' }]);
   */
  async create(
    workspaceId: WorkspaceId,
    actorUserId: UserId,
    body:        CreateInvitationBody,
  ): Promise<BulkInviteResponse> {
    const entries = Array.isArray(body) ? body : [body];
    const results: BulkInviteResponse['results'] = [];

    // ── Seat limit enforcement (PRD §1.6, Rules §8.4.8) ───────────────────
    // Count committed seats = active members + pending non-expired invitations.
    // Rows that would exceed the limit get per-row PLAN_LIMIT_DEVELOPERS errors.
    const plan      = await this.planResolver.resolvePlan(workspaceId);
    const limit     = getDeveloperLimit(plan);
    const committed = limit === -1 ? 0 : await this.membershipsRepo.countCommittedSeats(workspaceId);
    const available = limit === -1 ? Infinity : limit - committed;

    let seatIdx = 0; // how many seats have been provisioned in this batch

    for (const entry of entries) {
      if (seatIdx >= available) {
        // This row would exceed the plan limit — return a structured error
        results.push({
          ok:      false,
          email:   entry.email,
          code:    'PLAN_LIMIT_DEVELOPERS',
          message: `Developer seat limit (${limit}) reached. Upgrade to ${nextTier(plan) ?? 'a higher'} plan.`,
        });
        continue;
      }

      try {
        const invitation = await this.#createOne(workspaceId, actorUserId, entry.email, entry.role);
        results.push({ ok: true, email: entry.email, data: this.#toResponse(invitation) });
        seatIdx++;
      } catch (err) {
        if (err instanceof AppError) {
          results.push({ ok: false, email: entry.email, code: err.code, message: err.message });
          // Do NOT increment seatIdx — a failed invite didn't consume a seat
        } else {
          throw err;
        }
      }
    }

    return { results };
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Accept invitation
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Processes invitation acceptance.
   * Single transaction: validates token → create/find user → create membership
   *   → create consent state → write audit → return session token.
   *
   * @example
   * const result = await invitationsService.accept({
   *   token: 'abc123...',
   *   metrics_consent: true,
   *   ai_narrative_consent: false,
   *   full_name: 'Bob Smith',
   *   password: 'S3cure!Pass',
   * });
   */
  async accept(body: AcceptInvitationBody): Promise<AcceptInvitationResponse> {
    const tokenHash = hashInvitationToken(body.token);
    const invitation = await this.invitationsRepo.findByTokenHash(tokenHash);

    if (!invitation) throw new AppError('INVITATION_NOT_FOUND');
    if (invitation.revoked_at)                    throw new AppError('INVITATION_REVOKED');
    if (invitation.accepted_at)                   throw new AppError('INVITATION_ALREADY_ACCEPTED');
    if (invitation.expires_at < new Date())        throw new AppError('INVITATION_EXPIRED');

    return this.withTransaction(async (tx) => {
      // 1. Find or create user account
      const existingUser = await this.usersRepo.findByEmail(invitation.email);
      let userId: UserId;
      if (!existingUser) {
        if (!body.full_name) {
          throw new AppError('VALIDATION_ERROR', { field: 'full_name', message: 'Required for new accounts.' });
        }
        const createdUser = await this.usersRepo.createFromInvitation(
          { email: invitation.email, fullName: body.full_name, password: body.password ?? null },
          tx,
        );
        userId = createdUser.id as UserId;
      } else {
        userId = existingUser.id as UserId;
      }

      // 2. Mark invitation accepted
      const accepted = await this.invitationsRepo.markAccepted(invitation.id, tx);
      if (!accepted) throw new AppError('INVITATION_EXPIRED'); // race: someone else accepted first

      // 3. Create membership
      const membership = await this.membershipsRepo.insertOnAcceptance(
        {
          workspaceId: invitation.workspace_id,
          userId,
          role:        invitation.role,
          invitedBy:   invitation.created_by,
        },
        tx,
      );

      // 4. Create consent state (includes audit write — Rules §4.7.1)
      const consentRow = await this.consentService.createOnAcceptance(
        membership.id as MembershipId,
        invitation.workspace_id,
        userId,
        body.metrics_consent,
        body.ai_narrative_consent,
        /* invitedAt = */ null, // recorded on invitation creation, not here
        tx as Parameters<typeof this.consentService.createOnAcceptance>[6],
      );

      // 5. Audit the invitation acceptance itself
      await this.auditRepo.insert(
        {
          workspaceId:  invitation.workspace_id,
          actorUserId:  userId,
          actionType:   'invitation.accepted',
          targetType:   'invitation',
          targetId:     invitation.id,
          priorState:   null,
          newState:     { invitation_id: invitation.id, membership_id: membership.id },
          metadata:     { email: invitation.email, role: invitation.role },
        },
        tx,
      );

      // 6. Create session (developer is now logged in)
      const sessionToken = await this.sessionsRepo.createSession(userId, tx);

      return {
        membership_id:        membership.id as string,
        workspace_id:         invitation.workspace_id as string,
        role:                 invitation.role,
        consent_state:        consentRow.state as 'accepted_no_consent' | 'individual_consent',
        metrics_consent:      consentRow.metrics_consent,
        ai_narrative_consent: consentRow.ai_narrative_consent,
        session_token:        sessionToken,
      };
    });
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Revoke invitation
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Admin revokes a pending invitation. Idempotent on already-revoked.
   * Returns the updated row.
   */
  async revoke(
    invitationId: InvitationId,
    workspaceId:  WorkspaceId,
    actorUserId:  UserId,
  ): Promise<InvitationResponse> {
    const existing = await this.invitationsRepo.findById(invitationId, workspaceId);
    if (!existing)                   throw new AppError('INVITATION_NOT_FOUND');
    if (existing.accepted_at)        throw new AppError('INVITATION_ALREADY_ACCEPTED');

    return this.withTransaction(async (tx) => {
      const revoked = await this.invitationsRepo.revoke(invitationId, workspaceId, tx);
      if (!revoked) throw new AppError('INVITATION_NOT_FOUND'); // race

      await this.auditRepo.insert(
        {
          workspaceId,
          actorUserId,
          actionType:  'invitation.revoked',
          targetType:  'invitation',
          targetId:    invitationId,
          priorState:  { status: 'pending' },
          newState:    { status: 'revoked', revoked_at: revoked.revoked_at?.toISOString() },
          metadata:    { email: revoked.email },
        },
        tx,
      );

      return this.#toResponse(revoked);
    });
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Resend invitation
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Admin resends an invitation: generates a new token, resets the expiry,
   * increments resent_count, and queues a new email (Rules §4.4.2 — admin
   * may resend; cannot pre-accept).
   */
  async resend(
    invitationId: InvitationId,
    workspaceId:  WorkspaceId,
    actorUserId:  UserId,
  ): Promise<InvitationResponse> {
    const existing = await this.invitationsRepo.findById(invitationId, workspaceId);
    if (!existing)            throw new AppError('INVITATION_NOT_FOUND');
    if (existing.accepted_at) throw new AppError('INVITATION_ALREADY_ACCEPTED');
    if (existing.revoked_at)  throw new AppError('INVITATION_REVOKED');

    const { rawToken, tokenHash, expiresAt } = this.#generateToken();

    const updated = await this.withTransaction(async (tx) => {
      const row = await this.invitationsRepo.regenerateToken(
        invitationId, workspaceId, tokenHash, expiresAt, tx,
      );
      if (!row) throw new AppError('INVITATION_NOT_FOUND');

      await this.auditRepo.insert(
        {
          workspaceId,
          actorUserId,
          actionType:  'invitation.resent',
          targetType:  'invitation',
          targetId:    invitationId,
          priorState:  { resent_count: existing.resent_count },
          newState:    { resent_count: row.resent_count, resent_at: row.resent_at?.toISOString() },
          metadata:    { email: row.email },
        },
        tx,
      );

      return row;
    });

    // Queue email AFTER the transaction commits (Rules §5.4.3 — no I/O inside tx)
    await this.emailQueue.enqueue({
      type:        'invitation',
      email:       updated.email,
      role:        updated.role,
      workspaceId,
      rawToken,
      expiresAt:   updated.expires_at,
    });

    return this.#toResponse(updated);
  }

  // ──────────────────────────────────────────────────────────────────────────
  // List
  // ──────────────────────────────────────────────────────────────────────────

  async list(
    workspaceId: WorkspaceId,
    pageSize    = 50,
    cursor?: { createdAt: Date; id: InvitationId },
  ): Promise<{ items: InvitationResponse[]; nextCursor: string | null }> {
    const rows = await this.invitationsRepo.list(workspaceId, pageSize + 1, cursor);
    const hasMore = rows.length > pageSize;
    const items   = rows.slice(0, pageSize);

    let nextCursor: string | null = null;
    if (hasMore) {
      const last = items[items.length - 1];
      if (last) {
        nextCursor = Buffer.from(
          JSON.stringify({ createdAt: last.created_at, id: last.id }),
        ).toString('base64url');
      }
    }

    return {
      items:      items.map(r => this.#toResponse(r as InvitationRow)),
      nextCursor,
    };
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Private helpers
  // ──────────────────────────────────────────────────────────────────────────

  async #createOne(
    workspaceId: WorkspaceId,
    actorUserId: UserId,
    email:       string,
    role:        'admin' | 'manager' | 'developer',
  ): Promise<InvitationRow> {
    const { rawToken, tokenHash, expiresAt } = this.#generateToken();

    const row = await this.withTransaction(async (tx) => {
      const invitation = await this.invitationsRepo.insert(
        { workspaceId, email, role, tokenHash, expiresAt, createdBy: actorUserId },
        tx,
      );

      await this.auditRepo.insert(
        {
          workspaceId,
          actorUserId,
          actionType:  'invitation.created',
          targetType:  'invitation',
          targetId:    invitation.id,
          priorState:  null,
          newState:    { invitation_id: invitation.id, email, role },
          metadata:    { email, role },
        },
        tx,
      );

      return invitation;
    });

    // Queue email after commit
    await this.emailQueue.enqueue({
      type:        'invitation',
      email,
      role,
      workspaceId,
      rawToken,
      expiresAt,
    });

    return row;
  }

  /** Generates a cryptographically random token and its SHA-256 hash. */
  #generateToken(): { rawToken: string; tokenHash: string; expiresAt: Date } {
    const rawBytes = crypto.randomBytes(32);
    const rawToken = rawBytes.toString('base64url');
    const tokenHash = hashInvitationToken(rawToken);
    const expiresAt = new Date(Date.now() + INVITATION_TTL_MS);
    return { rawToken, tokenHash, expiresAt };
  }

  #toResponse(row: InvitationRow | Omit<InvitationRow, 'token_hash'>): InvitationResponse {
    const now = new Date();
    let status: InvitationResponse['status'];
    if (row.accepted_at)         status = 'accepted';
    else if (row.revoked_at)     status = 'revoked';
    else if (row.expires_at < now) status = 'expired';
    else                          status = 'pending';

    return {
      id:           row.id as string,
      workspace_id: row.workspace_id as string,
      email:        row.email,
      role:         row.role,
      status,
      expires_at:   row.expires_at.toISOString(),
      resent_count: row.resent_count,
      resent_at:    row.resent_at?.toISOString() ?? null,
      accepted_at:  row.accepted_at?.toISOString() ?? null,
      revoked_at:   row.revoked_at?.toISOString() ?? null,
      created_at:   row.created_at.toISOString(),
    };
  }
}
