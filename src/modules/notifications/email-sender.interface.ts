/**
 * email-sender.interface.ts — provider-agnostic email delivery contract (Module 10.2).
 *
 * Concrete adapters live in src/modules/notifications/providers/. The interface
 * supports HTML + plain-text multipart messages and exposes a bounce callback
 * hook so hard bounces can propagate to the user's email_deliverable flag.
 *
 * Rules §8.5.1: adapters wrap HTTP calls with RetryClient for transient failures.
 * Hard bounces must NOT be retried — adapters distinguish them by setting
 * BounceEvent.isSoft = false and throwing EmailHardBounceError.
 */

import type { NotificationType } from './types.js';

export interface EmailMessage {
  to:                string;
  subject:           string;
  /** HTML body — rendered by the deliver.email worker using buildEmailTemplate(). */
  htmlBody:          string;
  /** Plain-text fallback (RFC 2045 multipart/alternative). */
  textBody:          string;
  /** Workspace logo URL from object storage — embedded in the HTML template header. */
  workspaceLogoUrl?: string;
  /** Notification type — passed to adapter for provider-side template tagging. */
  notificationType?: NotificationType;
}

export interface EmailSendResult {
  /** Provider message ID for correlation / bounce webhook matching. */
  messageId: string;
}

export interface BounceEvent {
  email:     string;
  /** False = hard bounce (address invalid / blocked); True = soft bounce (mailbox full, etc.). */
  isSoft:    boolean;
  errorCode: string;
}

/** Thrown by adapters when the provider rejects the address permanently. */
export class EmailHardBounceError extends Error {
  constructor(
    public readonly email:     string,
    public readonly errorCode: string,
  ) {
    super(`Hard bounce for ${email}: ${errorCode}`);
    this.name = 'EmailHardBounceError';
  }
}

export interface EmailSender {
  send(message: EmailMessage): Promise<EmailSendResult>;
  /** Optional bounce webhook registration — called once at adapter init. */
  onBounce?(handler: (event: BounceEvent) => Promise<void>): void;
}
