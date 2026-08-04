/**
 * GitIdentitiesRepository — reads and writes the git_identities table.
 * No business logic; only DB↔domain mapping (Rules §7.8).
 */

import type { DatabaseClient } from '../../shared/db/types.js';
import type { WorkspaceId, MembershipId } from '../../shared/types/branded.js';

export type GitIdentityId = string & { readonly __brand: 'GitIdentityId' };

export interface GitIdentityRow {
  id:               GitIdentityId;
  workspace_id:     WorkspaceId;
  membership_id:    MembershipId;
  platform:         'github' | 'gitlab';
  handle:           string;
  external_user_id: string | null;
  created_at:       Date;
}

export class GitIdentitiesRepository {
  constructor(private readonly db: DatabaseClient) {}

  async insert(
    input: {
      workspaceId:    WorkspaceId;
      membershipId:   MembershipId;
      platform:       'github' | 'gitlab';
      handle:         string;
      externalUserId: string | null;
    },
    tx: DatabaseClient,
  ): Promise<GitIdentityRow> {
    const { rows } = await tx.query<GitIdentityRow>(
      `INSERT INTO git_identities (workspace_id, membership_id, platform, handle, external_user_id)
       VALUES ($1::uuid, $2::uuid, $3::text, $4::text, $5::text)
       RETURNING id, workspace_id, membership_id, platform, handle, external_user_id, created_at`,
      [input.workspaceId, input.membershipId, input.platform, input.handle, input.externalUserId],
    );
    const row = rows[0];
    if (!row) throw new Error('insert_git_identity returned no rows');
    return row;
  }

  async findById(id: GitIdentityId, workspaceId: WorkspaceId, client: DatabaseClient = this.db): Promise<GitIdentityRow | null> {
    const { rows } = await client.query<GitIdentityRow>(
      `SELECT id, workspace_id, membership_id, platform, handle, external_user_id, created_at
       FROM git_identities WHERE id = $1::uuid AND workspace_id = $2::uuid`,
      [id, workspaceId],
    );
    return rows[0] ?? null;
  }

  async listForMembership(membershipId: MembershipId, workspaceId: WorkspaceId, client: DatabaseClient = this.db): Promise<GitIdentityRow[]> {
    const { rows } = await client.query<GitIdentityRow>(
      `SELECT id, workspace_id, membership_id, platform, handle, external_user_id, created_at
       FROM git_identities
       WHERE membership_id = $1::uuid AND workspace_id = $2::uuid
       ORDER BY platform, handle ASC`,
      [membershipId, workspaceId],
    );
    return rows;
  }

  async delete(id: GitIdentityId, workspaceId: WorkspaceId, tx: DatabaseClient): Promise<GitIdentityRow | null> {
    const { rows } = await tx.query<GitIdentityRow>(
      `DELETE FROM git_identities
       WHERE id = $1::uuid AND workspace_id = $2::uuid
       RETURNING id, workspace_id, membership_id, platform, handle, external_user_id, created_at`,
      [id, workspaceId],
    );
    return rows[0] ?? null;
  }

  /** Reverse lookup for ingestion pipeline — which member owns a git handle? */
  async findByHandle(workspaceId: WorkspaceId, platform: 'github' | 'gitlab', handle: string, client: DatabaseClient = this.db): Promise<(GitIdentityRow & { user_id: string; role: string }) | null> {
    const { rows } = await client.query<GitIdentityRow & { user_id: string; role: string }>(
      `SELECT gi.id, gi.workspace_id, gi.membership_id, gi.platform, gi.handle,
              gi.external_user_id, gi.created_at, m.user_id, m.role
       FROM git_identities gi
       INNER JOIN memberships m ON m.id = gi.membership_id
       WHERE gi.workspace_id = $1::uuid
         AND gi.platform     = $2::text
         AND LOWER(gi.handle) = LOWER($3::text)
         AND m.status        = 'active'`,
      [workspaceId, platform, handle],
    );
    return rows[0] ?? null;
  }
}
