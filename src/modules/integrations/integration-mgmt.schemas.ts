/**
 * integration-mgmt.schemas.ts — Zod schemas for Module 11.5 Integration Management.
 *
 * Security: token_ref and secret_ref are NEVER included in any schema here.
 * Rules §11.1.5 — raw tokens never leave the vault layer.
 */

import { z } from 'zod';

// ── Shared enums ──────────────────────────────────────────────────────────────

export const IntegrationHealthSchema = z.enum([
  'connected',
  'token_expired',
  'webhook_error',
  'disconnected',
]);

export const RegistrationStatusSchema = z.enum([
  'pending',
  'registering',
  'registered',
  'failed',
  'deregistered',
]);

export const DeliveryHealthSchema = z.enum(['healthy', 'degraded', 'failed']);

// ── Integration summary (list item) ──────────────────────────────────────────

export const AdminIntegrationSummarySchema = z.object({
  id:                              z.string().uuid(),
  workspace_id:                    z.string().uuid(),
  platform:                        z.enum(['github', 'gitlab']),
  scope:                           z.enum(['org', 'group', 'personal']),
  external_account_id:             z.string(),
  external_account_name:           z.string(),
  external_account_url:            z.string().url().nullable(),
  avatar_url:                      z.string().url().nullable(),
  token_type:                      z.enum(['oauth', 'pat']),
  health:                          IntegrationHealthSchema,
  last_health_check_at:            z.string().datetime().nullable(),
  last_used_at:                    z.string().datetime().nullable(),
  disconnected_at:                 z.string().datetime().nullable(),
  installed_at:                    z.string().datetime(),
  updated_at:                      z.string().datetime(),
  count_of_monitored_repositories: z.number().int().min(0),
});

export type AdminIntegrationSummary = z.infer<typeof AdminIntegrationSummarySchema>;

// ── Webhook health entry (per-repo) ──────────────────────────────────────────

export const WebhookHealthEntrySchema = z.object({
  webhook_id:            z.string().uuid(),
  repository_id:         z.string().uuid(),
  repository_name:       z.string(),
  platform:              z.enum(['github', 'gitlab']),
  html_url:              z.string().url().nullable(),
  registration_status:   RegistrationStatusSchema,
  delivery_health:       DeliveryHealthSchema,
  consecutive_failures:  z.number().int().min(0),
  last_delivery_at:      z.string().datetime().nullable(),
  last_failure_at:       z.string().datetime().nullable(),
  last_attempt_at:       z.string().datetime().nullable(),
  retry_after:           z.string().datetime().nullable(),
  created_at:            z.string().datetime(),
  updated_at:            z.string().datetime(),
});

export type WebhookHealthEntry = z.infer<typeof WebhookHealthEntrySchema>;

// ── Integration detail (full) ─────────────────────────────────────────────────

export const AdminIntegrationDetailSchema = AdminIntegrationSummarySchema.extend({
  webhook_health: z.array(WebhookHealthEntrySchema),
});

export type AdminIntegrationDetail = z.infer<typeof AdminIntegrationDetailSchema>;

// ── Webhook failure entry ─────────────────────────────────────────────────────

export const WebhookFailureEntrySchema = z.object({
  id:               z.string(),   // bigint serialised as string
  repository_id:    z.string().uuid(),
  repository_name:  z.string(),
  webhook_id:       z.string().uuid(),
  failure_type:     z.enum(['delivery', 'registration', 'deregistration', 'signature_invalid']),
  platform_status:  z.number().int().nullable(),
  error_message:    z.string(),
  attempt_number:   z.number().int(),
  platform_event_id: z.string().nullable(),
  created_at:       z.string().datetime(),
});

export type WebhookFailureEntry = z.infer<typeof WebhookFailureEntrySchema>;

// ── List integrations ─────────────────────────────────────────────────────────

export const ListIntegrationsResponseSchema = z.object({
  items: z.array(AdminIntegrationSummarySchema),
});

export type ListIntegrationsResponse = z.infer<typeof ListIntegrationsResponseSchema>;

// ── Get integration detail ────────────────────────────────────────────────────

export const GetIntegrationResponseSchema = AdminIntegrationDetailSchema;
export type GetIntegrationResponse = AdminIntegrationDetail;

// ── Reconnect ─────────────────────────────────────────────────────────────────

export const ReconnectResponseSchema = z.object({
  auth_url:   z.string().url(),
  state:      z.string(),
  expires_at: z.string().datetime(),
});

export type ReconnectResponse = z.infer<typeof ReconnectResponseSchema>;

// ── Health check ──────────────────────────────────────────────────────────────

export const HealthCheckResponseSchema = AdminIntegrationSummarySchema;
export type HealthCheckResponse = AdminIntegrationSummary;

// ── Disconnect ────────────────────────────────────────────────────────────────

export const DisconnectIntegrationResponseSchema = z.object({
  id:                          z.string().uuid(),
  health:                      z.literal('disconnected'),
  disconnected_at:             z.string().datetime(),
  monitored_repos_unset:       z.number().int().min(0),
});

export type DisconnectIntegrationResponse = z.infer<typeof DisconnectIntegrationResponseSchema>;

// ── Webhook health list ───────────────────────────────────────────────────────

export const ListWebhookHealthResponseSchema = z.object({
  integration_id: z.string().uuid(),
  items:          z.array(WebhookHealthEntrySchema),
});

export type ListWebhookHealthResponse = z.infer<typeof ListWebhookHealthResponseSchema>;

// ── Webhook failures list (paginated) ────────────────────────────────────────

export const ListWebhookFailuresQuerySchema = z.object({
  cursor:    z.string().optional(),
  page_size: z.coerce.number().int().min(1).max(100).default(50),
});

export type ListWebhookFailuresQuery = z.infer<typeof ListWebhookFailuresQuerySchema>;

export const ListWebhookFailuresResponseSchema = z.object({
  integration_id: z.string().uuid(),
  items:          z.array(WebhookFailureEntrySchema),
  next_cursor:    z.string().nullable(),
});

export type ListWebhookFailuresResponse = z.infer<typeof ListWebhookFailuresResponseSchema>;
