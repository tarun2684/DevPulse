/**
 * MembersManagementRepository — SQL access for Module 11.2 Member Management.
 *
 * Rules:
 * §5.1.1 — all SQL in .sql files; no inline SQL strings.
 * §7.8   — maps SQL rows → domain types; no business logic.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname }  from 'node:path';
import type { DatabaseClient } from '../../shared/db/types.js';
import type { WorkspaceId, MembershipId, UserId } from '../../shared/types/branded.js';

// ── SQL loader ────────────────────────────────────────────────────────────────

const M_DIR  = join(dirname(fileURLToPath(import.meta.url)), '../../../sql/memberships');
const LE_DIR = join(dirname(fileURLToPath(import.meta.url)), '../../../sql/leave_entries');

function mSql(f: string)  { return readFileSync(join(M_DIR,  f), 'utf8'); }
function leSql(f: string) { return readFileSync(join(LE_DIR, f), 'utf8'); }

const SELECT_LIST_PAGE   = mSql('select_member_list_page.sql');
const SELECT_DETAIL      = mSql('select_member_detail.sql');
const UPDATE_PATCH       = mSql('update_membership_patch.sql');
const SET_REMOVED        = mSql('set_membership_removed.sql');
const FIND_INVITATION    = mSql('find_active_invitation_for_email.sql');
const REFRESH_TOKEN      = mSql('refresh_invitation_token.sql');
const TRANSFER_ROLES     = mSql('transfer_admin_set_roles.sql');
const INSERT_LEAVE       = leSql('insert_leave_entry.sql');
const LIST_LEAVE         = leSql('list_leave_for_membership.sql');
const FIND_LEAVE         = leSql('find_leave_entry_by_id.sql');
const DELETE_LEAVE       = leSql('delete_leave_entry.sql');

// ── Row types ─────────────────────────────────────────────────────────────────

export interface PlatformUsernameRaw {
  id:               string;
  platform:         string;
  handle:           string;
  external_user_id: string | null;
}

export interface MemberRow {
  membership_id:        string;
  workspace_id:         string;
  user_id:              string;
  full_name:            string;
  email:                string;
  role:                 string;
  membership_status:    string;
  admin_notes:          string | null;
  joined_at:            Date;
  removed_at:           Date | null;
  invited_by:           string | null;
  consent_state:        string | null;
  metrics_consent:      boolean;
  ai_narrative_consent: boolean;
  invited_at:           Date | null;
  accepted_at:          Date | null;
  consent_granted_at:   Date | null;
  paused_at:            Date | null;
  consent_updated_at:   Date | null;
  last_active_at:       string | null;
  /** jsonb_agg result — null when no identities */
  platform_usernames:   PlatformUsernameRaw[] | null;
}

export interface PatchedMemberRow {
  membership_id: string;
  workspace_id:  string;
  user_id:       string;
  role:          string;
  status:        string;
  admin_notes:   string | null;
  updated_at:    Date;
}

export interface RemovedMemberRow {
  membership_id: string;
  workspace_id:  string;
  user_id:       string;
  role:          string;
  status:        string;
  removed_at:    Date;
  updated_at:    Date;
}

export interface InvitationRow {
  id:           string;
  workspace_id: string;
  email:        string;
  role:         string;
  expires_at:   Date;
  accepted_at:  Date | null;
  revoked_at:   Date | null;
  resent_count: number;
  resent_at:    Date | null;
  created_by:   string;
  created_at:   Date;
}

export interface RefreshedInvitationRow {
  id:           string;
  workspace_id: string;
  email:        string;
  role:         string;
  expires_at:   Date;
  resent_count: number;
  resent_at:    Date;
}

export interface LeaveEntryRow {
  id:            string;
  membership_id: string;
  workspace_id:  string;
  start_date:    string;
  end_date:      string;
  reason:        string | null;
  logged_by:     string;
  created_at:    Date;
}

export interface ListPageParams {
  workspaceId:         WorkspaceId;
  roleFilter:          string | null;
  statusFilter:        string | null;
  consentFilter:       string | null;
  hasIdentities:       boolean | null;
  cursorCreatedAt:     Date | null;
  cursorId:            string | null;
  pageSize:            number;
}

// ── Repository ────────────────────────────────────────────────────────────────

export class MembersManagementRepository {
  constructor(private readonly db: DatabaseClient) {}

  // ── Member list / detail ──────────────────────────────────────────────────

  async listPage(params: ListPageParams): Promise<MemberRow[]> {
    const { rows } = await this.db.query<MemberRow>(SELECT_LIST_PAGE, [
      params.workspaceId,
      params.roleFilter,
      params.statusFilter,
      params.consentFilter,
      params.hasIdentities,
      params.cursorCreatedAt,
      params.cursorId,
      params.pageSize,
    ]);
    return rows;
  }

  async findDetail(
    membershipId: MembershipId,
    workspaceId:  WorkspaceId,
  ): Promise<MemberRow | null> {
    const { rows } = await this.db.query<MemberRow>(SELECT_DETAIL, [
      membershipId,
      workspaceId,
    ]);
    return rows[0] ?? null;
  }

  // ── Patch (role + notes) ──────────────────────────────────────────────────

  async patch(
    membershipId: MembershipId,
    workspaceId:  WorkspaceId,
    newRole:      string,
    newNotes:     string | null,
    client:       DatabaseClient = this.db,
  ): Promise<PatchedMemberRow | null> {
    const { rows } = await client.query<PatchedMemberRow>(UPDATE_PATCH, [
      membershipId,
      workspaceId,
      newRole,
      newNotes,
    ]);
    return rows[0] ?? null;
  }

  // ── Remove ────────────────────────────────────────────────────────────────

  async setRemoved(
    membershipId: MembershipId,
    workspaceId:  WorkspaceId,
    client:       DatabaseClient = this.db,
  ): Promise<RemovedMemberRow | null> {
    const { rows } = await client.query<RemovedMemberRow>(SET_REMOVED, [
      membershipId,
      workspaceId,
    ]);
    return rows[0] ?? null;
  }

  // ── Reinvite ──────────────────────────────────────────────────────────────

  async findActiveInvitation(
    workspaceId: WorkspaceId,
    email:       string,
  ): Promise<InvitationRow | null> {
    const { rows } = await this.db.query<InvitationRow>(FIND_INVITATION, [
      workspaceId,
      email,
    ]);
    return rows[0] ?? null;
  }

  async refreshInvitationToken(
    invitationId: string,
    newTokenHash: string,
    newExpiresAt: Date,
    client:       DatabaseClient = this.db,
  ): Promise<RefreshedInvitationRow | null> {
    const { rows } = await client.query<RefreshedInvitationRow>(REFRESH_TOKEN, [
      invitationId,
      newTokenHash,
      newExpiresAt,
    ]);
    return rows[0] ?? null;
  }

  // ── Transfer admin ────────────────────────────────────────────────────────

  async transferAdminRoles(
    workspaceId:     WorkspaceId,
    currentAdminId:  MembershipId,
    newAdminId:      MembershipId,
    newCurrentRole:  string,
    client:          DatabaseClient = this.db,
  ): Promise<Array<{ membership_id: string; role: string; updated_at: Date }>> {
    const { rows } = await client.query<{ membership_id: string; role: string; updated_at: Date }>(
      TRANSFER_ROLES,
      [workspaceId, currentAdminId, newAdminId, newCurrentRole],
    );
    return rows;
  }

  // ── Leave entries ─────────────────────────────────────────────────────────

  async insertLeave(
    membershipId: MembershipId,
    workspaceId:  WorkspaceId,
    startDate:    string,
    endDate:      string,
    reason:       string | null,
    loggedBy:     UserId,
    client:       DatabaseClient = this.db,
  ): Promise<LeaveEntryRow> {
    const { rows } = await client.query<LeaveEntryRow>(INSERT_LEAVE, [
      membershipId,
      workspaceId,
      startDate,
      endDate,
      reason,
      loggedBy,
    ]);
    const row = rows[0];
    if (!row) throw new Error('insert_leave_entry returned no rows');
    return row;
  }

  async listLeave(
    membershipId: MembershipId,
    workspaceId:  WorkspaceId,
  ): Promise<LeaveEntryRow[]> {
    const { rows } = await this.db.query<LeaveEntryRow>(LIST_LEAVE, [
      membershipId,
      workspaceId,
    ]);
    return rows;
  }

  async findLeave(
    leaveId:     string,
    workspaceId: WorkspaceId,
  ): Promise<LeaveEntryRow | null> {
    const { rows } = await this.db.query<LeaveEntryRow>(FIND_LEAVE, [
      leaveId,
      workspaceId,
    ]);
    return rows[0] ?? null;
  }

  async deleteLeave(
    leaveId:     string,
    workspaceId: WorkspaceId,
    client:      DatabaseClient = this.db,
  ): Promise<boolean> {
    const { rowCount } = await client.query(DELETE_LEAVE, [leaveId, workspaceId]);
    return (rowCount ?? 0) > 0;
  }
}
