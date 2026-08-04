/**
 * InvitationsRepository — CRUD against the invitations table.
 * All write methods accept a transaction client so the caller can include
 * an audit_log write in the same transaction (Rules §4.7.1).
 */

import type { DatabaseClient } from '../../shared/db/types.js';
import type { InvitationId, WorkspaceId } from '../../shared/types/branded.js';

export interface InvitationRow {
  id:           InvitationId;
  workspace_id: WorkspaceId;
  email:        string;
  role:         'admin' | 'manager' | 'developer';
  token_hash:   string;
  expires_at:   Date;
  accepted_at:  Date | null;
  revoked_at:   Date | null;
  resent_at:    Date | null;
  resent_count: number;
  created_by:   string;
  created_at:   Date;
}

export interface InvitationRowPublic extends Omit<InvitationRow, 'token_hash'> {}

export class InvitationsRepository {
  constructor(private readonly db: DatabaseClient) {}

  async insert(
    input: {
      workspaceId: WorkspaceId;
      email:       string;
      role:        'admin' | 'manager' | 'developer';
      tokenHash:   string;
      expiresAt:   Date;
      createdBy:   string;
    },
    tx: DatabaseClient,
  ): Promise<InvitationRow> {
    const { rows } = await tx.query<InvitationRow>(
      `INSERT INTO invitations
         (workspace_id, email, role, token_hash, expires_at, created_by)
       VALUES ($1,$2,$3,$4,$5,$6)
       RETURNING id, workspace_id, email, role, token_hash, expires_at,
                 accepted_at, revoked_at, resent_at, resent_count, created_by, created_at`,
      [input.workspaceId, input.email, input.role, input.tokenHash, input.expiresAt, input.createdBy],
    );
    const row = rows[0];
    if (!row) throw new Error('insert_invitation returned no rows');
    return row;
  }

  async findByTokenHash(tokenHash: string): Promise<InvitationRow | null> {
    const { rows } = await this.db.query<InvitationRow>(
      `SELECT id, workspace_id, email, role, token_hash, expires_at,
              accepted_at, revoked_at, resent_at, resent_count, created_by, created_at
       FROM invitations
       WHERE token_hash = $1::text`,
      [tokenHash],
    );
    return rows[0] ?? null;
  }

  async findById(id: InvitationId, workspaceId: WorkspaceId): Promise<InvitationRow | null> {
    const { rows } = await this.db.query<InvitationRow>(
      `SELECT id, workspace_id, email, role, token_hash, expires_at,
              accepted_at, revoked_at, resent_at, resent_count, created_by, created_at
       FROM invitations
       WHERE id = $1::uuid AND workspace_id = $2::uuid`,
      [id, workspaceId],
    );
    return rows[0] ?? null;
  }

  async markAccepted(id: InvitationId, tx: DatabaseClient): Promise<InvitationRow | null> {
    const { rows } = await tx.query<InvitationRow>(
      `UPDATE invitations
       SET accepted_at = now()
       WHERE id          = $1::uuid
         AND accepted_at IS NULL
         AND revoked_at  IS NULL
         AND expires_at  > now()
       RETURNING id, workspace_id, email, role, token_hash, expires_at,
                 accepted_at, revoked_at, resent_at, resent_count, created_by, created_at`,
      [id],
    );
    return rows[0] ?? null;
  }

  async revoke(id: InvitationId, workspaceId: WorkspaceId, tx: DatabaseClient): Promise<InvitationRow | null> {
    const { rows } = await tx.query<InvitationRow>(
      `UPDATE invitations
       SET revoked_at = now()
       WHERE id           = $1::uuid
         AND workspace_id = $2::uuid
         AND accepted_at  IS NULL
         AND revoked_at   IS NULL
       RETURNING id, workspace_id, email, role, token_hash, expires_at,
                 accepted_at, revoked_at, resent_at, resent_count, created_by, created_at`,
      [id, workspaceId],
    );
    return rows[0] ?? null;
  }

  async regenerateToken(
    id:          InvitationId,
    workspaceId: WorkspaceId,
    tokenHash:   string,
    expiresAt:   Date,
    tx:          DatabaseClient,
  ): Promise<InvitationRow | null> {
    const { rows } = await tx.query<InvitationRow>(
      `UPDATE invitations
       SET token_hash   = $3::text,
           expires_at   = $4::timestamptz,
           resent_at    = now(),
           resent_count = resent_count + 1
       WHERE id           = $1::uuid
         AND workspace_id = $2::uuid
         AND accepted_at  IS NULL
         AND revoked_at   IS NULL
       RETURNING id, workspace_id, email, role, token_hash, expires_at,
                 accepted_at, revoked_at, resent_at, resent_count, created_by, created_at`,
      [id, workspaceId, tokenHash, expiresAt],
    );
    return rows[0] ?? null;
  }

  /** Cursor-paginated list of invitations for a workspace. */
  async list(
    workspaceId:  WorkspaceId,
    pageSize:     number,
    cursor?:      { createdAt: Date; id: InvitationId },
  ): Promise<InvitationRowPublic[]> {
    const params: unknown[] = [workspaceId, Math.min(pageSize, 100)];
    const cursorClause = cursor
      ? `AND (i.created_at, i.id) < ($3::timestamptz, $4::uuid)`
      : '';
    if (cursor) {
      params.push(cursor.createdAt, cursor.id);
    }

    const { rows } = await this.db.query<InvitationRowPublic>(
      `SELECT id, workspace_id, email, role, expires_at,
              accepted_at, revoked_at, resent_at, resent_count, created_by, created_at
       FROM invitations i
       WHERE i.workspace_id = $1::uuid
         ${cursorClause}
       ORDER BY i.created_at DESC, i.id DESC
       LIMIT $2`,
      params,
    );
    return rows;
  }
}
