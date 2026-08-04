/**
 * BotAccountsRepository — reads and writes the bot_accounts table.
 */

import type { DatabaseClient } from '../../shared/db/types.js';
import type { WorkspaceId, UserId } from '../../shared/types/branded.js';

export type BotAccountId = string & { readonly __brand: 'BotAccountId' };

export interface BotAccountRow {
  id:           BotAccountId;
  workspace_id: WorkspaceId;
  identifier:   string;
  note:         string | null;
  created_by:   UserId;
  created_at:   Date;
}

export class BotAccountsRepository {
  constructor(private readonly db: DatabaseClient) {}

  async insert(
    input: { workspaceId: WorkspaceId; identifier: string; note: string | null; createdBy: UserId },
    tx: DatabaseClient,
  ): Promise<BotAccountRow> {
    const { rows } = await tx.query<BotAccountRow>(
      `INSERT INTO bot_accounts (workspace_id, identifier, note, created_by)
       VALUES ($1::uuid, $2::text, $3::text, $4::uuid)
       RETURNING id, workspace_id, identifier, note, created_by, created_at`,
      [input.workspaceId, input.identifier, input.note, input.createdBy],
    );
    const row = rows[0];
    if (!row) throw new Error('insert_bot_account returned no rows');
    return row;
  }

  async findById(id: BotAccountId, workspaceId: WorkspaceId, client: DatabaseClient = this.db): Promise<BotAccountRow | null> {
    const { rows } = await client.query<BotAccountRow>(
      `SELECT id, workspace_id, identifier, note, created_by, created_at
       FROM bot_accounts
       WHERE id = $1::uuid AND workspace_id = $2::uuid`,
      [id, workspaceId],
    );
    return rows[0] ?? null;
  }

  async listForWorkspace(workspaceId: WorkspaceId, client: DatabaseClient = this.db): Promise<BotAccountRow[]> {
    const { rows } = await client.query<BotAccountRow>(
      `SELECT id, workspace_id, identifier, note, created_by, created_at
       FROM bot_accounts
       WHERE workspace_id = $1::uuid
       ORDER BY identifier ASC`,
      [workspaceId],
    );
    return rows;
  }

  async delete(id: BotAccountId, workspaceId: WorkspaceId, tx: DatabaseClient): Promise<BotAccountRow | null> {
    const { rows } = await tx.query<BotAccountRow>(
      `DELETE FROM bot_accounts
       WHERE id = $1::uuid AND workspace_id = $2::uuid
       RETURNING id, workspace_id, identifier, note, created_by, created_at`,
      [id, workspaceId],
    );
    return rows[0] ?? null;
  }
}
