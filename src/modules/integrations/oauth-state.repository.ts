/**
 * OAuthStateRepository — manages ephemeral OAuth CSRF state rows.
 * Rows are single-use (consumed on callback) and expire after 10 minutes.
 */

import type { DatabaseClient } from '../../shared/db/types.js';
import type { IntegrationId }  from './integrations.repository.js';

export interface OAuthStateRow {
  id:             string;
  state:          string;
  workspace_id:   string;
  platform:       'github' | 'gitlab';
  scope:          'org' | 'group' | 'personal';
  initiated_by:   string;
  integration_id: IntegrationId | null;
  redirect_to:    string | null;
  expires_at:     Date;
  consumed_at:    Date | null;
  created_at:     Date;
}

export class OAuthStateRepository {
  constructor(private readonly db: DatabaseClient) {}

  async insert(
    input: {
      state:         string;
      workspaceId:   string;
      platform:      'github' | 'gitlab';
      scope:         'org' | 'group' | 'personal';
      initiatedBy:   string;
      integrationId: IntegrationId | null;
      redirectTo:    string | null;
      expiresAt:     Date;
    },
    client: DatabaseClient = this.db,
  ): Promise<OAuthStateRow> {
    const { rows } = await client.query<OAuthStateRow>(
      `INSERT INTO oauth_states
         (state, workspace_id, platform, scope, initiated_by, integration_id, redirect_to, expires_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       RETURNING id, state, workspace_id, platform, scope, initiated_by,
                 integration_id, redirect_to, expires_at, consumed_at, created_at`,
      [
        input.state, input.workspaceId, input.platform, input.scope,
        input.initiatedBy, input.integrationId, input.redirectTo, input.expiresAt,
      ],
    );
    const row = rows[0];
    if (!row) throw new Error('insert_oauth_state returned no rows');
    return row;
  }

  /**
   * Atomically finds and marks a state token as consumed.
   * Returns null if not found, already consumed, or expired.
   */
  async findAndConsume(state: string, tx: DatabaseClient): Promise<OAuthStateRow | null> {
    const { rows } = await tx.query<OAuthStateRow>(
      `UPDATE oauth_states
       SET consumed_at = now()
       WHERE state       = $1::text
         AND consumed_at IS NULL
         AND expires_at  > now()
       RETURNING id, state, workspace_id, platform, scope, initiated_by,
                 integration_id, redirect_to, expires_at, consumed_at, created_at`,
      [state],
    );
    return rows[0] ?? null;
  }
}
