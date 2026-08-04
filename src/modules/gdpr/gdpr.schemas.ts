/**
 * Zod schemas for Module 14.6 Privacy and Compliance endpoints.
 *
 * Endpoints:
 *   POST   /api/v1/me/gdpr/export-request           — self-initiated Art.20 export
 *   GET    /api/v1/me/gdpr/requests                 — list own GDPR requests
 *   GET    /api/v1/me/gdpr/requests/:id             — status + download URL
 *   POST   /api/v1/me/gdpr/deletion-request         — self-initiated Art.17 deletion
 *   GET    /api/v1/admin/gdpr/deletion-requests     — admin: pending deletions in workspace
 *   GET    /api/v1/legal/dpa                        — public DPA URL
 *   POST   /api/v1/workspaces/:id/dpa/acknowledge   — admin: record DPA acknowledgement
 */

import { z } from 'zod';

// ── Request schemas ────────────────────────────────────────────────────────────

/**
 * POST /me/gdpr/export-request — no body required.
 * The server derives the user from the session.
 */
export const GdprExportRequestBodySchema = z.object({}).strict();
export type GdprExportRequestBody = z.infer<typeof GdprExportRequestBodySchema>;

/**
 * POST /me/gdpr/deletion-request
 * Requires exact email confirmation (case-sensitive) to prevent accidents.
 *
 * @example
 * { "confirmationText": "alice@acme.com" }
 */
export const GdprDeletionRequestBodySchema = z.object({
  /**
   * Must match the authenticated user's email exactly (case-sensitive).
   * Acts as a UX guard — the user must deliberately type their email to confirm.
   */
  confirmationText: z.string().min(1).max(255),
});
export type GdprDeletionRequestBody = z.infer<typeof GdprDeletionRequestBodySchema>;

/**
 * POST /workspaces/:id/dpa/acknowledge
 *
 * @example
 * { "dpaVersion": "2026-07-01" }
 */
export const DpaAcknowledgeBodySchema = z.object({
  /**
   * The DPA version being acknowledged — must match the current published version
   * returned by GET /api/v1/legal/dpa.
   * Format: YYYY-MM-DD (date the DPA was published / last updated).
   */
  dpaVersion: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'dpaVersion must be a date in YYYY-MM-DD format')
    .max(20),
});
export type DpaAcknowledgeBody = z.infer<typeof DpaAcknowledgeBodySchema>;

// ── Response schemas ───────────────────────────────────────────────────────────

/**
 * A single GDPR request row as returned to the user.
 *
 * @example
 * {
 *   "id": "550e8400-...",
 *   "kind": "export",
 *   "status": "complete",
 *   "requestedAt": "2026-07-13T10:00:00.000Z",
 *   "slaDeadline": "2026-08-12T10:00:00.000Z",
 *   "artifactUrl": "https://storage.example.com/gdpr-exports/...",
 *   "completedAt": "2026-07-13T14:30:00.000Z"
 * }
 */
export const GdprRequestItemSchema = z.object({
  id:           z.string().uuid(),
  kind:         z.enum(['export', 'deletion']),
  status:       z.enum(['received', 'running', 'complete', 'failed']),
  requestedAt:  z.string().datetime(),
  slaDeadline:  z.string().datetime(),
  startedAt:    z.string().datetime().nullable(),
  completedAt:  z.string().datetime().nullable(),
  /** Pre-signed download URL — only present when status='complete' AND kind='export'. */
  artifactUrl:  z.string().url().nullable(),
  error:        z.string().nullable(),
});
export type GdprRequestItem = z.infer<typeof GdprRequestItemSchema>;

export const GdprRequestListResponseSchema = z.object({
  items: z.array(GdprRequestItemSchema),
});
export type GdprRequestListResponse = z.infer<typeof GdprRequestListResponseSchema>;

export const GdprRequestCreatedResponseSchema = z.object({
  requestId:   z.string().uuid(),
  status:      z.enum(['received']),
  slaDeadline: z.string().datetime(),
  message:     z.string(),
});
export type GdprRequestCreatedResponse = z.infer<typeof GdprRequestCreatedResponseSchema>;

/**
 * Admin view of a pending deletion request — includes user identifier for preparation.
 *
 * @example
 * {
 *   "requestId": "...",
 *   "userEmail": "alice@acme.com",
 *   "requestedAt": "...",
 *   "slaDeadline": "..."
 * }
 */
export const AdminPendingDeletionItemSchema = z.object({
  requestId:     z.string().uuid(),
  userId:        z.string().uuid().nullable(),
  requestedAt:   z.string().datetime(),
  slaDeadline:   z.string().datetime(),
  status:        z.enum(['received', 'running']),
});
export type AdminPendingDeletionItem = z.infer<typeof AdminPendingDeletionItemSchema>;

export const AdminPendingDeletionListSchema = z.object({
  items: z.array(AdminPendingDeletionItemSchema),
});

/**
 * Response for GET /api/v1/legal/dpa — public endpoint.
 *
 * @example
 * { "dpaUrl": "https://storage.example.com/legal/dpa-2026-07-01.pdf", "version": "2026-07-01" }
 */
export const DpaInfoResponseSchema = z.object({
  /** Direct URL to the current DPA PDF in object storage. */
  dpaUrl:  z.string().url(),
  version: z.string(),
});
export type DpaInfoResponse = z.infer<typeof DpaInfoResponseSchema>;

export const DpaAcknowledgedResponseSchema = z.object({
  workspaceId:     z.string().uuid(),
  dpaVersion:      z.string(),
  acknowledgedAt:  z.string().datetime(),
  acknowledgedBy:  z.string().uuid(),
});
export type DpaAcknowledgedResponse = z.infer<typeof DpaAcknowledgedResponseSchema>;
