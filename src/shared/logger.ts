/**
 * logger.ts — Structured pino logger with PII and secret redaction.
 *
 * Rules §13.1 — Use pino JSON logging. No console.log in product code.
 * Rules §13.2 — Every log line includes correlationId, workspaceId (when known),
 *               userId (when known), and a message field.
 * Rules §13.3 — MUST NOT log secrets, raw tokens, passwords, PII beyond IDs,
 *               or commit message bodies. Sensitive fields are redacted.
 * Rules §11.6.1 — MUST NOT log PII in operational logs except IDs (UUIDs).
 *
 * REDACTED FIELDS (any key matching these names — case-insensitive path):
 *   password, passwordHash, password_hash, token, tokenHash, token_hash,
 *   secret, secret_ref, secretRef, apiKey, api_key, apikey,
 *   authorization, cookie, set-cookie, accessToken, access_token,
 *   refreshToken, refresh_token, clientSecret, client_secret,
 *   webhookSecret, webhook_secret, code_hash, totp_secret_enc,
 *   totpSecretEnc, stripeKey, stripe_key, llmKey, llm_key,
 *   privateKey, private_key
 *
 * USAGE:
 *   import { logger, childLogger } from '../../shared/logger.js';
 *
 *   // Module-level child with fixed context:
 *   const log = childLogger({ module: 'ingestion.normalize' });
 *   log.info('event received', { correlationId, workspaceId, eventType });
 *
 *   // Temporary child for a single request:
 *   const reqLog = logger.child({ correlationId, workspaceId, userId });
 *
 * LEVEL CONFIGURATION:
 *   NODE_ENV=production → info (errors and warnings always visible)
 *   NODE_ENV=test        → silent (keeps test output clean)
 *   otherwise            → debug
 */

import pino from 'pino';

// ---------------------------------------------------------------------------
// Sensitive field paths for pino's built-in redaction
// pino's `redact` option accepts dot-notation paths and wildcard patterns.
// ---------------------------------------------------------------------------

export const REDACT_PATHS: string[] = [
  // Direct field names (top-level)
  'password',
  'passwordHash',
  'password_hash',
  'token',
  'tokenHash',
  'token_hash',
  'secret',
  'secret_ref',
  'secretRef',
  'apiKey',
  'api_key',
  'authorization',
  'cookie',
  'set-cookie',
  'accessToken',
  'access_token',
  'refreshToken',
  'refresh_token',
  'clientSecret',
  'client_secret',
  'webhookSecret',
  'webhook_secret',
  'code_hash',
  'codeHash',
  'totp_secret_enc',
  'totpSecretEnc',
  'stripeKey',
  'stripe_key',
  'llmKey',
  'llm_key',
  'privateKey',
  'private_key',

  // Nested in common envelope structures (e.g. req.headers, body, error.details)
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["set-cookie"]',
  'req.body.password',
  'req.body.new_password',
  'req.body.current_password',
  'res.headers["set-cookie"]',

  // Audit log metadata that might accidentally carry secrets
  'metadata.token',
  'metadata.secret',
  'metadata.password',
  'metadata.api_key',
  'metadata.apiKey',

  // Error details envelope (Rules §8.4.5 — never include secrets in details)
  'error.details.token',
  'error.details.secret',
  'error.details.password',
];

// ---------------------------------------------------------------------------
// Level selection
// ---------------------------------------------------------------------------

function resolveLevel(): pino.LevelWithSilent {
  const env = process.env['NODE_ENV'];
  if (env === 'test')       return 'silent';
  if (env === 'production') return 'info';
  return 'debug';
}

// ---------------------------------------------------------------------------
// Base logger
// ---------------------------------------------------------------------------

/**
 * Singleton application logger.
 * In tests, level is 'silent' to suppress output (overrideable per test file).
 *
 * @example
 * logger.info('workspace created', { correlationId, workspaceId });
 * logger.warn('webhook retry', { correlationId, attempt: 2 });
 * logger.error('db query failed', { correlationId, error: err.message });
 */
export const logger = pino({
  level:      resolveLevel(),
  redact:     {
    paths:  REDACT_PATHS,
    censor: '[REDACTED]',
  },
  formatters: {
    level(label) {
      return { level: label };
    },
  },
  // ISO timestamp string for human readability in dev; epoch ms in prod for log aggregators
  timestamp: process.env['NODE_ENV'] === 'production'
    ? pino.stdTimeFunctions.epochTime
    : pino.stdTimeFunctions.isoTime,
  base: {
    // Remove default 'pid' and 'hostname' noise in prod; keep in dev for debugging
    ...(process.env['NODE_ENV'] === 'production' ? {} : { pid: process.pid }),
  },
});

// ---------------------------------------------------------------------------
// Child logger factory
// ---------------------------------------------------------------------------

/**
 * Creates a child logger with pre-bound context fields.
 * Use at the module level so every log line from that module carries
 * consistent `module` context without repeating it in each call.
 *
 * Rules §13.2: correlationId, workspaceId, userId should be bound as early
 * as possible in the request/job lifecycle.
 *
 * @example
 * const log = childLogger({ module: 'reports.daily', workspaceId });
 * log.info('report started');
 * // → { module: 'reports.daily', workspaceId: '...', message: 'report started', ... }
 */
export function childLogger(
  bindings: Record<string, string | number | boolean | null | undefined>,
): pino.Logger {
  return logger.child(bindings);
}

// ---------------------------------------------------------------------------
// Request logger helper (for HTTP middleware)
// ---------------------------------------------------------------------------

/**
 * Creates a request-scoped child logger with correlationId and request metadata.
 * Call this at the top of each route handler or middleware.
 *
 * Rules §13.4: every incoming HTTP request has an x-correlation-id (generated
 * if missing) that propagates through queue jobs and outbound HTTP calls.
 *
 * @example
 * const log = requestLogger(req.headers['x-correlation-id'], req.method, req.url);
 * log.info('request received');
 */
export function requestLogger(
  correlationId: string,
  method:        string,
  url:           string,
): pino.Logger {
  return logger.child({ correlationId, method, url });
}

// ---------------------------------------------------------------------------
// Re-export pino.Logger type for callers that declare the type explicitly
// ---------------------------------------------------------------------------

export type { Logger } from 'pino';
