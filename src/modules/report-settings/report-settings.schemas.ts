/**
 * report-settings.schemas.ts — Module 11.7 Report Settings
 *
 * Closed whitelists for daily/weekly section keys prevent arbitrary JSONB keys
 * from being stored (Rules §5.3.1). Any key not in these sets is rejected with
 * VALIDATION_ERROR before it reaches the repository.
 */

import { z } from 'zod';

// ── Section key whitelists ────────────────────────────────────────────────────

export const DAILY_SECTION_KEYS = [
  'header',
  'per_member',
  'aggregate',
  'project_summary',
  'highlight',
  'risk_flags',
] as const;

export type DailySectionKey = (typeof DAILY_SECTION_KEYS)[number];

export const WEEKLY_SECTION_KEYS = [
  'team_velocity_trend',
  'top_contributor',
  'most_improved',
  'project_momentum',
  'pr_health',
  'team_heartbeat',
  'workload_balance',
] as const;

export type WeeklySectionKey = (typeof WEEKLY_SECTION_KEYS)[number];

// ── Default section configurations ───────────────────────────────────────────

export const DEFAULT_DAILY_SECTIONS: Record<DailySectionKey, boolean> = {
  header:          true,
  per_member:      true,
  aggregate:       true,
  project_summary: true,
  highlight:       true,
  risk_flags:      true,
};

export const DEFAULT_WEEKLY_SECTIONS: Record<WeeklySectionKey, boolean> = {
  team_velocity_trend: true,
  top_contributor:     true,
  most_improved:       true,
  project_momentum:    true,
  pr_health:           true,
  team_heartbeat:      true,
  workload_balance:    true,
};

// ── Zod schemas ───────────────────────────────────────────────────────────────

const DailySectionsSchema = z.object({
  header:          z.boolean().optional(),
  per_member:      z.boolean().optional(),
  aggregate:       z.boolean().optional(),
  project_summary: z.boolean().optional(),
  highlight:       z.boolean().optional(),
  risk_flags:      z.boolean().optional(),
});

const WeeklySectionsSchema = z.object({
  team_velocity_trend: z.boolean().optional(),
  top_contributor:     z.boolean().optional(),
  most_improved:       z.boolean().optional(),
  project_momentum:    z.boolean().optional(),
  pr_health:           z.boolean().optional(),
  team_heartbeat:      z.boolean().optional(),
  workload_balance:    z.boolean().optional(),
});

export const ReportSettingsResponseSchema = z.object({
  workspace_id:    z.string().uuid(),
  daily_sections:  z.record(z.string(), z.boolean()),
  weekly_sections: z.record(z.string(), z.boolean()),
  updated_at:      z.string().datetime(),
});

export type ReportSettingsResponse = z.infer<typeof ReportSettingsResponseSchema>;

/**
 * PATCH body: partial update of daily_sections and/or weekly_sections.
 * At least one of the two blocks is required.
 * Only whitelisted keys within each block are accepted (extra keys → 400).
 *
 * @example update daily sections only
 * { "daily_sections": { "highlight": false, "risk_flags": true } }
 *
 * @example update both
 * {
 *   "daily_sections": { "per_member": false },
 *   "weekly_sections": { "most_improved": false }
 * }
 */
export const PatchReportSettingsBodySchema = z
  .object({
    daily_sections:  DailySectionsSchema.optional(),
    weekly_sections: WeeklySectionsSchema.optional(),
  })
  .refine(
    (v) => v.daily_sections !== undefined || v.weekly_sections !== undefined,
    { message: 'At least one of daily_sections or weekly_sections is required' },
  );

export type PatchReportSettingsBody = z.infer<typeof PatchReportSettingsBodySchema>;

// ── Report recipients ─────────────────────────────────────────────────────────

export const DefaultRecipientSchema = z.object({
  membership_id: z.string().uuid(),
  user_id:       z.string().uuid(),
  email:         z.string().email(),
  full_name:     z.string(),
  role:          z.enum(['admin', 'manager']),
});

export const ProjectSubscriptionSchema = z.object({
  id:           z.string().uuid(),
  project_id:   z.string().uuid(),
  project_name: z.string(),
  user_id:      z.string().uuid(),
  email:        z.string().email(),
  full_name:    z.string(),
  report_type:  z.enum(['daily', 'weekly', 'both']),
  created_at:   z.string().datetime(),
});

export const ReportRecipientsResponseSchema = z.object({
  workspace_id:          z.string().uuid(),
  default_recipients:    z.array(DefaultRecipientSchema),
  project_subscriptions: z.array(ProjectSubscriptionSchema),
});

export type ReportRecipientsResponse = z.infer<typeof ReportRecipientsResponseSchema>;

/**
 * POST /api/v1/projects/:id/subscribers body
 *
 * @example
 * { "user_id": "uuid", "report_type": "daily" }
 */
export const AddSubscriberBodySchema = z.object({
  user_id:     z.string().uuid(),
  report_type: z.enum(['daily', 'weekly', 'both']),
});

export type AddSubscriberBody = z.infer<typeof AddSubscriberBodySchema>;

export const SubscriberResponseSchema = z.object({
  id:          z.string().uuid(),
  workspace_id: z.string().uuid(),
  project_id:  z.string().uuid(),
  user_id:     z.string().uuid(),
  report_type: z.enum(['daily', 'weekly', 'both']),
  created_at:  z.string().datetime(),
});

export type SubscriberResponse = z.infer<typeof SubscriberResponseSchema>;

// ── Scheduled exports ─────────────────────────────────────────────────────────

const ExportScopeSchema = z.object({
  includes: z.array(
    z.enum(['developer_summary', 'project_summary', 'anomaly_log']),
  ),
});

export const ScheduledExportSchema = z.object({
  id:              z.string().uuid(),
  workspace_id:    z.string().uuid(),
  recipient_email: z.string().email(),
  frequency:       z.enum(['weekly', 'monthly']),
  scope:           ExportScopeSchema,
  active:          z.boolean(),
  next_run_at:     z.string().datetime(),
  created_at:      z.string().datetime(),
});

export const ListScheduledExportsResponseSchema = z.object({
  workspace_id: z.string().uuid(),
  items:        z.array(ScheduledExportSchema),
});

export type ListScheduledExportsResponse = z.infer<typeof ListScheduledExportsResponseSchema>;
