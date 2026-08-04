/**
 * ConsentMgmtRepository — SQL access for Module 11.3 Consent Management.
 *
 * Rules:
 * §5.1.1 — all SQL in .sql files; no inline SQL strings.
 * §7.8   — maps SQL rows → domain types; no business logic.
 *
 * This repository is separate from ConsentRepository (which handles developer
 * self-service writes) to keep the admin read/resend surface clearly isolated.
 */

import { readFileSync }          from 'node:fs';
import { fileURLToPath }         from 'node:url';
import { join, dirname }          from 'node:path';
import type { DatabaseClient }   from '../../shared/db/types.js';
import type { WorkspaceId, MembershipId } from '../../shared/types/branded.js';

// ── SQL loader ────────────────────────────────────────────────────────────────

const C_DIR  = join(dirname(fileURLToPath(import.meta.url)), '../../../sql/consent');
const INV_DIR = join(dirname(fileURLToPath(import.meta.url)), '../../../sql/invitations');

function cSql(f: string)   { return readFileSync(join(C_DIR,   f), 'utf8'); }
function invSql(f: string) { return readFileSync(join(INV_DIR, f), 'utf8'); }

const A_DIR  = join(dirname(fileURLToPath(import.meta.url)), '../../../sql/audit');
function aSql(f: string) { return readFileSync(join(A_DIR, f), 'utf8'); }

const SELECT_CONSENT_LIST_PAGE           = cSql('select_consent_list_page.sql');
const SELECT_CONSENT_AUDIT_TIMELINE      = cSql('select_consent_audit_timeline.sql');
const RESEND_CONSENT_INVITATION          = invSql('resend_consent_invitation.sql');
const FIND_ACTIVE_INV_BY_WORKSPACE_EMAIL = invSql('find_active_invitation_by_workspace_email.sql');
const COUNT_CONSENT_RESENDS_TODAY        = aSql('count_consent_resends_today.sql');

// ── Row types ─────────────────────────────────────────────────────────────────

export interface ConsentListRow {
  /** JSONB from the summary CTE — present on every row, callers take from rows[0]. */
  count_by_state:           Record<string, number> | null;
  membership_id:            string;
  user_id:                  string;
  full_name:                string;
  email:                    string;
  role:                     string;
  membership_status:        string;
  member_since:             Date;
  consent_state:            string;
  metrics_consent:          boolean;
  ai_narrative_consent:     boolean;
  consent_granted_at:       Date | null;
  paused_at:                Date | null;
  consent_last_updated_at:  Date | null;
  invitation_sent_at:       Date | null;
  invitation_accepted_at:   Date | null;
  invitation_resent_count:  number | null;
  invitation_resent_at:     Date | null;
}

export interface ConsentAuditRow {
  audit_id:        bigint;
  action_type:     string;
  actor_user_id:   string | null;
  actor_full_name: string | null;
  prior_state:     Record<string, unknown> | null;
  new_state:       Record<string, unknown> | null;
  metadata:        Record<string, unknown>;
  created_at:      Date;
}

export interface ResendInvitationRow {
  id:            string;
  workspace_id:  string;
  email:         string;
  role:          string;
  expires_at:    Date;
  resent_count:  number;
  resent_at:     Date;
  created_at:    Date;
}

export interface ListPageParams {
  workspaceId:     WorkspaceId;
  stateFilter:     string | null;
  cursorCreatedAt: Date | null;
  cursorId:        string | null;
  pageSize:        number;
}

// ── Repository ────────────────────────────────────────────────────────────────

export class ConsentMgmtRepository {
  constructor(private readonly db: DatabaseClient) {}

  /**
   * Paginated consent list for a workspace.
   * Returns up to pageSize rows plus the count_by_state summary on rows[0].
   */
  async listPage(params: ListPageParams): Promise<ConsentListRow[]> {
    const { rows } = await this.db.query<ConsentListRow>(SELECT_CONSENT_LIST_PAGE, [
      params.workspaceId,
      params.stateFilter,
      params.cursorCreatedAt,
      params.cursorId,
      params.pageSize,
    ]);
    return rows;
  }

  /**
   * Full consent audit timeline for a single membership.
   * Scoped to workspace_id to prevent cross-workspace membership ID enumeration.
   */
  async consentAuditTimeline(
    membershipId: MembershipId,
    workspaceId:  WorkspaceId,
  ): Promise<ConsentAuditRow[]> {
    const { rows } = await this.db.query<ConsentAuditRow>(SELECT_CONSENT_AUDIT_TIMELINE, [
      membershipId,
      workspaceId,
    ]);
    return rows;
  }

  /**
   * Rotate the invitation token.  Returns null if no matching active invitation
   * exists (accepted_at IS NOT NULL or revoked_at IS NOT NULL).
   */
  async resendInvitation(
    invitationId: string,
    newTokenHash: string,
    newExpiresAt: Date,
    client:       DatabaseClient = this.db,
  ): Promise<ResendInvitationRow | null> {
    const { rows } = await client.query<ResendInvitationRow>(RESEND_CONSENT_INVITATION, [
      invitationId,
      newTokenHash,
      newExpiresAt,
    ]);
    return rows[0] ?? null;
  }

  /**
   * Count resends already issued today (UTC) for rate-limiting.
   * Checks audit_log for action_type = 'consent.invitation_resent' on this
   * membership since midnight UTC today.
   */
  /**
   * Count consent invitation resends for a membership today (UTC).
   * Used for rate-limiting: max RESEND_DAILY_LIMIT per membership per day.
   */
  async countResendsToday(
    membershipId: MembershipId,
    workspaceId:  WorkspaceId,
  ): Promise<number> {
    const { rows } = await this.db.query<{ cnt: string }>(
      COUNT_CONSENT_RESENDS_TODAY,
      [workspaceId, membershipId],
    );
    return parseInt(rows[0]?.cnt ?? '0', 10);
  }

  /**
   * Find the most recent active (non-accepted, non-revoked) invitation for a
   * workspace + email pair.  Returns null when no such invitation exists.
   * Used by the consent resend flow to look up the invitation ID.
   */
  async findActiveInvitationByEmail(
    workspaceId: WorkspaceId,
    email:       string,
  ): Promise<{ id: string; email: string; expires_at: Date; resent_count: number } | null> {
    const { rows } = await this.db.query<{
      id: string; email: string; expires_at: Date; resent_count: number;
    }>(FIND_ACTIVE_INV_BY_WORKSPACE_EMAIL, [workspaceId, email]);
    return rows[0] ?? null;
  }
}
