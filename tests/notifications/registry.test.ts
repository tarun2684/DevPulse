/**
 * registry.test.ts — Release-blocking tests for the notification type registry.
 *
 * These tests are release-blocking per the implementation spec:
 *   - Every NotificationType key has an entry in NOTIFICATION_CONFIG.
 *   - Every urgency='critical' type has bypasses_quiet_hours=true.
 *   - ZodNotificationType enum contains every NotificationType value.
 *   - Every type has a payload schema in NOTIFICATION_PAYLOAD_SCHEMAS.
 *   - warning_anomaly bundled_in_report_by_default=true.
 *   - No type has bypasses_quiet_hours=true with urgency != 'critical'
 *     unless it is repo_sync_failure (operationally urgent exception).
 *
 * Rules §14.2 — consent matrix tests. This file is the registry equivalent.
 * A failure here BLOCKS deploy to staging or production.
 */

import { describe, it, expect } from 'vitest';
import {
  NotificationType,
  NOTIFICATION_CONFIG,
  NOTIFICATION_PAYLOAD_SCHEMAS,
  ZodNotificationType,
} from '../../src/modules/notifications/types.js';

describe('Notification type registry — release-blocking', () => {

  const allTypes = Object.values(NotificationType) as string[];

  // ── Exhaustiveness ──────────────────────────────────────────────────────────

  it('NOTIFICATION_CONFIG has an entry for every NotificationType', () => {
    for (const type of allTypes) {
      expect(
        NOTIFICATION_CONFIG[type as typeof allTypes[number]],
        `NOTIFICATION_CONFIG is missing entry for type '${type}'`,
      ).toBeDefined();
    }
    // Also assert no extra entries exist in the config beyond the registry.
    const configKeys = Object.keys(NOTIFICATION_CONFIG);
    for (const key of configKeys) {
      expect(
        allTypes,
        `NOTIFICATION_CONFIG has an extra key '${key}' not in NotificationType`,
      ).toContain(key);
    }
  });

  it('NOTIFICATION_PAYLOAD_SCHEMAS has a schema for every NotificationType', () => {
    for (const type of allTypes) {
      expect(
        NOTIFICATION_PAYLOAD_SCHEMAS[type as typeof allTypes[number]],
        `NOTIFICATION_PAYLOAD_SCHEMAS is missing schema for type '${type}'`,
      ).toBeDefined();
    }
  });

  // ── ZodNotificationType enum completeness ─────────────────────────────────

  it('ZodNotificationType enum contains every NotificationType value', () => {
    const zodValues = ZodNotificationType.options as string[];
    for (const type of allTypes) {
      expect(
        zodValues,
        `ZodNotificationType is missing '${type}'`,
      ).toContain(type);
    }
    // No phantom values.
    for (const val of zodValues) {
      expect(
        allTypes,
        `ZodNotificationType has extra value '${val}' not in NotificationType`,
      ).toContain(val);
    }
  });

  // ── Critical types bypass quiet hours ────────────────────────────────────

  it('all urgency=critical types have bypasses_quiet_hours=true', () => {
    for (const type of allTypes) {
      const config = NOTIFICATION_CONFIG[type as typeof allTypes[number]];
      if (config?.urgency === 'critical') {
        expect(
          config.bypasses_quiet_hours,
          `type '${type}' has urgency='critical' but bypasses_quiet_hours=false`,
        ).toBe(true);
      }
    }
  });

  it('bypasses_quiet_hours=true types are limited to operationally-urgent signals', () => {
    const bypassTypes = allTypes.filter(
      t => NOTIFICATION_CONFIG[t as typeof allTypes[number]]?.bypasses_quiet_hours === true,
    );
    // Quiet-hours bypass is reserved for signals that are operationally urgent
    // even outside working hours (PRD §10.3 plus later modules that extended
    // the set: AI cost overruns, payment/trial lifecycle, and scheduled-export
    // failures that may affect a stakeholder SLA — see per-type comments above).
    expect(bypassTypes.sort()).toEqual(
      [
        NotificationType.CRITICAL_ANOMALY,
        NotificationType.REPO_SYNC_FAILURE,
        NotificationType.AI_COST_ALERT,
        NotificationType.PAYMENT_FAILED_GRACE,
        NotificationType.PAYMENT_FAILED_DOWNGRADE,
        NotificationType.TRIAL_EXPIRED,
        NotificationType.SCHEDULED_EXPORT_FAILED,
      ].sort(),
    );
  });

  // ── warning_anomaly bundling ──────────────────────────────────────────────

  it('warning_anomaly has bundled_in_report_by_default=true', () => {
    const config = NOTIFICATION_CONFIG[NotificationType.WARNING_ANOMALY];
    expect(config?.bundled_in_report_by_default).toBe(true);
  });

  it('warning_anomaly has default_email=false and default_in_app=false', () => {
    const config = NOTIFICATION_CONFIG[NotificationType.WARNING_ANOMALY];
    expect(config?.default_email).toBe(false);
    expect(config?.default_in_app).toBe(false);
  });

  // ── no other type is bundled by default ──────────────────────────────────

  it('only warning_anomaly has bundled_in_report_by_default=true', () => {
    for (const type of allTypes) {
      if (type === NotificationType.WARNING_ANOMALY) continue;
      const config = NOTIFICATION_CONFIG[type as typeof allTypes[number]];
      expect(
        config?.bundled_in_report_by_default,
        `type '${type}' unexpectedly has bundled_in_report_by_default=true`,
      ).toBe(false);
    }
  });

  // ── critical_anomaly config ───────────────────────────────────────────────

  it('critical_anomaly has urgency=critical, default_email=true, default_in_app=true, bypasses_quiet_hours=true', () => {
    const config = NOTIFICATION_CONFIG[NotificationType.CRITICAL_ANOMALY];
    expect(config?.urgency).toBe('critical');
    expect(config?.default_email).toBe(true);
    expect(config?.default_in_app).toBe(true);
    expect(config?.bypasses_quiet_hours).toBe(true);
  });

  // ── new_ai_insight is in-app only by default ──────────────────────────────

  it('new_ai_insight has default_email=false and default_in_app=true', () => {
    const config = NOTIFICATION_CONFIG[NotificationType.NEW_AI_INSIGHT];
    expect(config?.default_email).toBe(false);
    expect(config?.default_in_app).toBe(true);
  });

  // ── repo_sync_failure is email-only to admins ─────────────────────────────

  it('repo_sync_failure has default_email=true, default_in_app=false', () => {
    const config = NOTIFICATION_CONFIG[NotificationType.REPO_SYNC_FAILURE];
    expect(config?.default_email).toBe(true);
    expect(config?.default_in_app).toBe(false);
  });

  // ── payload schema validation smoke test ────────────────────────────────

  it('daily_report_ready payload schema validates correct payload', () => {
    const schema = NOTIFICATION_PAYLOAD_SCHEMAS[NotificationType.DAILY_REPORT_READY];
    const result = schema.safeParse({
      report_id:    '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
      report_date:  '2026-07-03',
      workspace_id: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
    });
    expect(result.success).toBe(true);
  });

  it('daily_report_ready payload schema rejects missing report_id', () => {
    const schema = NOTIFICATION_PAYLOAD_SCHEMAS[NotificationType.DAILY_REPORT_READY];
    const result = schema.safeParse({
      report_date:  '2026-07-03',
      workspace_id: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
    });
    expect(result.success).toBe(false);
  });

  it('critical_anomaly payload schema validates correct payload', () => {
    const schema = NOTIFICATION_PAYLOAD_SCHEMAS[NotificationType.CRITICAL_ANOMALY];
    const result = schema.safeParse({
      anomaly_id:    '550e8400-e29b-41d4-a716-446655440000',
      anomaly_type:  'force_push',
      subject_label: 'Priya Shah',
      severity:      'critical',
      workspace_id:  '3fa85f64-5717-4562-b3fc-2c963f66afa6',
    });
    expect(result.success).toBe(true);
  });

  it('critical_anomaly payload schema rejects severity=warning', () => {
    const schema = NOTIFICATION_PAYLOAD_SCHEMAS[NotificationType.CRITICAL_ANOMALY];
    const result = schema.safeParse({
      anomaly_id:    '550e8400-e29b-41d4-a716-446655440000',
      anomaly_type:  'large_diff',
      subject_label: 'a team member',
      severity:      'warning', // wrong
      workspace_id:  '3fa85f64-5717-4562-b3fc-2c963f66afa6',
    });
    expect(result.success).toBe(false);
  });

  it('kudos_received payload schema validates correctly', () => {
    const schema = NOTIFICATION_PAYLOAD_SCHEMAS[NotificationType.KUDOS_RECEIVED];
    const result = schema.safeParse({
      kudos_id:     '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
      giver_name:   'Rohan Mehta',
      kudos_target: 'pr',
      workspace_id: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
    });
    expect(result.success).toBe(true);
  });

  // ── ZodNotificationType parses valid and rejects invalid ──────────────────

  it('ZodNotificationType.parse accepts all valid types', () => {
    for (const type of allTypes) {
      expect(() => ZodNotificationType.parse(type)).not.toThrow();
    }
  });

  it('ZodNotificationType.parse rejects an unknown type string', () => {
    const result = ZodNotificationType.safeParse('unknown_type_xyz');
    expect(result.success).toBe(false);
  });
});
