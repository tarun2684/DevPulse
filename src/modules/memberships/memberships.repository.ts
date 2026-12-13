/**
 * MembershipsRepository — reads from the memberships table.
 * Writes (insert on acceptance) are done via SQL files to keep cross-module
 * join queries in one place.
 */

import type { DatabaseClient } from '../../shared/db/types.js';
import type { MembershipId, WorkspaceId, ConsentState, Role, UserId } from '../../shared/types/branded.js';

/** Membership row joined with consent_state columns. */
export interface MembershipWithConsent {
  membership_id:        MembershipId;
  workspace_id:         WorkspaceId;
  user_id:              string;
  role:                 Role;
  membership_status:    'invited' | 'active' | 'removed';
  email:                string;
  full_name:            string;
  consent_state:        ConsentState | null;
  metrics_consent:      boolean;
  ai_narrative_consent: boolean;
  invited_at:           Date | null;
  accepted_at:          Date | null;
  consent_granted_at:   Date | null;
  paused_at:            Date | null;
  consent_updated_at:   Date | null;
  membership_created_at: Date;
}

export class MembershipsRepository {
  constructor(private readonly db: DatabaseClient) {}

  async findActiveForUserAndWorkspace(
    userId: UserId,
    workspaceId: WorkspaceId,
    client: DatabaseClient = this.db,
  ): Promise<{
    id: MembershipId;
    workspace_id: WorkspaceId;
    user_id: UserId;
    role: Role;
    timezone: string;
    retention_months: number;
    pseudonymise: boolean;
    pseudonymise_names: boolean;
  } | null> {
    const { rows } = await client.query<{
      id: MembershipId;
      workspace_id: WorkspaceId;
      user_id: UserId;
      role: Role;
      timezone: string;
      retention_months: number;
      pseudonymise: boolean;
      pseudonymise_names: boolean;
    }>(
      `SELECT m.id, m.workspace_id, m.user_id, m.role, w.timezone,
              w.retention_months, w.pseudonymise,
              COALESCE(wf.pseudonymise_names, FALSE) AS pseudonymise_names
       FROM memberships m
       INNER JOIN workspaces w ON w.id = m.workspace_id
       LEFT JOIN workspace_flags wf ON wf.workspace_id = w.id
       WHERE m.user_id = $1::uuid
         AND m.workspace_id = $2::uuid
         AND m.status = 'active'
         AND w.deleted_at IS NULL`,
      [userId, workspaceId],
    );
    return rows[0] ?? null;
  }

  async findWithConsent(
    membershipId: MembershipId,
    client: DatabaseClient = this.db,
  ): Promise<MembershipWithConsent | null> {
    const { rows } = await client.query<MembershipWithConsent>(
      `SELECT m.id AS membership_id, m.workspace_id, m.user_id, m.role,
              m.status AS membership_status, m.created_at AS membership_created_at,
              u.email, u.full_name,
              cs.state AS consent_state,
              COALESCE(cs.metrics_consent, FALSE)      AS metrics_consent,
              COALESCE(cs.ai_narrative_consent, FALSE) AS ai_narrative_consent,
              cs.invited_at, cs.accepted_at, cs.consent_granted_at, cs.paused_at,
              cs.updated_at AS consent_updated_at
       FROM memberships m
       INNER JOIN users u          ON u.id  = m.user_id
       LEFT  JOIN consent_states cs ON cs.membership_id = m.id
       WHERE m.id = $1::uuid`,
      [membershipId],
    );
    return rows[0] ?? null;
  }

  async listWithConsentForWorkspace(
    workspaceId: WorkspaceId,
    client: DatabaseClient = this.db,
  ): Promise<MembershipWithConsent[]> {
    const { rows } = await client.query<MembershipWithConsent>(
      `SELECT m.id AS membership_id, m.workspace_id, m.user_id, m.role,
              m.status AS membership_status, m.created_at AS membership_created_at,
              u.email, u.full_name,
              cs.state AS consent_state,
              COALESCE(cs.metrics_consent, FALSE)      AS metrics_consent,
              COALESCE(cs.ai_narrative_consent, FALSE) AS ai_narrative_consent,
              cs.invited_at, cs.accepted_at, cs.consent_granted_at, cs.paused_at,
              cs.updated_at AS consent_updated_at
       FROM memberships m
       INNER JOIN users u           ON u.id  = m.user_id
       LEFT  JOIN consent_states cs  ON cs.membership_id = m.id
       WHERE m.workspace_id = $1::uuid
         AND m.status != 'removed'
       ORDER BY m.created_at ASC`,
      [workspaceId],
    );
    return rows;
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Seat counting (PRD §1.6)
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Counts committed seats: active members + pending (non-expired, non-revoked)
   * invitations.  Used before creating a new invitation to enforce plan seat
   * limits (Rules §8.4.8 — graceful PLAN_LIMIT_DEVELOPERS error, never crash).
   */
  async countCommittedSeats(workspaceId: WorkspaceId, client: DatabaseClient = this.db): Promise<number> {
    const { rows } = await client.query<{ committed_seats: number }>(
      `SELECT (
         SELECT COUNT(*)::integer FROM memberships
         WHERE workspace_id = $1::uuid AND status = 'active'
       ) + (
         SELECT COUNT(*)::integer FROM invitations
         WHERE workspace_id = $1::uuid
           AND accepted_at IS NULL AND revoked_at IS NULL
           AND expires_at > now()
       ) AS committed_seats`,
      [workspaceId],
    );
    return rows[0]?.committed_seats ?? 0;
  }

  /** Counts active admins — used for last-admin protection before role change / removal. */
  async countAdmins(workspaceId: WorkspaceId, client: DatabaseClient = this.db): Promise<number> {
    const { rows } = await client.query<{ admin_count: number }>(
      `SELECT COUNT(*)::integer AS admin_count
       FROM memberships
       WHERE workspace_id = $1::uuid AND role = 'admin' AND status = 'active'`,
      [workspaceId],
    );
    return rows[0]?.admin_count ?? 0;
  }

  /** Finds a membership by ID scoped to a workspace. */
  async findById(
    membershipId: MembershipId,
    workspaceId:  WorkspaceId,
    client:       DatabaseClient = this.db,
  ): Promise<{ id: MembershipId; workspace_id: WorkspaceId; user_id: string; role: Role; status: string } | null> {
    const { rows } = await client.query<{ id: string; workspace_id: string; user_id: string; role: string; status: string }>(
      `SELECT id, workspace_id, user_id, role, status
       FROM memberships WHERE id = $1::uuid AND workspace_id = $2::uuid`,
      [membershipId, workspaceId],
    );
    if (!rows[0]) return null;
    return rows[0] as { id: MembershipId; workspace_id: WorkspaceId; user_id: string; role: Role; status: string };
  }

  // ──────────────────────────────────────────────────────────────────────────

  /**
   * Inserts a membership row (called inside the acceptance transaction).
   * Uses ON CONFLICT to handle the edge case where the user had a prior
   * 'removed' or 'invited' membership in the workspace.
   */
  async insertOnAcceptance(
    input: {
      workspaceId: WorkspaceId;
      userId:      string;
      role:        Role;
      invitedBy:   string | null;
    },
    tx: DatabaseClient,
  ): Promise<{ id: MembershipId; workspace_id: WorkspaceId; user_id: string; role: Role }> {
    const { rows } = await tx.query<{ id: string; workspace_id: string; user_id: string; role: string }>(
      `INSERT INTO memberships (workspace_id, user_id, role, status, invited_by, updated_at)
       VALUES ($1, $2, $3, 'active', $4, now())
       ON CONFLICT (workspace_id, user_id) DO UPDATE
         SET role = EXCLUDED.role, status = 'active', updated_at = now()
       RETURNING id, workspace_id, user_id, role`,
      [input.workspaceId, input.userId, input.role, input.invitedBy],
    );
    const row = rows[0];
    if (!row) throw new Error('insert_membership returned no rows');
    return row as { id: MembershipId; workspace_id: WorkspaceId; user_id: string; role: Role };
  }
}
