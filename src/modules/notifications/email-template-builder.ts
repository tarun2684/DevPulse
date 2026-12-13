/**
 * email-template-builder.ts — Per-type HTML + plain-text email rendering.
 *
 * Builds multipart email content (htmlBody + textBody + subject) for each
 * notification type. The HTML uses a minimal inlined-style layout that
 * accommodates a workspace logo header. Rendering is intentionally simple —
 * no template engine dependency — because notification emails are short.
 *
 * Rules §9.7 — no punitive language. All copy is constructive and neutral.
 * Rules §11.6.1 — no PII in log output; payload values already post-consent-projection.
 */

import type { NotificationType } from './types.js';

export interface EmailTemplate {
  subject:           string;
  htmlBody:          string;
  textBody:          string;
}

function htmlWrap(
  subject:          string,
  bodyHtml:         string,
  workspaceLogoUrl: string | undefined,
): string {
  const logoHtml = workspaceLogoUrl
    ? `<img src="${workspaceLogoUrl}" alt="workspace logo" style="max-height:40px;max-width:160px;margin-bottom:16px;" /><br/>`
    : '';
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>${subject}</title></head>
<body style="font-family:sans-serif;color:#1a1a1a;background:#f9f9f9;padding:32px 0;">
  <table width="600" cellpadding="0" cellspacing="0" style="margin:0 auto;background:#fff;border-radius:8px;padding:32px;">
    <tr><td>
      ${logoHtml}
      ${bodyHtml}
      <hr style="margin-top:32px;border:none;border-top:1px solid #e5e5e5;"/>
      <p style="font-size:12px;color:#888;margin-top:16px;">
        You are receiving this from DevPulse. Log in to manage your notification preferences.
      </p>
    </td></tr>
  </table>
</body>
</html>`;
}

function p(text: string): string {
  return `<p style="margin:0 0 16px 0;">${text}</p>`;
}

function strong(text: string): string {
  return `<strong>${text}</strong>`;
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, character => {
    switch (character) {
      case '&': return '&amp;';
      case '<': return '&lt;';
      case '>': return '&gt;';
      case '"': return '&quot;';
      default: return '&#39;';
    }
  });
}

export function buildPlainTextEmailTemplate(
  subject: string,
  body: string,
  workspaceLogoUrl: string | undefined,
): EmailTemplate {
  return {
    subject,
    htmlBody: htmlWrap(escapeHtml(subject), p(escapeHtml(body)), workspaceLogoUrl),
    textBody: body,
  };
}

export function buildEmailTemplate(
  type:             NotificationType | string,
  payload:          Record<string, unknown>,
  workspaceLogoUrl: string | undefined,
): EmailTemplate {
  switch (type) {

    case 'daily_report_ready': {
      const subject = `DevPulse: Daily report ready — ${payload['report_date'] ?? ''}`;
      const bodyHtml = p(`Your daily engineering report for ${strong(String(payload['report_date'] ?? ''))} is ready.`) +
                       p(`Log in to DevPulse to view it.`);
      const textBody = `Your daily engineering report for ${payload['report_date'] ?? ''} is ready.\n\nLog in to DevPulse to view it.`;
      return { subject, htmlBody: htmlWrap(subject, bodyHtml, workspaceLogoUrl), textBody };
    }

    case 'weekly_digest_ready': {
      const subject = `DevPulse: Weekly digest ready — week of ${payload['week_start'] ?? ''}`;
      const bodyHtml = p(`Your weekly engineering digest for the week of ${strong(String(payload['week_start'] ?? ''))} is ready.`) +
                       p(`Log in to DevPulse to view it.`);
      const textBody = `Your weekly engineering digest for the week of ${payload['week_start'] ?? ''} is ready.\n\nLog in to DevPulse to view it.`;
      return { subject, htmlBody: htmlWrap(subject, bodyHtml, workspaceLogoUrl), textBody };
    }

    case 'critical_anomaly': {
      const subject = `[Action needed] DevPulse: ${payload['anomaly_type'] ?? 'anomaly'} detected`;
      const bodyHtml = p(`A critical event was detected in your workspace:`) +
                       p(`${strong(String(payload['anomaly_type'] ?? ''))} — ${payload['subject_label'] ?? 'a team member'}`) +
                       p(`Please log in to DevPulse to review the details and take action.`);
      const textBody = `A critical event was detected in your workspace:\n${payload['anomaly_type'] ?? ''} — ${payload['subject_label'] ?? 'a team member'}\n\nPlease log in to DevPulse to review the details.`;
      return { subject, htmlBody: htmlWrap(subject, bodyHtml, workspaceLogoUrl), textBody };
    }

    case 'pr_stale': {
      const subject = `DevPulse: PR "${payload['pr_title'] ?? ''}" needs attention`;
      const bodyHtml = p(`Pull request ${strong(`"${String(payload['pr_title'] ?? '')}"`)
                         } in ${strong(String(payload['repository'] ?? ''))} has been open for ` +
                         `${payload['age_hours'] ?? ''} hours without review activity.`) +
                       p(`Log in to DevPulse to review it.`);
      const textBody = `PR "${payload['pr_title'] ?? ''}" in ${payload['repository'] ?? ''} has been open for ${payload['age_hours'] ?? ''} hours without review activity.\n\nLog in to DevPulse to review it.`;
      return { subject, htmlBody: htmlWrap(subject, bodyHtml, workspaceLogoUrl), textBody };
    }

    case 'repo_sync_failure': {
      const subject = `DevPulse: Repository sync issue — ${payload['repository_name'] ?? ''}`;
      const bodyHtml = p(`Repository ${strong(String(payload['repository_name'] ?? ''))} has a sync issue (${payload['health_state'] ?? ''}).`) +
                       p(`Please log in to DevPulse → Settings → Integration Management to re-authenticate.`);
      const textBody = `Repository "${payload['repository_name'] ?? ''}" has a sync issue (${payload['health_state'] ?? ''}).\n\nPlease log in to DevPulse → Settings → Integration Management to re-authenticate.`;
      return { subject, htmlBody: htmlWrap(subject, bodyHtml, workspaceLogoUrl), textBody };
    }

    case 'new_ai_insight': {
      const subject = `DevPulse: New insight available`;
      const bodyHtml = p(`A new AI-generated insight is available in your DevPulse workspace.`) +
                       p(`Log in to view your personal dashboard.`);
      const textBody = `A new AI-generated insight is available in your DevPulse workspace.\n\nLog in to view your personal dashboard.`;
      return { subject, htmlBody: htmlWrap(subject, bodyHtml, workspaceLogoUrl), textBody };
    }

    case 'leave_acknowledged': {
      const subject = `DevPulse: Leave entry acknowledged`;
      const bodyHtml = p(`A leave entry has been submitted and is awaiting your review in DevPulse.`) +
                       p(`Log in to view team availability.`);
      const textBody = `A leave entry has been submitted and is awaiting your review in DevPulse.\n\nLog in to view team availability.`;
      return { subject, htmlBody: htmlWrap(subject, bodyHtml, workspaceLogoUrl), textBody };
    }

    case 'kudos_received': {
      const subject = `DevPulse: You received kudos from ${payload['giver_name'] ?? 'a teammate'}`;
      const bodyHtml = p(`${strong(String(payload['giver_name'] ?? 'A teammate'))} gave you kudos in DevPulse!`) +
                       p(`Log in to view and respond.`);
      const textBody = `${payload['giver_name'] ?? 'A teammate'} gave you kudos in DevPulse!\n\nLog in to view and respond.`;
      return { subject, htmlBody: htmlWrap(subject, bodyHtml, workspaceLogoUrl), textBody };
    }

    case 'scheduled_export_delivered': {
      const kind = String(payload['kind'] ?? 'scheduled export');
      const downloadUrl = typeof payload['download_url'] === 'string'
        ? payload['download_url']
        : '';
      const expiresAt = String(payload['expires_at'] ?? '');
      let safeDownloadUrl: string | undefined;
      try {
        const parsedUrl = new URL(downloadUrl);
        if (parsedUrl.protocol === 'https:' || parsedUrl.protocol === 'http:') {
          safeDownloadUrl = escapeHtml(downloadUrl);
        }
      } catch {
        safeDownloadUrl = undefined;
      }

      const subject = `DevPulse: Scheduled ${kind} export is ready`;
      const downloadLink = safeDownloadUrl
        ? `<p><a href="${safeDownloadUrl}">Download your export</a></p>`
        : p('Your scheduled export is ready.');
      const expiry = expiresAt ? `The download link expires at ${expiresAt}.` : '';
      const bodyHtml = p(`Your scheduled ${strong(escapeHtml(kind))} export is ready.`) +
                       downloadLink +
                       (expiry ? p(escapeHtml(expiry)) : '');
      const textBody = safeDownloadUrl
        ? `Your scheduled ${kind} export is ready.\n\nDownload: ${downloadUrl}${expiry ? `\n${expiry}` : ''}`
        : `Your scheduled ${kind} export is ready.`;
      return {
        subject,
        htmlBody: htmlWrap(escapeHtml(subject), bodyHtml, workspaceLogoUrl),
        textBody,
      };
    }

    default: {
      const subject = `DevPulse notification`;
      const bodyHtml = p(`You have a new notification in DevPulse.`) + p(`Log in to view it.`);
      const textBody = `You have a new notification in DevPulse.\n\nLog in to view it.`;
      return { subject, htmlBody: htmlWrap(subject, bodyHtml, workspaceLogoUrl), textBody };
    }
  }
}

export function buildBatchDigestEmailTemplate(
  count:            number,
  workspaceLogoUrl: string | undefined,
): EmailTemplate {
  const subject  = `DevPulse: ${count} pending notification${count !== 1 ? 's' : ''} in your digest`;
  const bodyHtml = p(`You have ${strong(String(count))} pending notification${count !== 1 ? 's' : ''} in DevPulse.`) +
                   p(`Log in to view your daily digest.`);
  const textBody = `You have ${count} pending notification${count !== 1 ? 's' : ''} in DevPulse.\n\nLog in to view your daily digest.`;
  return { subject, htmlBody: htmlWrap(subject, bodyHtml, workspaceLogoUrl), textBody };
}
