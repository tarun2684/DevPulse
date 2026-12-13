/**
 * types.ts — Notification type registry for Module 10.1 (PRD §10.1).
 *
 * The registry is a CODE-LEVEL CONSTANT, not a DB table, because notification
 * types are engineered constructs with fixed routing rules, urgency, and
 * audience logic that belong in version-controlled TypeScript, not runtime
 * data. Adding a new type requires a code review and CI gate — intentionally.
 *
 * Rules:
 * - §4.3 — payload fields for individual-data types are post-consent-projection
 *   before they reach this layer (enforced in NotificationsService.enqueue()).
 * - §9.7 — no punitive language; all payloads carry constructive labels.
 * - §4.10.1 — new types default to most restrictive visibility.
 */

import { z } from 'zod';
import type { UserId } from '../../shared/types/branded.js';

// ── Notification type enum ────────────────────────────────────────────────────

/**
 * Closed set of notification types (PRD §10.1).
 * Adding a type here requires a matching entry in NOTIFICATION_CONFIG and
 * a Zod payload schema in NOTIFICATION_PAYLOAD_SCHEMAS.
 * Release-blocking test verifies exhaustiveness (tests/notifications/registry.test.ts).
 */
export const NotificationType = {
  DAILY_REPORT_READY:          'daily_report_ready',
  WEEKLY_DIGEST_READY:         'weekly_digest_ready',
  CRITICAL_ANOMALY:            'critical_anomaly',
  WARNING_ANOMALY:             'warning_anomaly',
  PR_STALE:                   'pr_stale',
  NEW_AI_INSIGHT:              'new_ai_insight',
  REPO_SYNC_FAILURE:           'repo_sync_failure',
  LEAVE_ACKNOWLEDGED:          'leave_acknowledged',
  KUDOS_RECEIVED:              'kudos_received',
  AI_COST_ALERT:               'ai_cost_alert',
  // ── Module 12.4 Billing ─────────────────────────────────────────────────────
  INVOICE_PAID:                'invoice_paid',
  PAYMENT_FAILED_GRACE:        'payment_failed_grace',
  PAYMENT_FAILED_DOWNGRADE:    'payment_failed_downgrade',
  SUBSCRIPTION_CANCELED:       'subscription_canceled',
  TRIAL_7_DAY_REMINDER:        'trial_7_day_reminder',
  TRIAL_2_DAY_WARNING:         'trial_2_day_warning',
  TRIAL_EXPIRED:               'trial_expired',
  // ── Module 13.2 Export ───────────────────────────────────────────────────────
  EXPORT_READY:                'export_ready',
  EXPORT_FAILED:               'export_failed',
  // ── Module 13.3 Scheduled Export ────────────────────────────────────────────
  /**
   * Delivered to recipient_email (which may be an external stakeholder, NOT
   * necessarily a DevPulse user) via email when the scheduled export artifact
   * is ready. Routed via NotificationsService.enqueueExternalEmail — does not
   * create a row in the in-app notifications table.
   */
  SCHEDULED_EXPORT_DELIVERED:  'scheduled_export_delivered',
  /**
   * Sent to the admin who created the schedule (workspace user) when a
   * scheduled export run fails after all retries. In-app + email.
   */
  SCHEDULED_EXPORT_FAILED:     'scheduled_export_failed',
} as const;

export type NotificationType = (typeof NotificationType)[keyof typeof NotificationType];

/** Zod enum derived from the registry — used to validate DB writes. */
export const ZodNotificationType = z.enum([
  NotificationType.DAILY_REPORT_READY,
  NotificationType.WEEKLY_DIGEST_READY,
  NotificationType.CRITICAL_ANOMALY,
  NotificationType.WARNING_ANOMALY,
  NotificationType.PR_STALE,
  NotificationType.NEW_AI_INSIGHT,
  NotificationType.REPO_SYNC_FAILURE,
  NotificationType.LEAVE_ACKNOWLEDGED,
  NotificationType.KUDOS_RECEIVED,
  NotificationType.AI_COST_ALERT,
  NotificationType.INVOICE_PAID,
  NotificationType.PAYMENT_FAILED_GRACE,
  NotificationType.PAYMENT_FAILED_DOWNGRADE,
  NotificationType.SUBSCRIPTION_CANCELED,
  NotificationType.TRIAL_7_DAY_REMINDER,
  NotificationType.TRIAL_2_DAY_WARNING,
  NotificationType.TRIAL_EXPIRED,
  NotificationType.EXPORT_READY,
  NotificationType.EXPORT_FAILED,
  NotificationType.SCHEDULED_EXPORT_DELIVERED,
  NotificationType.SCHEDULED_EXPORT_FAILED,
]);

// ── Urgency ───────────────────────────────────────────────────────────────────

export type NotificationUrgency = 'normal' | 'warning' | 'critical';

// ── Config map ────────────────────────────────────────────────────────────────

export interface NotificationTypeConfig {
  /** Whether the type delivers via email by default (overridden by user preference). */
  default_email:   boolean;
  /** Whether the type delivers via in-app channel by default. */
  default_in_app:  boolean;
  /** Whether the type delivers via mobile push by default. */
  default_push:    boolean;
  /**
   * Phase 2 — Slack adapter stub. Always false in v1; set to true when a
   * Slack workspace integration is configured for this type. The delivery
   * router checks this field so adding Slack support does not require routing
   * logic changes, only an adapter registration and config update.
   */
  default_slack:   boolean;
  /**
   * Phase 2 — Microsoft Teams adapter stub. Same pattern as default_slack.
   */
  default_teams:   boolean;
  /** Routing urgency — drives immediate vs queued delivery and quiet-hours bypass. */
  urgency:         NotificationUrgency;
  /**
   * When true, this type bypasses quiet hours and batching even when the user
   * has configured them (PRD §10.3 — "critical: immediate notification").
   * Must be true for all 'critical' urgency types — enforced by the registry
   * test (tests/notifications/registry.test.ts).
   */
  bypasses_quiet_hours: boolean;
  /**
   * When true, this type is NOT delivered as a standalone notification by
   * default — its payload is bundled into the daily report risk_flags section
   * (PRD §10.1 — warning_anomaly is "bundled into daily_report_ready payload").
   * Users may opt-in to immediate standalone delivery via preferences.
   */
  bundled_in_report_by_default: boolean;
}

/**
 * Authoritative routing configuration for every notification type.
 * Typed as Record<NotificationType, ...> so TypeScript rejects missing entries
 * at compile time.  Runtime test in tests/notifications/registry.test.ts adds
 * a belt-and-suspenders runtime assertion.
 *
 * PRD §10.1 audience notes (audience is resolved at service layer, not here):
 *   daily_report_ready   — recipients per project settings (Module 11.7)
 *   weekly_digest_ready  — same as daily_report
 *   critical_anomaly     — admins + managers in the workspace
 *   warning_anomaly      — bundled into daily report by default; no own audience
 *   pr_stale             — PR author (consent-projected) + workspace admins
 *   new_ai_insight       — subject developer (self) + manager if consent granted
 *   repo_sync_failure    — admins only
 *   leave_acknowledged   — admins only (in-app)
 *   kudos_received       — kudos recipient only (in-app)
 */
export const NOTIFICATION_CONFIG: Record<NotificationType, NotificationTypeConfig> = {

  [NotificationType.DAILY_REPORT_READY]: {
    default_email:               true,
    default_in_app:              true,
    default_push:                false,
    default_slack:               false,
    default_teams:               false,
    urgency:                     'normal',
    bypasses_quiet_hours:        false,
    bundled_in_report_by_default: false,
  },

  [NotificationType.WEEKLY_DIGEST_READY]: {
    default_email:               true,
    default_in_app:              true,
    default_push:                false,
    default_slack:               false,
    default_teams:               false,
    urgency:                     'normal',
    bypasses_quiet_hours:        false,
    bundled_in_report_by_default: false,
  },

  [NotificationType.CRITICAL_ANOMALY]: {
    default_email:               true,
    default_in_app:              true,
    default_push:                false,
    default_slack:               false,
    default_teams:               false,
    // Immediate email + in-app, no quiet-hours deferral (PRD §8.5 / §10.1).
    urgency:                     'critical',
    bypasses_quiet_hours:        true,
    bundled_in_report_by_default: false,
  },

  [NotificationType.WARNING_ANOMALY]: {
    // Warning anomalies are NOT sent as standalone notifications by default.
    // They are included in the daily_report_ready payload as risk_flags.
    // Users may opt-in to per-warning immediate notifications via preferences.
    default_email:               false,
    default_in_app:              false,
    default_push:                false,
    default_slack:               false,
    default_teams:               false,
    urgency:                     'warning',
    bypasses_quiet_hours:        false,
    bundled_in_report_by_default: true,
  },

  [NotificationType.PR_STALE]: {
    default_email:               true,
    default_in_app:              true,
    default_push:                false,
    default_slack:               false,
    default_teams:               false,
    urgency:                     'warning',
    bypasses_quiet_hours:        false,
    bundled_in_report_by_default: false,
  },

  [NotificationType.NEW_AI_INSIGHT]: {
    // In-app only by default (PRD §10.1 — "In-app, normal").
    default_email:               false,
    default_in_app:              true,
    default_push:                false,
    default_slack:               false,
    default_teams:               false,
    urgency:                     'normal',
    bypasses_quiet_hours:        false,
    bundled_in_report_by_default: false,
  },

  [NotificationType.REPO_SYNC_FAILURE]: {
    // Email to admin only (PRD §10.1). bypasses_quiet_hours=true because a
    // broken sync is operationally urgent even outside working hours.
    default_email:               true,
    default_in_app:              false,
    default_push:                false,
    default_slack:               false,
    default_teams:               false,
    urgency:                     'warning',
    bypasses_quiet_hours:        true,
    bundled_in_report_by_default: false,
  },

  [NotificationType.LEAVE_ACKNOWLEDGED]: {
    // In-app to admins (PRD §10.1 — "In-app to admin, normal").
    default_email:               false,
    default_in_app:              true,
    default_push:                false,
    default_slack:               false,
    default_teams:               false,
    urgency:                     'normal',
    bypasses_quiet_hours:        false,
    bundled_in_report_by_default: false,
  },

  [NotificationType.KUDOS_RECEIVED]: {
    // In-app to kudos recipient (PRD §9.5). Not in PRD §10.1 table but
    // triggers are from Module 9.5 kudos insertion.
    default_email:               false,
    default_in_app:              true,
    default_push:                false,
    default_slack:               false,
    default_teams:               false,
    urgency:                     'normal',
    bypasses_quiet_hours:        false,
    bundled_in_report_by_default: false,
  },

  [NotificationType.AI_COST_ALERT]: {
    // Sent to workspace admins when monthly AI spend crosses cost_alert_threshold_pct
    // of monthly_cost_cap_cents (Module 11.6 / Rules §9.10).
    // Email + in-app; bypasses quiet hours because cost overruns are operationally
    // urgent even outside business hours. Urgency='warning' unless already at 100%
    // (auto-disable), in which case the separate audit entry documents the disable.
    default_email:               true,
    default_in_app:              true,
    default_push:                false,
    default_slack:               false,
    default_teams:               false,
    urgency:                     'warning',
    bypasses_quiet_hours:        true,
    bundled_in_report_by_default: false,
  },

  // ── Module 12.4 Billing notification types ───────────────────────────────────

  [NotificationType.INVOICE_PAID]: {
    // Confirmation email when a payment succeeds (PRD §12.4). Admin only.
    default_email:               true,
    default_in_app:              true,
    default_push:                false,
    default_slack:               false,
    default_teams:               false,
    urgency:                     'normal',
    bypasses_quiet_hours:        false,
    bundled_in_report_by_default: false,
  },

  [NotificationType.PAYMENT_FAILED_GRACE]: {
    // Warning: payment failed, workspace in 3-day grace period (PRD §12.4).
    // Email + in-app. Bypasses quiet hours — workspace access is at risk.
    default_email:               true,
    default_in_app:              true,
    default_push:                false,
    default_slack:               false,
    default_teams:               false,
    urgency:                     'warning',
    bypasses_quiet_hours:        true,
    bundled_in_report_by_default: false,
  },

  [NotificationType.PAYMENT_FAILED_DOWNGRADE]: {
    // Warning: grace period expired, workspace downgraded to Free (PRD §12.4).
    // Email + in-app. Bypasses quiet hours — downgrade has already happened.
    default_email:               true,
    default_in_app:              true,
    default_push:                false,
    default_slack:               false,
    default_teams:               false,
    urgency:                     'warning',
    bypasses_quiet_hours:        true,
    bundled_in_report_by_default: false,
  },

  [NotificationType.SUBSCRIPTION_CANCELED]: {
    // Email when admin cancels or plan reaches period-end cancellation (PRD §12.4).
    default_email:               true,
    default_in_app:              false,
    default_push:                false,
    default_slack:               false,
    default_teams:               false,
    urgency:                     'normal',
    bypasses_quiet_hours:        false,
    bundled_in_report_by_default: false,
  },

  [NotificationType.TRIAL_7_DAY_REMINDER]: {
    // Trial countdown: 7 days remaining (PRD §12.2). Email + in-app.
    default_email:               true,
    default_in_app:              true,
    default_push:                false,
    default_slack:               false,
    default_teams:               false,
    urgency:                     'normal',
    bypasses_quiet_hours:        false,
    bundled_in_report_by_default: false,
  },

  [NotificationType.TRIAL_2_DAY_WARNING]: {
    // Trial countdown: 2 days remaining (PRD §12.2). Email + in-app.
    default_email:               true,
    default_in_app:              true,
    default_push:                false,
    default_slack:               false,
    default_teams:               false,
    urgency:                     'warning',
    bypasses_quiet_hours:        false,
    bundled_in_report_by_default: false,
  },

  [NotificationType.TRIAL_EXPIRED]: {
    // Trial has ended, workspace downgraded to Free (PRD §12.2). Email + in-app.
    default_email:               true,
    default_in_app:              true,
    default_push:                false,
    default_slack:               false,
    default_teams:               false,
    urgency:                     'warning',
    bypasses_quiet_hours:        true,
    bundled_in_report_by_default: false,
  },

  // ── Module 13.2 Export notification types ─────────────────────────────────

  [NotificationType.EXPORT_READY]: {
    // Export artifact is ready for download (Module 13.2). Email + in-app.
    // Recipient: the user who requested the export.
    default_email:               true,
    default_in_app:              true,
    default_push:                false,
    default_slack:               false,
    default_teams:               false,
    urgency:                     'normal',
    bypasses_quiet_hours:        false,
    bundled_in_report_by_default: false,
  },

  [NotificationType.EXPORT_FAILED]: {
    // Export job failed after all retries (Module 13.2). Email + in-app.
    // Recipient: the user who requested the export.
    default_email:               true,
    default_in_app:              true,
    default_push:                false,
    default_slack:               false,
    default_teams:               false,
    urgency:                     'warning',
    bypasses_quiet_hours:        false,
    bundled_in_report_by_default: false,
  },

  // ── Module 13.3 Scheduled Export notification types ───────────────────────

  [NotificationType.SCHEDULED_EXPORT_DELIVERED]: {
    // Delivery email to recipient_email (may be external — non-DevPulse user).
    // Routed via enqueueExternalEmail; does NOT create an in-app notification row.
    // Email only. Normal urgency. No quiet-hours bypass — stakeholder delivery
    // can wait until the next working day if batched.
    default_email:               true,
    default_in_app:              false,
    default_push:                false,
    default_slack:               false,
    default_teams:               false,
    urgency:                     'normal',
    bypasses_quiet_hours:        false,
    bundled_in_report_by_default: false,
  },

  [NotificationType.SCHEDULED_EXPORT_FAILED]: {
    // Failure alert to the admin creator when a scheduled run fails after retries.
    // Email + in-app. Bypasses quiet hours — a broken recurring export may
    // affect a stakeholder SLA and the admin should know promptly.
    default_email:               true,
    default_in_app:              true,
    default_push:                false,
    default_slack:               false,
    default_teams:               false,
    urgency:                     'warning',
    bypasses_quiet_hours:        true,
    bundled_in_report_by_default: false,
  },
};

// ── Per-type payload schemas ──────────────────────────────────────────────────
// Each schema validates the payload object BEFORE it is written to notifications.payload.
// All individual-data fields (developer names, PR titles) arrive post-consent-projection
// — the schema enforces this by accepting `subject_label` (which may be 'a team member').

export const DailyReportReadyPayloadSchema = z.object({
  report_id:    z.string().uuid(),
  report_date:  z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  workspace_id: z.string().uuid(),
});
export type DailyReportReadyPayload = z.infer<typeof DailyReportReadyPayloadSchema>;

export const WeeklyDigestReadyPayloadSchema = z.object({
  /** The Monday of the week covered by the digest (ISO date). */
  week_start:   z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  workspace_id: z.string().uuid(),
});
export type WeeklyDigestReadyPayload = z.infer<typeof WeeklyDigestReadyPayloadSchema>;

export const CriticalAnomalyPayloadSchema = z.object({
  anomaly_id:    z.string().uuid(),
  anomaly_type:  z.string().min(1),
  /** Post-consent-projection label — may be developer name or 'a team member'. */
  subject_label: z.string().min(1),
  severity:      z.literal('critical'),
  workspace_id:  z.string().uuid(),
});
export type CriticalAnomalyPayload = z.infer<typeof CriticalAnomalyPayloadSchema>;

export const WarningAnomalyPayloadSchema = z.object({
  anomaly_id:    z.string().uuid(),
  anomaly_type:  z.string().min(1),
  /** Post-consent-projection label. */
  subject_label: z.string().min(1),
  severity:      z.literal('warning'),
  workspace_id:  z.string().uuid(),
});
export type WarningAnomalyPayload = z.infer<typeof WarningAnomalyPayloadSchema>;

export const PrStalePayloadSchema = z.object({
  anomaly_id:    z.string().uuid(),
  pr_id:         z.string().min(1),
  pr_title:      z.string().min(1),
  /** Hours the PR has been open without review activity. */
  age_hours:     z.number().int().nonnegative(),
  repository:    z.string().min(1),
  workspace_id:  z.string().uuid(),
});
export type PrStalePayload = z.infer<typeof PrStalePayloadSchema>;

export const NewAiInsightPayloadSchema = z.object({
  insight_id:    z.string().uuid(),
  insight_type:  z.string().min(1),
  /** Constructive summary of the insight. Never punitive (Rules §9.7). */
  summary:       z.string().min(1).max(500),
  /** 'recognition' | 'flag' | 'suggestion' | 'anomaly' per PRD §4.2 */
  insight_tag:   z.string().min(1),
  workspace_id:  z.string().uuid(),
});
export type NewAiInsightPayload = z.infer<typeof NewAiInsightPayloadSchema>;

export const RepoSyncFailurePayloadSchema = z.object({
  repository_id:   z.string().uuid(),
  repository_name: z.string().min(1),
  /** 'failed' | 'token_expired' matching Module 2.4 health states. */
  health_state:    z.enum(['failed', 'token_expired']),
  workspace_id:    z.string().uuid(),
});
export type RepoSyncFailurePayload = z.infer<typeof RepoSyncFailurePayloadSchema>;

export const LeaveAcknowledgedPayloadSchema = z.object({
  /** membership_id of the developer who submitted the leave entry. */
  membership_id:  z.string().uuid(),
  /** Post-consent-projection label — developer name when consent granted, else 'a team member'. */
  subject_label:  z.string().min(1),
  leave_date:     z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  workspace_id:   z.string().uuid(),
});
export type LeaveAcknowledgedPayload = z.infer<typeof LeaveAcknowledgedPayloadSchema>;

export const KudosReceivedPayloadSchema = z.object({
  kudos_id:      z.string().uuid(),
  /** Name of the giver — always the actual name (kudos are workspace-visible, PRD §9.5). */
  giver_name:    z.string().min(1),
  /** 'pr' | 'commit' | 'general' */
  kudos_target:  z.string().min(1),
  workspace_id:  z.string().uuid(),
});
export type KudosReceivedPayload = z.infer<typeof KudosReceivedPayloadSchema>;

export const AiCostAlertPayloadSchema = z.object({
  workspace_id:              z.string().uuid(),
  /** Spend at the time the alert fired, in USD cents. */
  current_month_cost_cents:  z.number().int().nonnegative(),
  /** The workspace's configured monthly cap, in USD cents. */
  monthly_cost_cap_cents:    z.number().int().positive(),
  /** The threshold percentage that was crossed (e.g. 80). */
  threshold_pct:             z.number().int().min(50).max(100),
  /**
   * True when the alert is because the cap was fully exhausted (100%) and
   * AI has been automatically disabled. False for threshold-crossing alerts
   * below 100%.
   */
  auto_disabled:             z.boolean(),
});
export type AiCostAlertPayload = z.infer<typeof AiCostAlertPayloadSchema>;

// ── Module 12.4 billing payload schemas ──────────────────────────────────────

export const InvoicePaidPayloadSchema = z.object({
  workspace_id:      z.string().uuid(),
  invoice_id:        z.string().uuid(),
  stripe_invoice_id: z.string().min(1),
  amount_cents:      z.number().int().nonnegative(),
  currency:          z.string().length(3),
  /** ISO date string of the invoice. */
  issued_at:         z.string().min(1),
  hosted_invoice_url: z.string().url().nullable(),
});
export type InvoicePaidPayload = z.infer<typeof InvoicePaidPayloadSchema>;

export const PaymentFailedGracePayloadSchema = z.object({
  workspace_id:   z.string().uuid(),
  /** ISO timestamp when the grace period expires. */
  grace_until:    z.string().min(1),
  /** Number of failed attempts so far. */
  attempt_number: z.number().int().min(1),
});
export type PaymentFailedGracePayload = z.infer<typeof PaymentFailedGracePayloadSchema>;

export const PaymentFailedDowngradePayloadSchema = z.object({
  workspace_id: z.string().uuid(),
  /** Plan the workspace was on before downgrade. */
  previous_plan: z.string().min(1),
});
export type PaymentFailedDowngradePayload = z.infer<typeof PaymentFailedDowngradePayloadSchema>;

export const SubscriptionCanceledPayloadSchema = z.object({
  workspace_id:       z.string().uuid(),
  /** Plan that was canceled. */
  plan:               z.string().min(1),
  /** ISO timestamp when access will end (= current_period_end). */
  access_ends_at:     z.string().min(1),
  /** True when the admin explicitly requested cancellation; false when Stripe auto-canceled. */
  admin_initiated:    z.boolean(),
});
export type SubscriptionCanceledPayload = z.infer<typeof SubscriptionCanceledPayloadSchema>;

export const Trial7DayReminderPayloadSchema = z.object({
  workspace_id: z.string().uuid(),
  /** ISO timestamp when the trial ends. */
  trial_ends_at: z.string().min(1),
});
export type Trial7DayReminderPayload = z.infer<typeof Trial7DayReminderPayloadSchema>;

export const Trial2DayWarningPayloadSchema = z.object({
  workspace_id:  z.string().uuid(),
  trial_ends_at: z.string().min(1),
});
export type Trial2DayWarningPayload = z.infer<typeof Trial2DayWarningPayloadSchema>;

export const TrialExpiredPayloadSchema = z.object({
  workspace_id: z.string().uuid(),
  /** ISO timestamp when the trial expired. */
  expired_at:   z.string().min(1),
});
export type TrialExpiredPayload = z.infer<typeof TrialExpiredPayloadSchema>;

// ── Module 13.2 export payload schemas ────────────────────────────────────────

export const ExportReadyPayloadSchema = z.object({
  workspace_id:  z.string().uuid(),
  export_job_id: z.string().uuid(),
  /** Human-readable kind label, e.g. 'metrics_csv'. */
  kind:          z.string().min(1),
  /** ISO timestamp when the artifact expires (7 days after creation). */
  expires_at:    z.string().min(1),
});
export type ExportReadyPayload = z.infer<typeof ExportReadyPayloadSchema>;

export const ExportFailedPayloadSchema = z.object({
  workspace_id:  z.string().uuid(),
  export_job_id: z.string().uuid(),
  kind:          z.string().min(1),
  /** Error message surfaced to the requester. Never contains raw SQL or stack traces. */
  error_summary: z.string().min(1).max(500),
});
export type ExportFailedPayload = z.infer<typeof ExportFailedPayloadSchema>;

// ── Module 13.3 scheduled export payload schemas ──────────────────────────────

export const ScheduledExportDeliveredPayloadSchema = z.object({
  workspace_id:         z.string().uuid(),
  scheduled_export_id:  z.string().uuid(),
  export_job_id:        z.string().uuid(),
  /** Human-readable kind label, e.g. 'metrics_csv'. */
  kind:                 z.string().min(1),
  /** Signed download URL for the artifact. Valid for 1 hour. */
  download_url:         z.string().min(1),
  /** ISO timestamp when the artifact expires (7 days after creation). */
  expires_at:           z.string().min(1),
});
export type ScheduledExportDeliveredPayload = z.infer<typeof ScheduledExportDeliveredPayloadSchema>;

export const ScheduledExportFailedPayloadSchema = z.object({
  workspace_id:         z.string().uuid(),
  scheduled_export_id:  z.string().uuid(),
  kind:                 z.string().min(1),
  /** Error summary for the admin. Never contains raw SQL or stack traces. */
  error_summary:        z.string().min(1).max(500),
});
export type ScheduledExportFailedPayload = z.infer<typeof ScheduledExportFailedPayloadSchema>;

/** Union of all payload types for internal use. */
export type NotificationPayload =
  | DailyReportReadyPayload
  | WeeklyDigestReadyPayload
  | CriticalAnomalyPayload
  | WarningAnomalyPayload
  | PrStalePayload
  | NewAiInsightPayload
  | RepoSyncFailurePayload
  | LeaveAcknowledgedPayload
  | KudosReceivedPayload
  | AiCostAlertPayload
  | InvoicePaidPayload
  | PaymentFailedGracePayload
  | PaymentFailedDowngradePayload
  | SubscriptionCanceledPayload
  | Trial7DayReminderPayload
  | Trial2DayWarningPayload
  | TrialExpiredPayload
  | ExportReadyPayload
  | ExportFailedPayload
  | ScheduledExportDeliveredPayload
  | ScheduledExportFailedPayload;

/**
 * Map from NotificationType to its Zod payload schema.
 * Typed as Record<NotificationType, z.ZodTypeAny> for compile-time exhaustiveness.
 */
export const NOTIFICATION_PAYLOAD_SCHEMAS: Record<NotificationType, z.ZodTypeAny> = {
  [NotificationType.DAILY_REPORT_READY]:        DailyReportReadyPayloadSchema,
  [NotificationType.WEEKLY_DIGEST_READY]:       WeeklyDigestReadyPayloadSchema,
  [NotificationType.CRITICAL_ANOMALY]:          CriticalAnomalyPayloadSchema,
  [NotificationType.WARNING_ANOMALY]:           WarningAnomalyPayloadSchema,
  [NotificationType.PR_STALE]:                  PrStalePayloadSchema,
  [NotificationType.NEW_AI_INSIGHT]:            NewAiInsightPayloadSchema,
  [NotificationType.REPO_SYNC_FAILURE]:         RepoSyncFailurePayloadSchema,
  [NotificationType.LEAVE_ACKNOWLEDGED]:        LeaveAcknowledgedPayloadSchema,
  [NotificationType.KUDOS_RECEIVED]:            KudosReceivedPayloadSchema,
  [NotificationType.AI_COST_ALERT]:             AiCostAlertPayloadSchema,
  [NotificationType.INVOICE_PAID]:              InvoicePaidPayloadSchema,
  [NotificationType.PAYMENT_FAILED_GRACE]:      PaymentFailedGracePayloadSchema,
  [NotificationType.PAYMENT_FAILED_DOWNGRADE]:  PaymentFailedDowngradePayloadSchema,
  [NotificationType.SUBSCRIPTION_CANCELED]:     SubscriptionCanceledPayloadSchema,
  [NotificationType.TRIAL_7_DAY_REMINDER]:      Trial7DayReminderPayloadSchema,
  [NotificationType.TRIAL_2_DAY_WARNING]:       Trial2DayWarningPayloadSchema,
  [NotificationType.TRIAL_EXPIRED]:             TrialExpiredPayloadSchema,
  [NotificationType.EXPORT_READY]:              ExportReadyPayloadSchema,
  [NotificationType.EXPORT_FAILED]:             ExportFailedPayloadSchema,
  [NotificationType.SCHEDULED_EXPORT_DELIVERED]: ScheduledExportDeliveredPayloadSchema,
  [NotificationType.SCHEDULED_EXPORT_FAILED]:   ScheduledExportFailedPayloadSchema,
};

// ── NotificationRequest — the enqueue() input contract ───────────────────────

/**
 * The shape that every caller (reports worker, anomaly service, kudos service, etc.)
 * passes to NotificationsService.enqueue().  The service resolves recipients,
 * applies consent projection, and routes to the correct delivery path.
 *
 * Callers MUST NOT resolve recipient lists themselves — audience resolution lives
 * in the service to ensure consent rules are applied exactly once, in one place.
 */
export interface NotificationRequest {
  workspaceId: string;
  type:        NotificationType;
  payload:     Record<string, unknown>;

  /** Source IDs — at most one set per notification type. */
  sourceAnomalyId?:  string;
  sourceKudosId?:    string;
  sourceReportId?:   string;
  sourceInsightId?:  string;

  /**
   * Audience hint — tells the service which audience resolution strategy to use.
   * 'report_recipients' — fetch from project_report_recipients per Module 11.7.
   * 'workspace_admins'  — all admin-role memberships in the workspace.
   * 'workspace_managers' — all manager-role memberships.
   * 'admins_and_managers' — union of both.
   * 'pr_author'         — the membership_id provided in audienceSubjectId.
   * 'developer_self'    — the developer who is the subject (audienceSubjectId = membership_id).
   * 'developer_and_manager' — subject developer + their manager if consent granted.
   * 'kudos_recipient'   — the recipient membership in audienceSubjectId.
   */
  audienceHint:     AudienceHint;

  /**
   * The membership_id or project_id relevant to audienceHint resolution.
   * Required when audienceHint is 'pr_author', 'developer_self',
   * 'developer_and_manager', or 'kudos_recipient'.
   */
  audienceSubjectId?: string;

  /**
   * For 'developer_and_manager': which consent scope to require on the manager.
   * 'metrics'      — manager must have metrics_consent to receive it.
   * 'ai_narrative' — manager must additionally have ai_narrative_consent.
   */
  managerConsentScope?: 'metrics' | 'ai_narrative';
}

/**
 * Workspace-scoped delivery to known users when the caller has user IDs but
 * not email addresses. The service resolves active memberships and addresses.
 */
export interface UserNotificationRequest {
  workspaceId: string;
  type:        NotificationType;
  recipients:  Array<{ userId: UserId }>;
  payload:     Record<string, unknown>;

  sourceAnomalyId?: string;
  sourceKudosId?:   string;
  sourceReportId?:  string;
  sourceInsightId?: string;
}

export type AudienceHint =
  | 'report_recipients'
  | 'workspace_admins'
  | 'workspace_managers'
  | 'admins_and_managers'
  | 'pr_author'
  | 'developer_self'
  | 'developer_and_manager'
  | 'kudos_recipient';
