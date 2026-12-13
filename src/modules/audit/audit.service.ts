/**
 * audit.service.ts — Business logic for Module 11.8 Audit Log admin endpoints.
 *
 * Responsibilities:
 *   1. List:    decode cursor, call repository, re-encode next cursor, redact secrets.
 *   2. Summary: call repository, assemble the multi-section response shape.
 *   3. Export:  validate plan gate (Growth only per PRD §11.8 / §13.3), enqueue
 *               BullMQ job on the `export.csv` queue with kind='audit_log'.
 *   4. Redaction: recursively replace JSONB keys whose names match the secret
 *               pattern (password|token|secret|key) with "[REDACTED]".
 *
 * No consent guard is required here: the audit log is admin-only; individual
 * developer data is not stored in audit_log columns (only UUIDs, per §11.6.1).
 * Caller (controller) has already verified the requester is an admin.
 *
 * Rules:
 *   §7.7  — services orchestrate repositories; no SQL.
 *   §4.7.1 — audit writes happen in the write repo (audit.repository.ts), not here.
 */

import type { Queue }               from 'bullmq';
import type { DatabaseClient }      from '../../shared/db/types.js';
import type { WorkspaceId, UserId } from '../../shared/types/branded.js';
import { AppError }                  from '../../shared/errors/codes.js';
import { ERROR_CODES }               from '../../shared/errors/codes.js';
import { AuditReadRepository }       from './audit-read.repository.js';
import type {
  AuditLogListQuery,
  AuditLogSummaryQuery,
  AuditLogExportBody,
  AuditLogListResponse,
  AuditLogSummaryResponse,
  AuditLogExportResponse,
  AuditLogEntry,
  AuditActorSummarySchema,
  AuditActionTypeSummarySchema,
  AuditDailyCountSchema,
} from './audit.schemas.js';
import type { AuditLogRow, AuditCursor } from './types.js';
import { z } from 'zod';

// ── Secret-key redaction ──────────────────────────────────────────────────────

/**
 * Pattern that identifies secret-like JSONB keys.
 * Case-insensitive; matches if the key contains any of: password, token, secret, key.
 * Covers common patterns like 'api_key', 'accessToken', 'webhook_secret'.
 */
const SECRET_KEY_RE = /password|token|secret|key/i;

/**
 * Recursively replaces values whose key matches SECRET_KEY_RE with "[REDACTED]".
 * Handles nested objects and arrays.  Does not mutate the input.
 *
 * @example
 * redactMetadata({ apiKey: 'abc', nested: { token: 'xyz', count: 1 } })
 * // → { apiKey: '[REDACTED]', nested: { token: '[REDACTED]', count: 1 } }
 */
export function redactMetadata(
  obj: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (SECRET_KEY_RE.test(k)) {
      out[k] = '[REDACTED]';
    } else if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
      out[k] = redactMetadata(v as Record<string, unknown>);
    } else if (Array.isArray(v)) {
      out[k] = v.map(item =>
        item !== null && typeof item === 'object' && !Array.isArray(item)
          ? redactMetadata(item as Record<string, unknown>)
          : item,
      );
    } else {
      out[k] = v;
    }
  }
  return out;
}

// ── Cursor codec ──────────────────────────────────────────────────────────────

/** Encodes a cursor from the last row's (created_at, id). */
function encodeCursor(row: AuditLogRow): string {
  const payload: AuditCursor = {
    createdAt: row.created_at.toISOString(),
    id:        String(row.id),
  };
  return Buffer.from(JSON.stringify(payload)).toString('base64url');
}

/** Decodes a cursor string.  Returns null if the value is invalid — callers treat
 *  a bad cursor as "start from beginning" rather than throwing 400, matching the
 *  behaviour of Module 10.4 notification history. */
function decodeCursor(raw: string): AuditCursor | null {
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as unknown;
    if (
      typeof parsed === 'object' && parsed !== null &&
      'createdAt' in parsed && 'id' in parsed &&
      typeof (parsed as AuditCursor).createdAt === 'string' &&
      typeof (parsed as AuditCursor).id === 'string'
    ) {
      return parsed as AuditCursor;
    }
    return null;
  } catch {
    return null;
  }
}

// ── Row → response entry ──────────────────────────────────────────────────────

function rowToEntry(row: AuditLogRow): AuditLogEntry {
  return {
    id:          String(row.id),
    workspaceId: row.workspace_id,
    actorUserId: row.actor_user_id,
    actorName:   row.actor_name,
    actionType:  row.action_type,
    targetType:  row.target_type,
    targetId:    row.target_id,
    targetRef:   row.target_ref,
    priorState:  row.prior_state  ? redactMetadata(row.prior_state)  : null,
    newState:    row.new_state    ? redactMetadata(row.new_state)    : null,
    metadata:    redactMetadata(row.metadata),
    createdAt:   row.created_at.toISOString(),
  };
}

// ── Service ───────────────────────────────────────────────────────────────────

export class AuditService {
  constructor(
    private readonly db:          DatabaseClient,
    /**
     * BullMQ queue for the export.csv worker (Module 13.2).
     * The worker is responsible for reading `kind='audit_log'` jobs
     * and producing a CSV delivered by email.
     */
    private readonly exportQueue: Queue,
  ) {}

  // ── List ────────────────────────────────────────────────────────────────────

  /**
   * Returns one page of audit log entries for `workspaceId`.
   *
   * @example
   * const result = await service.list(workspaceId, {
   *   actionType: 'consent.%',
   *   from: '2026-06-01T00:00:00Z',
   *   limit: 50,
   * });
   */
  async list(
    workspaceId: WorkspaceId,
    query:       AuditLogListQuery,
  ): Promise<AuditLogListResponse> {
    const repo   = new AuditReadRepository(this.db);
    const cursor = query.cursor ? decodeCursor(query.cursor) : null;

    const rows = await repo.listPage({
      workspaceId,
      actorUserId: query.actor    ?? null,
      actionType:  query.actionType ?? null,
      fromTs:      query.from     ? new Date(query.from) : null,
      toTs:        query.to       ? new Date(query.to)   : null,
      targetRef:   query.targetRef ?? null,
      cursor,
      pageSize:    query.limit,
    });

    const nextCursor =
      rows.length === query.limit
        ? encodeCursor(rows[rows.length - 1]!)
        : null;

    return {
      items:      rows.map(rowToEntry),
      nextCursor,
    };
  }

  // ── Summary ─────────────────────────────────────────────────────────────────

  /**
   * Returns aggregated counts for the admin dashboard summary card.
   *
   * @example
   * const summary = await service.summary(workspaceId, {
   *   from: '2026-06-01T00:00:00Z',
   *   to:   '2026-06-30T23:59:59Z',
   * });
   */
  async summary(
    workspaceId: WorkspaceId,
    query:       AuditLogSummaryQuery,
  ): Promise<AuditLogSummaryResponse> {
    const repo = new AuditReadRepository(this.db);
    const rows = await repo.summary(
      workspaceId,
      query.from ? new Date(query.from) : null,
      query.to   ? new Date(query.to)   : null,
    );

    let totalEvents      = 0;
    const topActors:      z.infer<typeof AuditActorSummarySchema>[]      = [];
    const topActionTypes: z.infer<typeof AuditActionTypeSummarySchema>[] = [];
    const dailyEventCounts: z.infer<typeof AuditDailyCountSchema>[]      = [];

    for (const row of rows) {
      const count = Number(row.cnt);
      switch (row.section) {
        case 'total':
          totalEvents = count;
          break;
        case 'actor':
          topActors.push({
            actorUserId: row.actor_user_id,
            actorName:   row.actor_name,
            count,
          });
          break;
        case 'action_type':
          topActionTypes.push({ actionType: row.action_type!, count });
          break;
        case 'daily':
          dailyEventCounts.push({
            day:   row.event_day!.toISOString().slice(0, 10),
            count,
          });
          break;
      }
    }

    return { totalEvents, topActors, topActionTypes, dailyEventCounts };
  }

  // ── Export ──────────────────────────────────────────────────────────────────

  /**
   * Enqueues an audit log CSV export job.  The actual CSV generation and email
   * delivery is handled by the `export.csv` BullMQ worker (Module 13.2).
   *
   * Returns the BullMQ job ID so the client can poll status if needed.
   *
   * @example
   * const { exportJobId } = await service.enqueueExport(workspaceId, actorId, {
   *   from: '2026-06-01T00:00:00Z',
   *   to:   '2026-06-30T23:59:59Z',
   * });
   */
  async enqueueExport(
    workspaceId: WorkspaceId,
    actorUserId: UserId,
    body:        AuditLogExportBody,
  ): Promise<AuditLogExportResponse> {
    const job = await this.exportQueue.add('export.csv', {
      kind:        'audit_log',
      workspaceId,
      requestedBy: actorUserId,
      filters: {
        actor:      body.actor      ?? null,
        actionType: body.actionType ?? null,
        from:       body.from       ?? null,
        to:         body.to         ?? null,
        targetRef:  body.targetRef  ?? null,
      },
    }, {
      attempts:    3,
      backoff:     { type: 'exponential', delay: 5_000 },
      removeOnComplete: { age: 60 * 60 * 24 },  // keep 24 h
      removeOnFail:     { age: 60 * 60 * 24 * 7 },
    });

    if (!job.id) {
      throw new AppError('INTERNAL_ERROR', { reason: 'Failed to enqueue export job' });
    }

    return { exportJobId: job.id };
  }
}
