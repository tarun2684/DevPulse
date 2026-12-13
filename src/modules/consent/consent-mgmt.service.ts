/**
 * ConsentMgmtService — admin-facing consent management operations (Module 11.3).
 *
 * What this service does:
 *   - listConsentStates: paginated workspace consent view for admin
 *   - resendConsentInvitation: rotate invitation token + resend email
 *   - getConsentAuditTimeline: per-membership consent history (admin + self)
 *
 * What this service explicitly CANNOT do:
 *   - Change, override, or force-accept any consent state.
 *   - Access consent state write methods — those live in ConsentService and
 *     enforce req.user.id === membership.user_id (Rules §4.4.1).
 *
 * Rules:
 * §4.4.1  — consent writes are refused; only ConsentService.updateConsent() writes.
 * §4.7.1  — audit log written in same transaction as token rotation.
 * §5.4.3  — email send happens AFTER transaction commits (no I/O inside tx).
 * §12.3   — resend is idempotent on the same token (invitations dedup by active index).
 */

import { randomBytes }           from 'node:crypto';
import { AppError }              from '../../shared/errors/codes.js';
import type { DatabaseTransaction } from '../../shared/db/types.js';
import type { WorkspaceId, MembershipId, UserId } from '../../shared/types/branded.js';
import type { ConsentMgmtRepository }             from './consent-mgmt.repository.js';
import type { ConsentRepository }                 from './consent.repository.js';
import type { AuditRepository }                   from '../audit/audit.repository.js';
import type { MembershipsRepository }             from '../memberships/memberships.repository.js';
import type {
  ConsentListQuery,
  ConsentListResponse,
  ConsentListItem,
  ConsentSummary,
  ResendConsentInvitationResponse,
  ConsentAuditTimelineResponse,
} from './consent-mgmt.schemas.js';

// ---------------------------------------------------------------------------
// Injected interfaces (no concrete imports — Rules §7.5)
// ---------------------------------------------------------------------------

/** Hashes high-entropy invitation tokens with SHA-256, matching acceptance. */
export interface TokenHasher {
  hash(raw: string): Promise<string>;
}

/** Sends the consent invitation email for a membership. */
export interface ConsentInvitationMailer {
  sendConsentInvitation(options: {
    toEmail:      string;
    membershipId: string;
    rawToken:     string;
    expiresAt:    Date;
    workspaceId:  string;
  }): Promise<void>;
}

// ---------------------------------------------------------------------------
// Cursor helpers
// ---------------------------------------------------------------------------

const RESEND_DAILY_LIMIT = 3;
const INVITATION_TTL_MS  = 72 * 60 * 60 * 1000; // 72 hours

function encodeCursor(createdAt: Date, id: string): string {
  const payload = JSON.stringify({ createdAt: createdAt.toISOString(), id });
  return Buffer.from(payload).toString('base64url');
}

function decodeCursor(cursor: string): { createdAt: Date; id: string } | null {
  try {
    const payload = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
      createdAt: string;
      id: string;
    };
    return { createdAt: new Date(payload.createdAt), id: payload.id };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export class ConsentMgmtService {
  constructor(
    private readonly mgmtRepo:       ConsentMgmtRepository,
    private readonly consentRepo:    ConsentRepository,
    private readonly membershipsRepo: MembershipsRepository,
    private readonly auditRepo:      AuditRepository,
    private readonly tokenHasher:    TokenHasher,
    private readonly mailer:         ConsentInvitationMailer,
    private readonly withTransaction: DatabaseTransaction,
  ) {}

  // ──────────────────────────────────────────────────────────────────────────
  // GET /api/v1/workspaces/:id/consent-states
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Returns a paginated list of all membership consent states for a workspace.
   * Includes count_by_state summary (full workspace, not just this page).
   * RBAC: admin — enforced at the controller, not here.
   *
   * @example
   * await service.listConsentStates(workspaceId, { state: 'pending', limit: 20 });
   */
  async listConsentStates(
    workspaceId: WorkspaceId,
    query:       ConsentListQuery,
  ): Promise<ConsentListResponse> {
    const pageSize = query.limit ?? 50;
    let cursorCreatedAt: Date | null   = null;
    let cursorId:        string | null = null;

    if (query.cursor) {
      const decoded = decodeCursor(query.cursor);
      if (!decoded) throw new AppError('VALIDATION_ERROR', { field: 'cursor', issue: 'Invalid cursor format.' });
      cursorCreatedAt = decoded.createdAt;
      cursorId        = decoded.id;
    }

    const rows = await this.mgmtRepo.listPage({
      workspaceId,
      stateFilter:     query.state ?? null,
      cursorCreatedAt,
      cursorId,
      pageSize:        pageSize + 1, // fetch one extra to detect next page
    });

    const hasMore  = rows.length > pageSize;
    const pageRows = hasMore ? rows.slice(0, pageSize) : rows;

    // Summary lives on rows[0] (same value repeated across all SQL result rows)
    const rawSummary = (rows[0]?.count_by_state ?? {}) as Record<string, number>;
    const summary: ConsentSummary = {
      not_invited:         rawSummary['not_invited']         ?? 0,
      pending:             rawSummary['pending']             ?? 0,
      accepted_no_consent: rawSummary['accepted_no_consent'] ?? 0,
      individual_consent:  rawSummary['individual_consent']  ?? 0,
      paused:              rawSummary['paused']              ?? 0,
    };

    const lastRow   = pageRows[pageRows.length - 1];
    const nextCursor = hasMore && lastRow
      ? encodeCursor(lastRow.member_since, lastRow.membership_id)
      : null;

    const items: ConsentListItem[] = pageRows.map((row) => ({
      membership_id:           row.membership_id,
      user_id:                 row.user_id,
      full_name:               row.full_name,
      email:                   row.email,
      role:                    row.role as ConsentListItem['role'],
      membership_status:       row.membership_status as ConsentListItem['membership_status'],
      member_since:            row.member_since.toISOString(),
      consent_state:           row.consent_state as ConsentListItem['consent_state'],
      metrics_consent:         row.metrics_consent,
      ai_narrative_consent:    row.ai_narrative_consent,
      consent_granted_at:      row.consent_granted_at?.toISOString()      ?? null,
      paused_at:               row.paused_at?.toISOString()               ?? null,
      consent_last_updated_at: row.consent_last_updated_at?.toISOString() ?? null,
      invitation_sent_at:      row.invitation_sent_at?.toISOString()      ?? null,
      invitation_accepted_at:  row.invitation_accepted_at?.toISOString()  ?? null,
      invitation_resent_count: row.invitation_resent_count                ?? 0,
      invitation_resent_at:    row.invitation_resent_at?.toISOString()    ?? null,
    }));

    return { summary, items, nextCursor };
  }

  // ──────────────────────────────────────────────────────────────────────────
  // POST /api/v1/memberships/:id/resend-consent-invitation
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Re-sends a consent invitation for a membership in 'not_invited' or 'pending'
   * consent state.  Generates a new token, rotates it in the invitations table,
   * writes an audit log entry, then sends the email AFTER the transaction.
   *
   * Rules:
   * §4.4.2  — admin MAY resend; MUST NOT pre-accept.
   * §4.7.1  — audit in same transaction as token rotation.
   * §5.4.3  — email send is OUTSIDE the transaction.
   *
   * @throws CONSENT_RESEND_NOT_ELIGIBLE when the member is active/removed or
   *         consent_state is accepted_no_consent/individual_consent.
   * @throws CONSENT_RESEND_RATE_LIMITED when >3 resends issued today.
   * @throws INVITATION_NOT_FOUND when no active (non-accepted/non-revoked)
   *         invitation exists for this membership.
   */
  async resendConsentInvitation(
    membershipId: MembershipId,
    workspaceId:  WorkspaceId,
    actorUserId:  UserId,
  ): Promise<ResendConsentInvitationResponse> {
    // 1. Load membership + consent state
    const membership = await this.membershipsRepo.findWithConsent(membershipId);
    if (!membership || membership.workspace_id !== workspaceId) {
      throw new AppError('MEMBERSHIP_NOT_FOUND');
    }

    // 2. Eligibility: only resendable when consent_state is not_invited or pending
    const consentState = membership.consent_state ?? 'not_invited';
    if (
      consentState !== 'not_invited' &&
      consentState !== 'pending'
    ) {
      throw new AppError('CONSENT_RESEND_NOT_ELIGIBLE', {
        membershipId,
        consentState,
      });
    }

    // 3. Rate limit: max RESEND_DAILY_LIMIT per membership per UTC day
    const resendsToday = await this.mgmtRepo.countResendsToday(membershipId, workspaceId);
    if (resendsToday >= RESEND_DAILY_LIMIT) {
      throw new AppError('CONSENT_RESEND_RATE_LIMITED', {
        membershipId,
        resendsToday,
        limit: RESEND_DAILY_LIMIT,
      });
    }

    // 4. Find the active invitation
    const consentRow = await this.consentRepo.findByMembershipId(membershipId);
    // We need the invitation row — find it via the user's email
    // (invitations table is keyed on workspace_id + email, not membership_id)
    const userEmail = membership.email as string;

    // 5. Generate new raw token and hash it OUTSIDE the transaction (Rules §5.4.3)
    const rawToken   = randomBytes(32).toString('hex');
    const tokenHash  = await this.tokenHasher.hash(rawToken);
    const newExpiresAt = new Date(Date.now() + INVITATION_TTL_MS);

    // 6. Find the active invitation ID for this workspace + email
    const activeInv = await this.mgmtRepo.findActiveInvitationByEmail(workspaceId, userEmail);
    if (!activeInv) {
      throw new AppError('INVITATION_NOT_FOUND', { membershipId, email: userEmail });
    }

    const invitationId = activeInv.id;

    // 7. Rotate token + write audit in one transaction (Rules §4.7.1, §5.4.1)
    let updatedInvitation: ResendConsentInvitationResponse;

    await this.withTransaction(async (tx) => {
      const inv = await this.mgmtRepo.resendInvitation(invitationId, tokenHash, newExpiresAt, tx);
      if (!inv) throw new AppError('INVITATION_NOT_FOUND', { invitationId });

      await this.auditRepo.insert(
        {
          workspaceId,
          actorUserId,
          actionType:  'consent.invitation_resent',
          targetType:  'membership',
          targetId:    membershipId,
          priorState:  consentRow
            ? {
                state:                consentRow.state,
                metrics_consent:      consentRow.metrics_consent,
                ai_narrative_consent: consentRow.ai_narrative_consent,
              }
            : null,
          newState:    null, // consent state unchanged by resend
          metadata:    {
            invitation_id:  invitationId,
            resent_count:   inv.resent_count,
            new_expires_at: newExpiresAt.toISOString(),
          },
        },
        tx,
      );

      updatedInvitation = {
        membership_id: membershipId,
        email:         inv.email,
        expires_at:    inv.expires_at.toISOString(),
        resent_count:  inv.resent_count,
        resent_at:     inv.resent_at.toISOString(),
      };
    });

    // 8. Send email AFTER transaction commits (Rules §5.4.3)
    await this.mailer.sendConsentInvitation({
      toEmail:      userEmail,
      membershipId,
      rawToken,
      expiresAt:    newExpiresAt,
      workspaceId,
    });

    return updatedInvitation!;
  }

  // ──────────────────────────────────────────────────────────────────────────
  // GET /api/v1/memberships/:id/consent-audit
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Returns the full consent audit timeline for a membership.
   * Scoped to the workspace; caller must be admin OR the membership's own user.
   * The RBAC check (admin OR self) is enforced at the controller.
   *
   * Satisfies the "you own your consent" trust invariant (PRD §1.3) — a
   * developer can inspect every consent state change that has ever occurred
   * on their membership.
   */
  async getConsentAuditTimeline(
    membershipId: MembershipId,
    workspaceId:  WorkspaceId,
  ): Promise<ConsentAuditTimelineResponse> {
    // Verify the membership exists in this workspace
    const membership = await this.membershipsRepo.findWithConsent(membershipId);
    if (!membership || membership.workspace_id !== workspaceId) {
      throw new AppError('MEMBERSHIP_NOT_FOUND');
    }

    const rows = await this.mgmtRepo.consentAuditTimeline(membershipId, workspaceId);

    return {
      membership_id: membershipId,
      items: rows.map((row) => ({
        audit_id:        Number(row.audit_id),
        action_type:     row.action_type,
        actor_user_id:   row.actor_user_id,
        actor_full_name: row.actor_full_name,
        prior_state:     row.prior_state,
        new_state:       row.new_state,
        metadata:        row.metadata,
        created_at:      row.created_at.toISOString(),
      })),
    };
  }
}
