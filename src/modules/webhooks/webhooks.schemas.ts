/**
 * Zod schemas and TypeScript types for the webhooks module (PRD §2.1).
 *
 * Covers:
 *   - WebhookResponse        — public representation of a webhook row
 *   - WebhookFailureResponse — public representation of a failure log entry
 *   - ListWebhooksQuery      — query params for GET /repositories/:id/webhooks
 *   - TriggerResyncBody      — POST /repositories/:id/webhooks/resync
 *   - Webhook receiver query params (GitHub: X-Hub-Signature-256 header)
 *
 * Intentionally excludes secret_ref from all response schemas
 * (Rules §11.1.5 — vault keys never exposed to clients).
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// Closed sets
// ---------------------------------------------------------------------------

export const RegistrationStatusSchema = z.enum([
  'pending',
  'registering',
  'registered',
  'failed',
  'deregistered',
]);

export const DeliveryHealthSchema = z.enum(['healthy', 'degraded', 'failed']);

export type RegistrationStatus = z.infer<typeof RegistrationStatusSchema>;
export type DeliveryHealth     = z.infer<typeof DeliveryHealthSchema>;

// ---------------------------------------------------------------------------
// WebhookResponse — returned by GET /repositories/:id/webhooks and list
// ---------------------------------------------------------------------------

/**
 * Public webhook representation.
 * `secret_ref` is EXCLUDED (vault key, internal only).
 *
 * @example registered webhook
 * {
 *   "id": "3fa85f64-...",
 *   "repository_id": "...",
 *   "registration_status": "registered",
 *   "delivery_health": "healthy",
 *   "consecutive_failures": 0,
 *   "registration_attempts": 1,
 *   "last_delivery_at": "2026-06-06T10:00:00Z",
 *   "created_at": "2026-06-01T09:00:00Z"
 * }
 */
export const WebhookResponseSchema = z.object({
  id:                    z.string().uuid(),
  workspace_id:          z.string().uuid(),
  repository_id:         z.string().uuid(),
  integration_id:        z.string().uuid(),
  external_webhook_id:   z.string().nullable(),
  delivery_url:          z.string(),
  registration_status:   RegistrationStatusSchema,
  registration_attempts: z.number().int(),
  last_attempt_at:       z.string().datetime().nullable(),
  retry_after:           z.string().datetime().nullable(),
  delivery_health:       DeliveryHealthSchema,
  consecutive_failures:  z.number().int(),
  last_delivery_at:      z.string().datetime().nullable(),
  last_failure_at:       z.string().datetime().nullable(),
  created_at:            z.string().datetime(),
  updated_at:            z.string().datetime(),
});

export type WebhookResponse = z.infer<typeof WebhookResponseSchema>;

// ---------------------------------------------------------------------------
// WebhookFailureResponse
// ---------------------------------------------------------------------------

/**
 * @example signature_invalid failure
 * {
 *   "id": "42",
 *   "failure_type": "signature_invalid",
 *   "error_message": "HMAC mismatch — payload rejected",
 *   "attempt_number": 0,
 *   "created_at": "2026-06-06T10:01:22Z"
 * }
 */
export const WebhookFailureResponseSchema = z.object({
  id:               z.string(),        // bigint as string
  failure_type:     z.enum(['delivery', 'registration', 'deregistration', 'signature_invalid']),
  platform_status:  z.number().int().nullable(),
  error_message:    z.string(),
  attempt_number:   z.number().int(),
  platform_event_id: z.string().nullable(),
  created_at:       z.string().datetime(),
});

export type WebhookFailureResponse = z.infer<typeof WebhookFailureResponseSchema>;

// ---------------------------------------------------------------------------
// Query params
// ---------------------------------------------------------------------------

export const ListWebhooksQuerySchema = z.object({
  include_deregistered: z.enum(['true', 'false']).optional().default('false'),
});

export type ListWebhooksQuery = z.infer<typeof ListWebhooksQuerySchema>;

// ---------------------------------------------------------------------------
// POST /repositories/:id/webhooks/resync — re-triggers registration
// ---------------------------------------------------------------------------

/**
 * Body is empty for resync — the operation is determined entirely by the
 * repository ID in the path and the caller's workspace context.
 *
 * @example
 * POST /api/v1/repositories/repo-uuid/webhooks/resync
 * {}
 */
export const TriggerResyncBodySchema = z.object({}).strict();

export const TriggerResyncResponseSchema = z.object({
  webhook_id: z.string().uuid(),
  status:     z.enum(['queued', 'already_registered']),
  message:    z.string(),
});

export type TriggerResyncResponse = z.infer<typeof TriggerResyncResponseSchema>;

// ---------------------------------------------------------------------------
// Webhook receiver — incoming payload validation
// ---------------------------------------------------------------------------

/**
 * GitHub sends the HMAC-SHA256 signature in the X-Hub-Signature-256 header:
 *   sha256=<hex>
 * GitLab sends its secret token in the X-Gitlab-Token header (plaintext).
 *
 * Both are validated by the webhook receiver before any processing.
 * These schemas validate the query params passed by the router — headers
 * are accessed directly via req.headers.
 */
export const WebhookReceiverQuerySchema = z.object({
  // GitHub includes the repo's external ID in the URL we registered
  // We use the repository_id path param instead
}).strict();

// GitLab also passes the project ID in the X-Gitlab-Event-UUID header for tracing
// No body schema needed — the raw body is used for HMAC validation before parsing.
