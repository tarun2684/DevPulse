/**
 * exports.schemas.ts — Zod validation schemas for Module 13.2 Export Options.
 *
 * Scope shapes are discriminated on `kind`. Each kind has its own scope Zod
 * schema so the controller validates the correct fields at the boundary
 * (Rules §8.3.4 — cross-field constraints live in the schema).
 *
 * Plan gating:
 *   report_pdf              — Growth only  (pdfExport capability)
 *   metrics_csv             — Starter + Growth (dailyReports capability)
 *   developer_summary_csv   — Starter + Growth (dailyReports capability)
 *   project_summary_csv     — All plans
 *   anomaly_log_csv         — Starter + Growth (anomalyDetection !== 'none')
 *   audit_log_csv           — Admin only, any plan
 *   workspace_full          — Admin only, any plan
 *
 * RBAC: admin + manager for report_pdf, metrics_csv, developer_summary_csv,
 *       project_summary_csv, anomaly_log_csv.
 *       Admin only for audit_log_csv and workspace_full.
 */

import { z } from 'zod';

// ── Export kind ───────────────────────────────────────────────────────────────

export const EXPORT_KINDS = [
  'report_pdf',
  'metrics_csv',
  'developer_summary_csv',
  'project_summary_csv',
  'anomaly_log_csv',
  'audit_log_csv',
  'workspace_full',
] as const;

export type ExportKind = (typeof EXPORT_KINDS)[number];

export const ExportKindSchema = z.enum(EXPORT_KINDS);

// ── Export status ─────────────────────────────────────────────────────────────

export const EXPORT_STATUSES = ['pending', 'running', 'ready', 'failed', 'expired'] as const;
export type ExportStatus = (typeof EXPORT_STATUSES)[number];

// ── Scope schemas per kind ────────────────────────────────────────────────────

/** report_pdf — export one specific report as PDF. */
export const ReportPdfScopeSchema = z.object({
  kind:     z.literal('report_pdf'),
  reportId: z.string().uuid({ message: 'reportId must be a UUID.' }),
});

/** Shared date-range + optional project/membership filters for CSV exports. */
const CsvScopeBaseSchema = z.object({
  /** Inclusive start date (YYYY-MM-DD) in workspace timezone. */
  fromDate:     z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'fromDate must be YYYY-MM-DD.'),
  /** Inclusive end date (YYYY-MM-DD) in workspace timezone. Max 365 days from fromDate. */
  toDate:       z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'toDate must be YYYY-MM-DD.'),
  /** Optional filter — restrict to one project. */
  projectId:    z.string().uuid().optional(),
  /** Optional filter — restrict to one membership (developer_summary_csv only). */
  membershipId: z.string().uuid().optional(),
}).refine(
  (v) => v.fromDate <= v.toDate,
  { message: 'fromDate must not be after toDate.', path: ['fromDate'] },
);

export const MetricsCsvScopeSchema = CsvScopeBaseSchema.extend({
  kind: z.literal('metrics_csv'),
});

export const DeveloperSummaryCsvScopeSchema = CsvScopeBaseSchema.extend({
  kind: z.literal('developer_summary_csv'),
});

export const ProjectSummaryCsvScopeSchema = CsvScopeBaseSchema.extend({
  kind: z.literal('project_summary_csv'),
  /** membershipId is not applicable for project-level exports. */
  membershipId: z.undefined().optional(),
});

export const AnomalyLogCsvScopeSchema = CsvScopeBaseSchema.extend({
  kind: z.literal('anomaly_log_csv'),
  membershipId: z.undefined().optional(),
});

export const AuditLogCsvScopeSchema = CsvScopeBaseSchema.extend({
  kind:         z.literal('audit_log_csv'),
  /** Optional actor filter by user ID. */
  actorUserId:  z.string().uuid().optional(),
  projectId:    z.undefined().optional(),
  membershipId: z.undefined().optional(),
});

/** workspace_full — GDPR/delete-workspace export; no scope filters needed. */
export const WorkspaceFullScopeSchema = z.object({
  kind: z.literal('workspace_full'),
});

/** Discriminated union over all scope shapes — validated on POST /exports. */
export const ExportScopeSchema = z.discriminatedUnion('kind', [
  ReportPdfScopeSchema,
  MetricsCsvScopeSchema,
  DeveloperSummaryCsvScopeSchema,
  ProjectSummaryCsvScopeSchema,
  AnomalyLogCsvScopeSchema,
  AuditLogCsvScopeSchema,
  WorkspaceFullScopeSchema,
]);

export type ExportScope = z.infer<typeof ExportScopeSchema>;

// ── Request body ──────────────────────────────────────────────────────────────

/**
 * @openapi POST /api/v1/exports
 *
 * @example request — report PDF
 * { "kind": "report_pdf", "scope": { "kind": "report_pdf", "reportId": "8f14e2a1-..." } }
 *
 * @example request — metrics CSV
 * { "kind": "metrics_csv", "scope": { "kind": "metrics_csv", "fromDate": "2026-06-01", "toDate": "2026-06-30" } }
 *
 * @example request — workspace full (GDPR)
 * { "kind": "workspace_full", "scope": { "kind": "workspace_full" } }
 *
 * @example response 200
 * { "exportJobId": "c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e5f" }
 */
export const CreateExportRequestSchema = ExportScopeSchema;
export type CreateExportRequest = z.infer<typeof CreateExportRequestSchema>;

export interface CreateExportResponse {
  exportJobId: string;
}

// ── Export job response shapes ─────────────────────────────────────────────────

/**
 * Full export job detail returned by GET /exports/:id.
 *
 * @example response — ready
 * {
 *   "id": "c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e5f",
 *   "workspaceId": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
 *   "kind": "metrics_csv",
 *   "status": "ready",
 *   "error": null,
 *   "expiresAt": "2026-07-17T09:00:00.000Z",
 *   "completedAt": "2026-07-10T09:02:15.000Z",
 *   "createdAt": "2026-07-10T09:00:00.000Z",
 *   "downloadUrl": "https://storage.example.com/signed-url-here"
 * }
 */
export const ExportJobDetailSchema = z.object({
  id:                 z.string().uuid(),
  workspaceId:        z.string().uuid(),
  requestedByUserId:  z.string().uuid().nullable(),
  kind:               ExportKindSchema,
  scope:              z.record(z.string(), z.unknown()),
  status:             z.enum(EXPORT_STATUSES),
  error:              z.string().nullable(),
  artifactSizeBytes:  z.number().int().nullable(),
  expiresAt:          z.string().datetime(),
  completedAt:        z.string().datetime().nullable(),
  createdAt:          z.string().datetime(),
  /** Present only when status = 'ready' AND not yet expired. Freshly signed on each read. */
  downloadUrl:        z.string().url().nullable(),
});
export type ExportJobDetail = z.infer<typeof ExportJobDetailSchema>;

/**
 * Summary shape returned in paginated list (no scope, no downloadUrl in list).
 *
 * @example
 * {
 *   "id": "c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e5f",
 *   "workspaceId": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
 *   "kind": "metrics_csv",
 *   "status": "ready",
 *   "error": null,
 *   "expiresAt": "2026-07-17T09:00:00.000Z",
 *   "completedAt": "2026-07-10T09:02:15.000Z",
 *   "createdAt": "2026-07-10T09:00:00.000Z"
 * }
 */
export const ExportJobSummarySchema = z.object({
  id:                z.string().uuid(),
  workspaceId:       z.string().uuid(),
  kind:              ExportKindSchema,
  status:            z.enum(EXPORT_STATUSES),
  error:             z.string().nullable(),
  artifactSizeBytes: z.number().int().nullable(),
  expiresAt:         z.string().datetime(),
  completedAt:       z.string().datetime().nullable(),
  createdAt:         z.string().datetime(),
});
export type ExportJobSummary = z.infer<typeof ExportJobSummarySchema>;

// ── List query ────────────────────────────────────────────────────────────────

export const ExportsListQuerySchema = z.object({
  kind:      ExportKindSchema.optional(),
  status:    z.enum(EXPORT_STATUSES).optional(),
  cursor:    z.string().optional(),
  page_size: z.coerce.number().int().min(1).max(100).default(20),
});
export type ExportsListQuery = z.infer<typeof ExportsListQuerySchema>;

export interface ExportsListResponse {
  workspaceId: string;
  items:       ExportJobSummary[];
  nextCursor:  string | null;
}

// ── Path params ───────────────────────────────────────────────────────────────

export const ExportJobIdParamSchema = z.object({
  workspaceId:   z.string().uuid(),
  exportJobId:   z.string().uuid(),
});

export const WorkspaceIdParamSchema = z.object({
  workspaceId: z.string().uuid(),
});
