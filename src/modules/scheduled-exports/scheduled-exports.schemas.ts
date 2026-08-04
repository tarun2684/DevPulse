/**
 * scheduled-exports.schemas.ts — Zod validation schemas for Module 13.3.
 *
 * Scheduled exports are a Growth-only recurring CSV delivery feature.
 * Only a subset of export kinds are schedulable (no PDF, audit_log, workspace_full —
 * those are point-in-time or admin-sensitive operations).
 *
 * Scope design: unlike Module 13.2 one-shot exports (fixed fromDate/toDate),
 * scheduled exports have NO date range in scope. The worker computes the window
 * at run time from the frequency:
 *   weekly  → last 7 calendar days before the run
 *   monthly → last 30 calendar days before the run
 * Scope only carries optional dimension filters (projectId, membershipId).
 *
 * Rules §8.3: all request validation at controller boundary with Zod.
 * Rules §8.3.4: cross-field constraints live in the schema.
 */

import { z } from 'zod';

// ── Schedulable export kinds ──────────────────────────────────────────────────

/** Subset of ExportKind that can be scheduled (no report_pdf / audit_log_csv / workspace_full). */
export const SCHEDULED_EXPORT_KINDS = [
  'metrics_csv',
  'developer_summary_csv',
  'project_summary_csv',
  'anomaly_log_csv',
] as const;

export type ScheduledExportKind = (typeof SCHEDULED_EXPORT_KINDS)[number];

export const ScheduledExportKindSchema = z.enum(SCHEDULED_EXPORT_KINDS);

// ── Frequency ─────────────────────────────────────────────────────────────────

export const SCHEDULED_EXPORT_FREQUENCIES = ['weekly', 'monthly'] as const;
export type ScheduledExportFrequency = (typeof SCHEDULED_EXPORT_FREQUENCIES)[number];

export const ScheduledExportFrequencySchema = z.enum(SCHEDULED_EXPORT_FREQUENCIES);

// ── Scope schemas (kind-discriminated) ───────────────────────────────────────

/**
 * metrics_csv scope: optional project filter.
 * Window (last 7 or 30 days) is computed at run time.
 */
export const MetricsCsvScheduledScopeSchema = z.object({
  kind:      z.literal('metrics_csv'),
  projectId: z.string().uuid({ message: 'projectId must be a UUID.' }).optional(),
});

/**
 * developer_summary_csv scope: optional project + membership filter.
 * When membershipId is present, the export covers a single developer.
 */
export const DeveloperSummaryCsvScheduledScopeSchema = z.object({
  kind:         z.literal('developer_summary_csv'),
  projectId:    z.string().uuid({ message: 'projectId must be a UUID.' }).optional(),
  membershipId: z.string().uuid({ message: 'membershipId must be a UUID.' }).optional(),
});

/**
 * project_summary_csv scope: optional project filter.
 * When projectId is absent the export covers all projects in the workspace.
 */
export const ProjectSummaryCsvScheduledScopeSchema = z.object({
  kind:      z.literal('project_summary_csv'),
  projectId: z.string().uuid({ message: 'projectId must be a UUID.' }).optional(),
});

/**
 * anomaly_log_csv scope: optional project filter.
 * When projectId is absent the export covers all anomalies in the workspace.
 */
export const AnomalyLogCsvScheduledScopeSchema = z.object({
  kind:      z.literal('anomaly_log_csv'),
  projectId: z.string().uuid({ message: 'projectId must be a UUID.' }).optional(),
});

/** Discriminated union — scope.kind MUST match the top-level kind. */
export const ScheduledExportScopeSchema = z.discriminatedUnion('kind', [
  MetricsCsvScheduledScopeSchema,
  DeveloperSummaryCsvScheduledScopeSchema,
  ProjectSummaryCsvScheduledScopeSchema,
  AnomalyLogCsvScheduledScopeSchema,
]);

export type ScheduledExportScope = z.infer<typeof ScheduledExportScopeSchema>;

// ── Request schemas ───────────────────────────────────────────────────────────

/**
 * POST /workspaces/:id/scheduled-exports
 *
 * @example
 * {
 *   "recipientEmail": "finance@example.com",
 *   "frequency": "weekly",
 *   "kind": "metrics_csv",
 *   "scope": { "kind": "metrics_csv", "projectId": "a1b2c3d4-..." }
 * }
 */
export const CreateScheduledExportSchema = z.object({
  recipientEmail: z
    .string()
    .email({ message: 'recipientEmail must be a valid email address.' })
    .max(254, { message: 'recipientEmail must not exceed 254 characters.' }),
  frequency: ScheduledExportFrequencySchema,
  kind:      ScheduledExportKindSchema,
  scope:     ScheduledExportScopeSchema,
}).refine(
  (v) => v.scope.kind === v.kind,
  { message: 'scope.kind must match the top-level kind.', path: ['scope'] },
);

export type CreateScheduledExportRequest = z.infer<typeof CreateScheduledExportSchema>;

/**
 * PATCH /scheduled-exports/:id
 *
 * All fields are optional; at least one must be present.
 * When frequency changes the service recomputes next_run_at.
 *
 * @example
 * { "recipientEmail": "new-stakeholder@example.com", "active": false }
 */
export const UpdateScheduledExportSchema = z
  .object({
    recipientEmail: z
      .string()
      .email({ message: 'recipientEmail must be a valid email address.' })
      .max(254)
      .optional(),
    frequency: ScheduledExportFrequencySchema.optional(),
    kind:      ScheduledExportKindSchema.optional(),
    scope:     ScheduledExportScopeSchema.optional(),
    active:    z.boolean().optional(),
  })
  .refine(
    (v) => Object.values(v).some((x) => x !== undefined),
    { message: 'At least one field must be provided for PATCH.' },
  )
  .refine(
    (v) => {
      if (v.kind !== undefined && v.scope !== undefined) {
        return v.scope.kind === v.kind;
      }
      return true;
    },
    { message: 'scope.kind must match kind when both are provided.', path: ['scope'] },
  );

export type UpdateScheduledExportRequest = z.infer<typeof UpdateScheduledExportSchema>;

// ── Path / query param schemas ────────────────────────────────────────────────

export const WorkspaceIdParamSchema = z.object({
  workspaceId: z.string().uuid({ message: 'workspaceId must be a UUID.' }),
});

export const ScheduledExportIdParamSchema = z.object({
  scheduledExportId: z.string().uuid({ message: 'scheduledExportId must be a UUID.' }),
});

// ── Response interfaces ───────────────────────────────────────────────────────

export interface ScheduledExportResponse {
  id:                 string;
  workspaceId:        string;
  createdByUserId:    string | null;
  kind:               ScheduledExportKind;
  recipientEmail:     string;
  frequency:          ScheduledExportFrequency;
  scope:              ScheduledExportScope;
  active:             boolean;
  nextRunAt:          string;   // ISO 8601
  lastRunAt:          string | null;
  lastRunStatus:      'success' | 'failed' | null;
  createdAt:          string;
  updatedAt:          string;
}

export interface ScheduledExportsListResponse {
  workspaceId: string;
  items:       ScheduledExportResponse[];
}
