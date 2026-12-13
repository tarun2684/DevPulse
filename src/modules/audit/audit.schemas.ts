/**
 * audit.schemas.ts — Zod request/response schemas for Module 11.8 endpoints.
 *
 * Endpoints:
 *   GET  /api/v1/workspaces/:workspaceId/audit-log
 *   GET  /api/v1/workspaces/:workspaceId/audit-log/summary
 *   POST /api/v1/workspaces/:workspaceId/audit-log/export
 *
 * Rules §8.3.1 — every API request validated at the controller boundary.
 * Rules §8.3.3 — every string length, numeric range, enum, and format bounded.
 * Rules §8.1.5 — response shapes declared here; serializer projects through these.
 */

import { z } from 'zod';
import { AUDIT_ACTION_TYPE_VALUES } from './types.js';

// ── Shared ────────────────────────────────────────────────────────────────────

/** Zod enum for action_type — validated at query time, not at DB write time. */
export const ZodAuditActionType = z.enum(AUDIT_ACTION_TYPE_VALUES);

// ── GET /audit-log query params ───────────────────────────────────────────────

/**
 * Query parameters for the paginated audit log list.
 *
 * @example
 * GET /api/v1/workspaces/ws-uuid/audit-log?actionType=consent.%&from=2026-01-01T00:00:00Z&limit=50
 */
export const AuditLogListQuerySchema = z.object({
  /** Filter by exact actor UUID. */
  actor: z.string().uuid().optional(),

  /**
   * Filter by action type — exact match OR LIKE prefix when the value ends
   * with '%'.  Examples: 'consent.state_changed', 'consent.%', 'billing.%'.
   * Max 120 chars to prevent oversized pattern strings.
   */
  actionType: z.string().max(120).optional(),

  /** Lower bound (inclusive).  ISO 8601 with offset. */
  from: z.string().datetime({ offset: true }).optional(),

  /** Upper bound (inclusive).  ISO 8601 with offset. */
  to: z.string().datetime({ offset: true }).optional(),

  /**
   * Exact match on target_ref.  Format: 'target_type:uuid' or bare uuid.
   * Example: 'membership:550e8400-e29b-41d4-a716-446655440000'
   */
  targetRef: z.string().max(200).optional(),

  /**
   * Opaque cursor from a previous response's `nextCursor` field.
   * Base64-encoded JSON { createdAt, id }.
   */
  cursor: z.string().max(512).optional(),

  /** Page size — max 100 (Rules §8.1.4). */
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export type AuditLogListQuery = z.infer<typeof AuditLogListQuerySchema>;

// ── GET /audit-log/summary query params ──────────────────────────────────────

/**
 * @example
 * GET /api/v1/workspaces/ws-uuid/audit-log/summary?from=2026-06-01T00:00:00Z&to=2026-06-30T23:59:59Z
 */
export const AuditLogSummaryQuerySchema = z.object({
  from: z.string().datetime({ offset: true }).optional(),
  to:   z.string().datetime({ offset: true }).optional(),
});

export type AuditLogSummaryQuery = z.infer<typeof AuditLogSummaryQuerySchema>;

// ── POST /audit-log/export request body ──────────────────────────────────────

/**
 * Enqueues a CSV export job.  Filters mirror the list endpoint so the export
 * matches what the admin was viewing.
 *
 * @example
 * POST /api/v1/workspaces/ws-uuid/audit-log/export
 * { "from": "2026-06-01T00:00:00Z", "to": "2026-06-30T23:59:59Z", "actionType": "billing.%" }
 */
export const AuditLogExportBodySchema = z.object({
  actor:      z.string().uuid().optional(),
  actionType: z.string().max(120).optional(),
  from:       z.string().datetime({ offset: true }).optional(),
  to:         z.string().datetime({ offset: true }).optional(),
  targetRef:  z.string().max(200).optional(),
});

export type AuditLogExportBody = z.infer<typeof AuditLogExportBodySchema>;

// ── Response shapes ───────────────────────────────────────────────────────────

/** A single audit log entry in the list response. */
export const AuditLogEntrySchema = z.object({
  id:            z.string(),    // bigint serialized as string to avoid JS precision loss
  workspaceId:   z.string().uuid(),
  actorUserId:   z.string().uuid().nullable(),
  actorName:     z.string().nullable(),
  actionType:    z.string(),
  targetType:    z.string().nullable(),
  targetId:      z.string().nullable(),
  targetRef:     z.string().nullable(),
  priorState:    z.record(z.string(), z.unknown()).nullable(),
  newState:      z.record(z.string(), z.unknown()).nullable(),
  /** JSONB metadata with secret keys redacted — see AuditService.redactMetadata(). */
  metadata:      z.record(z.string(), z.unknown()),
  createdAt:     z.string(),    // ISO 8601
});

export type AuditLogEntry = z.infer<typeof AuditLogEntrySchema>;

/** Paginated list response. */
export const AuditLogListResponseSchema = z.object({
  items:      z.array(AuditLogEntrySchema),
  /**
   * Opaque cursor for the next page.  Absent when there are no more rows.
   * Pass as `cursor` query param on the next request.
   */
  nextCursor: z.string().nullable(),
});

export type AuditLogListResponse = z.infer<typeof AuditLogListResponseSchema>;

// ── Summary response ──────────────────────────────────────────────────────────

export const AuditActorSummarySchema = z.object({
  actorUserId: z.string().uuid().nullable(),
  actorName:   z.string().nullable(),
  count:       z.number(),
});

export const AuditActionTypeSummarySchema = z.object({
  actionType: z.string(),
  count:      z.number(),
});

export const AuditDailyCountSchema = z.object({
  day:   z.string(),   // YYYY-MM-DD
  count: z.number(),
});

/**
 * Aggregated summary response.
 *
 * @example
 * {
 *   "totalEvents": 1840,
 *   "topActors": [{ "actorUserId": "uuid", "actorName": "Alice", "count": 312 }],
 *   "topActionTypes": [{ "actionType": "auth.login_success", "count": 500 }],
 *   "dailyEventCounts": [{ "day": "2026-06-01", "count": 60 }]
 * }
 */
export const AuditLogSummaryResponseSchema = z.object({
  totalEvents:      z.number(),
  topActors:        z.array(AuditActorSummarySchema),
  topActionTypes:   z.array(AuditActionTypeSummarySchema),
  dailyEventCounts: z.array(AuditDailyCountSchema),
});

export type AuditLogSummaryResponse = z.infer<typeof AuditLogSummaryResponseSchema>;

// ── Export response ───────────────────────────────────────────────────────────

/**
 * @example
 * { "exportJobId": "bull-job-uuid" }
 */
export const AuditLogExportResponseSchema = z.object({
  exportJobId: z.string(),
});

export type AuditLogExportResponse = z.infer<typeof AuditLogExportResponseSchema>;
