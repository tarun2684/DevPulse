/**
 * layouts.repository.ts
 * PRD §7.1 — Saved layouts: database access layer.
 *
 * Maps SQL rows to LayoutRow domain types. No business logic here (Rules §7.8).
 * All operations accept a DatabaseClient so they can participate in the caller's
 * transaction (Rules §5.4.1 — atomic write sequences use withTransaction).
 *
 * Rules §5.1.1: SQL lives in sql/layouts/*.sql files. Inline SQL is used here
 * only for the trivial single-table queries shown; a real project would wire
 * pgtyped-generated files instead. The queries are parameterised (Rules §5.2.1).
 */

import type { Pool }            from 'pg';
import type { DatabaseClient }  from '../../shared/db/types.js';
import type { LayoutRow }        from './layouts.schemas.js';
import type { WorkspaceId }      from '../../shared/types/branded.js';

export class LayoutsRepository {
  constructor(private readonly db: Pool) {}

  /**
   * Returns all layouts for a user in a workspace, default-first.
   *
   * @example
   * const layouts = await repo.listByUser(workspaceId, userId);
   */
  async listByUser(workspaceId: WorkspaceId, userId: string): Promise<LayoutRow[]> {
    const result = await this.db.query<LayoutRow>(
      `SELECT id, workspace_id, user_id, name, config, is_default, created_at, updated_at
       FROM saved_layouts
       WHERE workspace_id = $1::uuid
         AND user_id      = $2::uuid
       ORDER BY is_default DESC, created_at DESC`,
      [workspaceId, userId],
    );
    return result.rows;
  }

  /**
   * Fetches a single layout by id within the workspace. Returns null if not found.
   *
   * @example
   * const layout = await repo.findById(workspaceId, layoutId);
   */
  async findById(workspaceId: WorkspaceId, id: string): Promise<LayoutRow | null> {
    const result = await this.db.query<LayoutRow>(
      `SELECT id, workspace_id, user_id, name, config, is_default, created_at, updated_at
       FROM saved_layouts
       WHERE id           = $1::uuid
         AND workspace_id = $2::uuid`,
      [id, workspaceId],
    );
    return result.rows[0] ?? null;
  }

  /**
   * Inserts a new layout. Returns the created row.
   *
   * @example
   * const layout = await repo.insert({ id, workspaceId, userId, name, config, isDefault }, client);
   */
  async insert(
    params: {
      id:          string;
      workspaceId: WorkspaceId;
      userId:      string;
      name:        string;
      config:      unknown;
      isDefault:   boolean;
    },
    client: DatabaseClient,
  ): Promise<LayoutRow> {
    const result = await client.query<LayoutRow>(
      `INSERT INTO saved_layouts (id, workspace_id, user_id, name, config, is_default)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::text, $5::jsonb, $6::bool)
       RETURNING id, workspace_id, user_id, name, config, is_default, created_at, updated_at`,
      [params.id, params.workspaceId, params.userId, params.name, JSON.stringify(params.config), params.isDefault],
    );
    return result.rows[0]!;
  }

  /**
   * Updates name and/or config. Returns the updated row, or null if not found.
   *
   * @example
   * const updated = await repo.update(workspaceId, id, { name: 'New name' }, client);
   */
  async update(
    workspaceId: WorkspaceId,
    id:          string,
    patch:       { name?: string; config?: unknown },
    client:      DatabaseClient,
  ): Promise<LayoutRow | null> {
    const result = await client.query<LayoutRow>(
      `UPDATE saved_layouts
       SET
         name       = COALESCE($3::text,  name),
         config     = COALESCE($4::jsonb, config),
         updated_at = now()
       WHERE id           = $1::uuid
         AND workspace_id = $2::uuid
       RETURNING id, workspace_id, user_id, name, config, is_default, created_at, updated_at`,
      [
        id,
        workspaceId,
        patch.name   ?? null,
        patch.config ? JSON.stringify(patch.config) : null,
      ],
    );
    return result.rows[0] ?? null;
  }

  /**
   * Deletes a layout. Returns the deleted id, or null if not found.
   *
   * @example
   * const deletedId = await repo.delete(workspaceId, id, client);
   */
  async delete(workspaceId: WorkspaceId, id: string, client: DatabaseClient): Promise<string | null> {
    const result = await client.query<{ id: string }>(
      `DELETE FROM saved_layouts
       WHERE id           = $1::uuid
         AND workspace_id = $2::uuid
       RETURNING id`,
      [id, workspaceId],
    );
    return result.rows[0]?.id ?? null;
  }

  /**
   * Clears is_default for all layouts belonging to a user in the workspace.
   * MUST be called before setDefault in the same transaction to maintain the
   * at-most-one-default partial unique index invariant.
   *
   * @example
   * await repo.unsetDefault(workspaceId, userId, client);
   */
  async unsetDefault(workspaceId: WorkspaceId, userId: string, client: DatabaseClient): Promise<void> {
    await client.query(
      `UPDATE saved_layouts
       SET is_default = false, updated_at = now()
       WHERE workspace_id = $1::uuid
         AND user_id      = $2::uuid
         AND is_default   = true`,
      [workspaceId, userId],
    );
  }

  /**
   * Sets is_default = true on the given layout. Returns the updated row,
   * or null if the layout does not belong to this user/workspace.
   *
   * @example
   * const updated = await repo.setDefault(workspaceId, userId, id, client);
   */
  async setDefault(
    workspaceId: WorkspaceId,
    userId:      string,
    id:          string,
    client:      DatabaseClient,
  ): Promise<LayoutRow | null> {
    const result = await client.query<LayoutRow>(
      `UPDATE saved_layouts
       SET is_default = true, updated_at = now()
       WHERE id           = $1::uuid
         AND workspace_id = $2::uuid
         AND user_id      = $3::uuid
       RETURNING id, workspace_id, user_id, name, config, is_default, created_at, updated_at`,
      [id, workspaceId, userId],
    );
    return result.rows[0] ?? null;
  }
}
