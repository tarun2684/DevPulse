/**
 * LeaveEntriesRepository — reads and writes the leave_entries table.
 */

import type { DatabaseClient }   from '../../shared/db/types.js';
import type { WorkspaceId, UserId, MembershipId } from '../../shared/types/branded.js';

export type LeaveEntryId = string & { readonly __brand: 'LeaveEntryId' };

export interface LeaveEntryRow {
  id:            LeaveEntryId;
  membership_id: MembershipId;
  workspace_id:  WorkspaceId;
  start_date:    string;   // ISO date from Postgres DATE column
  end_date:      string;
  reason:        string | null;
  logged_by:     UserId;
  created_at:    Date;
}

export class LeaveEntriesRepository {
  constructor(private readonly db: DatabaseClient) {}

  async insert(
    input: {
      membershipId: MembershipId;
      workspaceId:  WorkspaceId;
      startDate:    string;
      endDate:      string;
      reason:       string | null;
      loggedBy:     UserId;
    },
    tx: DatabaseClient,
  ): Promise<LeaveEntryRow> {
    const { rows } = await tx.query<LeaveEntryRow>(
      `INSERT INTO leave_entries (membership_id, workspace_id, start_date, end_date, reason, logged_by)
       VALUES ($1::uuid, $2::uuid, $3::date, $4::date, $5::text, $6::uuid)
       RETURNING id, membership_id, workspace_id, start_date::text, end_date::text, reason, logged_by, created_at`,
      [input.membershipId, input.workspaceId, input.startDate, input.endDate, input.reason, input.loggedBy],
    );
    const row = rows[0];
    if (!row) throw new Error('insert_leave_entry returned no rows');
    return row;
  }

  async findById(id: LeaveEntryId, workspaceId: WorkspaceId, client: DatabaseClient = this.db): Promise<LeaveEntryRow | null> {
    const { rows } = await client.query<LeaveEntryRow>(
      `SELECT id, membership_id, workspace_id, start_date::text, end_date::text, reason, logged_by, created_at
       FROM leave_entries WHERE id = $1::uuid AND workspace_id = $2::uuid`,
      [id, workspaceId],
    );
    return rows[0] ?? null;
  }

  async listForWorkspace(
    workspaceId: WorkspaceId,
    fromDate:    string | null,
    toDate:      string | null,
    client:      DatabaseClient = this.db,
  ): Promise<LeaveEntryRow[]> {
    const { rows } = await client.query<LeaveEntryRow>(
      `SELECT id, membership_id, workspace_id, start_date::text, end_date::text, reason, logged_by, created_at
       FROM leave_entries
       WHERE workspace_id  = $1::uuid
         AND ($2::date IS NULL OR end_date   >= $2::date)
         AND ($3::date IS NULL OR start_date <= $3::date)
       ORDER BY start_date DESC`,
      [workspaceId, fromDate, toDate],
    );
    return rows;
  }

  async listForMembership(membershipId: MembershipId, workspaceId: WorkspaceId, client: DatabaseClient = this.db): Promise<LeaveEntryRow[]> {
    const { rows } = await client.query<LeaveEntryRow>(
      `SELECT id, membership_id, workspace_id, start_date::text, end_date::text, reason, logged_by, created_at
       FROM leave_entries
       WHERE membership_id = $1::uuid AND workspace_id = $2::uuid
       ORDER BY start_date DESC`,
      [membershipId, workspaceId],
    );
    return rows;
  }

  async delete(id: LeaveEntryId, workspaceId: WorkspaceId, tx: DatabaseClient): Promise<LeaveEntryRow | null> {
    const { rows } = await tx.query<LeaveEntryRow>(
      `DELETE FROM leave_entries WHERE id = $1::uuid AND workspace_id = $2::uuid
       RETURNING id, membership_id, workspace_id, start_date::text, end_date::text, reason, logged_by, created_at`,
      [id, workspaceId],
    );
    return rows[0] ?? null;
  }

  /** For anomaly detection — check if a member is on leave for a specific workspace-local date. */
  async isMemberOnLeave(membershipId: MembershipId, isoDate: string, client: DatabaseClient = this.db): Promise<boolean> {
    const { rows } = await client.query<{ is_on_leave: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM leave_entries
         WHERE membership_id = $1::uuid AND $2::date BETWEEN start_date AND end_date
       ) AS is_on_leave`,
      [membershipId, isoDate],
    );
    return rows[0]?.is_on_leave ?? false;
  }
}
