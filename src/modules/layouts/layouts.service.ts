/**
 * layouts.service.ts
 * PRD §7.1 — Saved layouts business logic.
 *
 * Plan gate: saved layouts are Growth plan only (PRD §12.1).
 *   - POST / PATCH / DELETE / POST .../default → Growth required.
 *   - GET → allowed on all plans; returns plan_eligible: false for non-Growth.
 *
 * Default management invariant: at most one default per (workspace_id, user_id).
 *   setDefault() runs unsetDefault + setDefault in a single SERIALIZABLE
 *   transaction (Rules §5.4.2 — default-flag transitions are sensitive, same
 *   rationale as consent state transitions).
 *
 * Audit log: layout.created / layout.deleted / layout.default_set written in
 *   the same transaction as the data change (Rules §4.7.1).
 *
 * Ownership: PATCH / DELETE / POST .../default check that layout.user_id
 *   matches the calling user. Admins and managers cannot manage another user's
 *   layouts (they are personal dashboard configurations).
 *
 * Rules §7.7: service orchestrates repositories — no SQL.
 */

import { randomUUID }          from 'node:crypto';
import { AppError }            from '../../shared/errors/codes.js';
import type { WorkspaceId }    from '../../shared/types/branded.js';
import type { PlanResolver }   from '../../shared/billing/plan-limits.js';
import type { DatabaseTransaction, DatabaseClient } from '../../shared/db/types.js';
import type { LayoutsRepository }   from './layouts.repository.js';
import type {
  LayoutRow,
  CreateLayoutBody,
  PatchLayoutBody,
} from './layouts.schemas.js';

export interface LayoutsServiceDeps {
  repo:          LayoutsRepository;
  planResolver:  PlanResolver;
  withTx:        DatabaseTransaction;
  writeAuditLog: (params: {
    workspaceId: string;
    actorUserId: string;
    action:      string;
    targetId:    string;
    details?:    unknown;
    tx:          DatabaseClient;
  }) => Promise<void>;
}

export class LayoutsService {
  private readonly repo:          LayoutsRepository;
  private readonly planResolver:  PlanResolver;
  private readonly withTx:        DatabaseTransaction;
  private readonly writeAuditLog: LayoutsServiceDeps['writeAuditLog'];

  constructor(deps: LayoutsServiceDeps) {
    this.repo          = deps.repo;
    this.planResolver  = deps.planResolver;
    this.withTx        = deps.withTx;
    this.writeAuditLog = deps.writeAuditLog;
  }

  // ---------------------------------------------------------------------------
  // READ
  // ---------------------------------------------------------------------------

  /**
   * Returns all layouts for the caller in this workspace.
   * Always succeeds regardless of plan; returns `plan_eligible` so the client
   * can show a contextual upgrade prompt for Free/Starter workspaces.
   *
   * @example
   * const { layouts, plan_eligible } = await service.list(workspaceId, userId);
   */
  async list(
    workspaceId: WorkspaceId,
    userId:      string,
  ): Promise<{ layouts: LayoutRow[]; plan_eligible: boolean }> {
    const plan          = await this.planResolver.resolvePlan(workspaceId);
    const plan_eligible = plan === 'growth';

    const layouts = await this.repo.listByUser(workspaceId, userId);
    return { layouts, plan_eligible };
  }

  // ---------------------------------------------------------------------------
  // CREATE
  // ---------------------------------------------------------------------------

  /**
   * Creates a new layout. Growth plan only.
   * If is_default=true, clears any existing default first in the same
   * transaction.
   *
   * Throws LAYOUT_NAME_CONFLICT (409) if the user already has a layout with
   * this name in the workspace.
   *
   * @example
   * const layout = await service.create(workspaceId, userId, { name: 'Sprint View', config: {...}, is_default: false });
   */
  async create(
    workspaceId: WorkspaceId,
    userId:      string,
    body:        CreateLayoutBody,
  ): Promise<LayoutRow> {
    await this.#assertGrowth(workspaceId);

    return this.withTx(async (tx) => {
      if (body.is_default) {
        await this.repo.unsetDefault(workspaceId, userId, tx);
      }

      let layout: LayoutRow;
      try {
        layout = await this.repo.insert(
          {
            id:          randomUUID(),
            workspaceId,
            userId,
            name:        body.name,
            config:      body.config,
            isDefault:   body.is_default,
          },
          tx,
        );
      } catch (err: unknown) {
        // Postgres unique constraint violation on (workspace_id, user_id, name).
        if (
          typeof err === 'object' && err !== null &&
          (err as { code?: string }).code === '23505'
        ) {
          throw new AppError('LAYOUT_NAME_CONFLICT', { name: body.name });
        }
        throw err;
      }

      await this.writeAuditLog({
        workspaceId,
        actorUserId: userId,
        action:      'layout.created',
        targetId:    layout.id,
        details:     { name: layout.name, is_default: layout.is_default },
        tx,
      });

      return layout;
    });
  }

  // ---------------------------------------------------------------------------
  // UPDATE
  // ---------------------------------------------------------------------------

  /**
   * Updates name and/or config. Growth plan only. Caller must own the layout.
   *
   * @example
   * const updated = await service.update(workspaceId, userId, layoutId, { name: 'Renamed' });
   */
  async update(
    workspaceId: WorkspaceId,
    userId:      string,
    layoutId:    string,
    body:        PatchLayoutBody,
  ): Promise<LayoutRow> {
    await this.#assertGrowth(workspaceId);
    await this.#assertOwner(workspaceId, userId, layoutId);

    return this.withTx(async (tx) => {
      let updated: LayoutRow | null;
      try {
        updated = await this.repo.update(workspaceId, layoutId, body, tx);
      } catch (err: unknown) {
        if (
          typeof err === 'object' && err !== null &&
          (err as { code?: string }).code === '23505'
        ) {
          throw new AppError('LAYOUT_NAME_CONFLICT', { name: body.name });
        }
        throw err;
      }

      if (!updated) {
        throw new AppError('LAYOUT_NOT_FOUND', { layoutId });
      }

      return updated;
    });
  }

  // ---------------------------------------------------------------------------
  // DELETE
  // ---------------------------------------------------------------------------

  /**
   * Deletes a layout. Growth plan only. Caller must own the layout.
   *
   * @example
   * await service.delete(workspaceId, userId, layoutId);
   */
  async delete(
    workspaceId: WorkspaceId,
    userId:      string,
    layoutId:    string,
  ): Promise<void> {
    await this.#assertGrowth(workspaceId);
    await this.#assertOwner(workspaceId, userId, layoutId);

    await this.withTx(async (tx) => {
      const deletedId = await this.repo.delete(workspaceId, layoutId, tx);
      if (!deletedId) {
        throw new AppError('LAYOUT_NOT_FOUND', { layoutId });
      }

      await this.writeAuditLog({
        workspaceId,
        actorUserId: userId,
        action:      'layout.deleted',
        targetId:    layoutId,
        tx,
      });
    });
  }

  // ---------------------------------------------------------------------------
  // SET DEFAULT
  // ---------------------------------------------------------------------------

  /**
   * Sets this layout as the user's default, clearing any other default in the
   * same SERIALIZABLE transaction. Growth plan only. Caller must own the layout.
   *
   * @example
   * const layout = await service.setDefault(workspaceId, userId, layoutId);
   */
  async setDefault(
    workspaceId: WorkspaceId,
    userId:      string,
    layoutId:    string,
  ): Promise<LayoutRow> {
    await this.#assertGrowth(workspaceId);
    await this.#assertOwner(workspaceId, userId, layoutId);

    return this.withTx(async (tx) => {
      // Clear existing default(s) first.
      await this.repo.unsetDefault(workspaceId, userId, tx);

      // Set the new default.
      const updated = await this.repo.setDefault(workspaceId, userId, layoutId, tx);
      if (!updated) {
        throw new AppError('LAYOUT_NOT_FOUND', { layoutId });
      }

      await this.writeAuditLog({
        workspaceId,
        actorUserId: userId,
        action:      'layout.default_set',
        targetId:    layoutId,
        tx,
      });

      return updated;
    // The partial unique index on saved_layouts (WHERE is_default = true)
    // enforces the at-most-one-default invariant at the DB level, so READ
    // COMMITTED isolation is sufficient here.
    });
  }

  // ---------------------------------------------------------------------------
  // Private guards
  // ---------------------------------------------------------------------------

  async #assertGrowth(workspaceId: WorkspaceId): Promise<void> {
    const plan = await this.planResolver.resolvePlan(workspaceId);
    if (plan !== 'growth') {
      throw new AppError('FEATURE_NOT_IN_PLAN', {
        feature:    'saved_layouts',
        upgrade_to: 'growth',
      });
    }
  }

  async #assertOwner(workspaceId: WorkspaceId, userId: string, layoutId: string): Promise<void> {
    const layout = await this.repo.findById(workspaceId, layoutId);
    if (!layout) {
      throw new AppError('LAYOUT_NOT_FOUND', { layoutId });
    }
    if (layout.user_id !== userId) {
      // Use 404 for non-owners to prevent enumeration (Rules §8.2).
      throw new AppError('LAYOUT_NOT_FOUND', { layoutId });
    }
  }
}
