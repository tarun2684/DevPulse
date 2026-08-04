/**
 * anomaly-notification.router.ts — Module 8.5 Anomaly Notification routing
 * engine. Applied AFTER an anomaly row is committed by 8.1/8.2/8.3/8.4 (via
 * {@link AnomalyService.recordAnomaly}).
 *
 * Severity tiers (PRD §8.5):
 *   CRITICAL — immediate fan-out to every admin + manager membership in the
 *     workspace, bypassing quiet hours. Delivered via NotificationsService
 *     .deliverImmediate (email + in_app per recipient preference).
 *   WARNING  — no immediate action here. Read later by the Module 5.2 daily
 *     report composer (reports.repository.ts findRiskFlags UNION), filtered
 *     on severity='warning' AND acknowledged=false.
 *   INFO     — no action. Anomaly log only (queryable via GET /anomalies).
 *
 * Promotion: a workspace admin can add additional types to
 * anomaly_rules.immediate_alert_types to force CRITICAL-style immediate
 * routing for a type that would otherwise be 'warning' or 'info' (PRD §8.5).
 * This router treats "severity === 'critical' OR type is in
 * immediate_alert_types" as the immediate-routing condition.
 *
 * Consent (Rules §4.2): for subject_type='developer' anomalies, the
 * notification payload/email body must never name a non-consented developer.
 * ConsentGuard is applied here with scope 'metrics' (the anomaly is a
 * metrics-derived signal, not an AI narrative) — aggregate_only decisions
 * fold the subject to "a team member" in the outgoing payload and email body.
 *
 * Rules §5.4.3: no external I/O inside a DB transaction — this router is
 * invoked by AnomalyService AFTER the anomaly insert transaction commits.
 */

import type { AnomalyRow } from './anomaly.repository.js';
import type { AnomalyRulesRow } from './anomaly.repository.js';
import type { NotificationsService } from '../notifications/notifications.service.js';
import type { ConsentGuard, ViewerContext } from '../consent/consent.guard.js';
import type { WorkspaceId, MembershipId, Role } from '../../shared/types/branded.js';
import { toMembershipId } from '../../shared/types/branded.js';
import { AppError } from '../../shared/errors/codes.js';

/** Minimal recipient shape — admin/manager memberships eligible for critical anomaly fan-out. */
export interface NotificationRecipient {
  userId:        string;
  email:         string;
  membershipId:  MembershipId;
  role:          Role;
}

/** Resolves the human-readable label for a developer subject under the consent guard, the project/workspace name otherwise. */
export interface SubjectLabelResolver {
  resolveDeveloperName(membershipId: MembershipId): Promise<string>;
  resolveProjectName(projectId: string): Promise<string>;
  /** Resolves a pull request's title for notification display (Module 8.3). */
  resolvePrTitle(prId: string): Promise<string>;
}

export interface AnomalyNotificationRouterDeps {
  notificationsService: NotificationsService;
  consentGuard:          ConsentGuard;
  labelResolver:         SubjectLabelResolver;
  /** Admin + manager memberships for the workspace — fan-out recipient list. */
  findRecipients: (workspaceId: WorkspaceId) => Promise<NotificationRecipient[]>;
  logger: {
    info:  (m: string, ctx?: object) => void;
    warn:  (m: string, ctx?: object) => void;
  };
}

const ANOMALY_NOTIFICATION_TYPE = 'anomaly_critical';

export class AnomalyNotificationRouter {
  constructor(private readonly deps: AnomalyNotificationRouterDeps) {}

  /**
   * Routes a freshly-inserted anomaly per its severity. No-op for
   * 'warning'/'info' unless the type has been promoted via
   * anomaly_rules.immediate_alert_types.
   *
   * @example
   * await router.route(anomaly, rules);
   */
  async route(anomaly: AnomalyRow, rules: AnomalyRulesRow): Promise<void> {
    const isImmediate = anomaly.severity === 'critical' || rules.immediate_alert_types.includes(anomaly.type);
    if (!isImmediate) {
      this.deps.logger.info('anomaly.routed_deferred', { anomalyId: anomaly.id, severity: anomaly.severity, type: anomaly.type });
      return;
    }

    const subjectLabel = await this.#resolveSubjectLabel(anomaly);
    const recipients    = await this.deps.findRecipients(anomaly.workspace_id);

    const subject = this.#buildEmailSubject(anomaly, subjectLabel);
    const body    = this.#buildEmailBody(anomaly, subjectLabel);

    await Promise.all(
      recipients.map((recipient) =>
        this.deps.notificationsService.deliverImmediate({
          workspaceId:     anomaly.workspace_id,
          userId:           recipient.userId as never,
          userEmail:        recipient.email,
          type:             ANOMALY_NOTIFICATION_TYPE,
          payload: {
            anomaly_id:    anomaly.id,
            anomaly_type:  anomaly.type,
            severity:      anomaly.severity,
            subject_type:  anomaly.subject_type,
            subject_label: subjectLabel,
          },
          email: { subject, body },
          sourceAnomalyId: anomaly.id,
        }),
      ),
    );

    this.deps.logger.info('anomaly.routed_immediate', {
      anomalyId:      anomaly.id,
      type:           anomaly.type,
      severity:       anomaly.severity,
      recipientCount: recipients.length,
    });
  }

  /**
   * Resolves the label to use in the notification — a real name for
   * project/workspace subjects (no consent concern), or the developer's
   * name ONLY if metrics_consent is granted; otherwise "a team member"
   * (Rules §4.2/§4.3, applied here because the anomaly is a metrics signal).
   *
   * subject_type='pull_request' (Module 8.3): the PR title itself carries
   * no consent concern (it is not source code, Rules §5.7.1 distinguishes
   * metadata from content), but the AUTHOR named alongside it is a separate
   * developer subject read from `detail.author_membership_id` — gated
   * exactly like a developer subject_type would be.
   */
  async #resolveSubjectLabel(anomaly: AnomalyRow): Promise<string> {
    if (anomaly.subject_type === 'project') {
      return this.deps.labelResolver.resolveProjectName(anomaly.subject_id);
    }
    if (anomaly.subject_type === 'workspace') {
      return 'the team';
    }
    if (anomaly.subject_type === 'pull_request') {
      const title = await this.deps.labelResolver.resolvePrTitle(anomaly.subject_id);
      const authorMembershipId = anomaly.detail.author_membership_id;
      if (typeof authorMembershipId !== 'string') return `"${title}"`;
      const authorLabel = await this.#resolveDeveloperLabel(toMembershipId(authorMembershipId), anomaly.workspace_id);
      return `"${title}" (author: ${authorLabel})`;
    }

    // subject_type === 'developer'
    return this.#resolveDeveloperLabel(toMembershipId(anomaly.subject_id), anomaly.workspace_id);
  }

  /**
   * Shared consent-gated developer-name resolution — used both for
   * subject_type='developer' anomalies and for naming the author inside a
   * subject_type='pull_request' anomaly's label (Module 8.3).
   */
  async #resolveDeveloperLabel(subjectMembershipId: MembershipId, workspaceId: AnomalyRow['workspace_id']): Promise<string> {
    // System-level viewer context for the consent check: anomaly routing is
    // a workspace-wide system action, not a single manager's request, so we
    // check as if any manager were viewing (the strictest non-self check —
    // Rules §4.2.1, no bypass for "system" actions).
    const systemViewer: ViewerContext = {
      membershipId: toMembershipId('00000000-0000-0000-0000-000000000000'),
      userId:       'system',
      role:         'manager',
      workspaceId,
    };

    try {
      const checked = await this.deps.consentGuard.assertCanView(systemViewer, subjectMembershipId, 'metrics');
      if (checked.decision === 'full') {
        return this.deps.labelResolver.resolveDeveloperName(subjectMembershipId);
      }
      return 'a team member';
    } catch (err) {
      if (err instanceof AppError && (err.code === 'CONSENT_NOT_GRANTED' || err.code === 'TRACKING_PAUSED')) {
        return 'a team member';
      }
      throw err;
    }
  }

  #buildEmailSubject(anomaly: AnomalyRow, subjectLabel: string): string {
    const labels: Record<string, string> = {
      force_push:                'Critical: force push on protected branch detected',
      pr_merged_without_review:  'Critical: pull request merged without review',
      large_diff:                'Alert: unusually large diff detected',
      file_deletion_spike:       'Alert: unusual file deletion spike detected',
    };
    return labels[anomaly.type] ?? `Anomaly alert: ${anomaly.type.replace(/_/g, ' ')}`;
  }

  #buildEmailBody(anomaly: AnomalyRow, subjectLabel: string): string {
    return `A ${anomaly.severity} anomaly was detected involving ${subjectLabel}: ${anomaly.type.replace(/_/g, ' ')}. ` +
      `Detected at ${anomaly.detected_at.toISOString()}. View details in the DevPulse anomaly log.`;
  }
}
