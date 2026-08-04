/**
 * push-adapter.interface.ts — provider-agnostic mobile push delivery contract.
 *
 * Modelled on the EmailSender / LLMProvider pattern (Rules §9.1): the concrete
 * FCM adapter lives in src/modules/notifications/providers/fcm-push-adapter.ts
 * (not implemented in v1). The deliver.push worker depends only on this interface.
 *
 * Token-invalid error: FCM returns UNREGISTERED or INVALID_ARGUMENT when a token
 * is no longer valid. Adapters must throw PushTokenInvalidError in this case so
 * the worker can revoke the token and continue to the next device.
 */

/** Thrown by adapters when FCM reports UNREGISTERED or INVALID_ARGUMENT. */
export class PushTokenInvalidError extends Error {
  constructor(public readonly token: string) {
    super(`Push token is no longer valid: ${token}`);
    this.name = 'PushTokenInvalidError';
  }
}

export interface PushMessage {
  /** FCM / APNS device token. */
  token:    string;
  /** Notification title shown in the OS notification centre. */
  title:    string;
  /** Notification body text. */
  body:     string;
  /** Additional key-value data delivered to the app in the background payload. */
  data?:    Record<string, string>;
}

export interface PushSendResult {
  /** Provider message ID for correlation. */
  messageId: string;
}

export interface PushAdapter {
  send(message: PushMessage): Promise<PushSendResult>;
}

/**
 * No-op stub used in v1 until the FCM adapter is wired.
 * Logs a warning and returns a synthetic message ID so the delivery row
 * records 'delivered' status without crashing the worker.
 */
export class NoopPushAdapter implements PushAdapter {
  constructor(
    private readonly logger: {
      warn(m: string, ctx?: object): void;
    },
  ) {}

  async send(message: PushMessage): Promise<PushSendResult> {
    this.logger.warn('push_adapter.noop.send_called', {
      token: message.token.slice(0, 8) + '…', // truncate for log safety
      title: message.title,
    });
    return { messageId: `noop-${Date.now()}` };
  }
}
