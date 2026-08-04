/**
 * AuditRepository — append-only writes to audit_log.
 *
 * MUST always be called inside the same database transaction as the action
 * being recorded (Rules §4.7.1, §13.8).
 * Never call this outside a withTransaction() block.
 *
 * target_ref column:
 *   Added in migration 0060 as a GENERATED ALWAYS AS STORED computed column:
 *     CASE WHEN target_type IS NOT NULL AND target_id IS NOT NULL
 *       THEN target_type || ':' || target_id
 *       ELSE target_id
 *     END
 *   Callers do NOT pass target_ref — Postgres computes it automatically from
 *   target_type and target_id on every INSERT.
 *
 * Action types:
 *   Use the AuditActionType constants from ./types.ts for all actionType values.
 *   The DB column is plain TEXT (extensible without schema migration), but the
 *   TypeScript constants are the authoritative source of truth.
 */

import type { DatabaseClient } from '../../shared/db/types.js';
import type { WorkspaceId, UserId } from '../../shared/types/branded.js';
import type { AuditActionType }     from './types.js';

export interface AuditEventInput {
  workspaceId:  WorkspaceId | null;
  actorUserId:  UserId | null;
  /**
   * Use AuditActionType constants from ./types.ts.
   * @example AuditActionType.CONSENT_STATE_CHANGED
   */
  actionType:   AuditActionType | string;
  /** Discriminator for the target entity, e.g. 'membership', 'workspace'. */
  targetType:   string | null;
  /** UUID of the target entity as a string. */
  targetId:     string | null;
  /** Snapshot of entity state BEFORE the action (omit if not applicable). */
  priorState:   Record<string, unknown> | null;
  /** Snapshot of entity state AFTER the action (omit if not applicable). */
  newState:     Record<string, unknown> | null;
  /**
   * Additional structured context.
   * MUST NOT contain PII beyond UUIDs (Rules §11.6.1).
   * MUST NOT contain secrets — use AuditService.redactMetadata() if the
   * source data may contain secret-like keys.
   */
  metadata:     Record<string, unknown>;
}

export class AuditRepository {
  constructor(private readonly db: DatabaseClient) {}

  /**
   * Inserts one audit log entry.
   * Must be called within the same DB transaction as the action.
   *
   * target_ref is auto-computed by Postgres from target_type + target_id.
   *
   * @example
   * await withTransaction(async (tx) => {
   *   await doTheAction(tx);
   *   await auditRepo.insert({
   *     workspaceId,
   *     actorUserId,
   *     actionType: AuditActionType.CONSENT_STATE_CHANGED,
   *     targetType: 'membership',
   *     targetId:   membershipId,
   *     priorState: { consentState: 'accepted_no_consent' },
   *     newState:   { consentState: 'individual_consent' },
   *     metadata:   {},
   *   }, tx);
   * });
   */
  async insert(event: AuditEventInput, tx: DatabaseClient): Promise<void> {
    await tx.query(
      `INSERT INTO audit_log
         (workspace_id, actor_user_id, action_type, target_type, target_id,
          prior_state, new_state, metadata)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [
        event.workspaceId,
        event.actorUserId,
        event.actionType,
        event.targetType,
        event.targetId,
        event.priorState  ? JSON.stringify(event.priorState)  : null,
        event.newState    ? JSON.stringify(event.newState)    : null,
        JSON.stringify(event.metadata),
      ],
    );
  }
}
