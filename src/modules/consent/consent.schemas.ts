/**
 * Zod schemas for the consent module.
 * These schemas are the single source of validation truth; they are shared
 * with the web client via the monorepo's shared-types package.
 *
 * Rules §8.3.1: every API request validated at the controller boundary.
 * Rules §3.2:  no `any`; use `unknown` + guards.
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// Consent state values
// ---------------------------------------------------------------------------

export const ConsentStateSchema = z.enum([
  'not_invited',
  'pending',
  'accepted_no_consent',
  'individual_consent',
  'paused',
]);

export const ConsentScopeSchema = z.enum(['metrics', 'ai_narrative']);

// ---------------------------------------------------------------------------
// PATCH /memberships/:membershipId/consent
// Developer updates their own consent level or pauses/resumes tracking.
//
// action = 'pause'   — pause tracking (any active state → paused)
// action = 'resume'  — resume from paused (restores pre_pause_state; consent
//                      flags reapplied from the request or left unchanged)
// action = 'update'  — change scope flags while in an active consent state
//
// Rules §4.5.1: only developer changes their own consent.
// Rules §4.4.1: admin/manager override → 403 CONSENT_SELF_ONLY.
// ---------------------------------------------------------------------------

export const UpdateConsentBodySchema = z.object({
  /**
   * What the developer wants to do.
   * - 'pause'  : immediately stop data collection; no scope flags needed
   * - 'resume' : re-activate from paused; optionally supply new scope flags
   * - 'update' : change metrics_consent / ai_narrative_consent while active
   *
   * @example { "action": "pause" }
   * @example { "action": "update", "metrics_consent": true, "ai_narrative_consent": false }
   * @example { "action": "resume", "metrics_consent": true, "ai_narrative_consent": true }
   */
  action: z.enum(['pause', 'resume', 'update']),

  /**
   * Opt into metric drill-down visibility for managers.
   * Required when action = 'update'; optional when action = 'resume'.
   */
  metrics_consent: z.boolean().optional(),

  /**
   * Opt into AI weekly narrative sharing with managers.
   * Required when action = 'update'; optional when action = 'resume'.
   */
  ai_narrative_consent: z.boolean().optional(),
}).superRefine((val, ctx) => {
  if (val.action === 'update') {
    if (val.metrics_consent === undefined && val.ai_narrative_consent === undefined) {
      ctx.addIssue({
        code:    z.ZodIssueCode.custom,
        path:    ['metrics_consent'],
        message: 'At least one of metrics_consent or ai_narrative_consent must be provided for action=update.',
      });
    }
  }
});

export type UpdateConsentBody = z.infer<typeof UpdateConsentBodySchema>;

// ---------------------------------------------------------------------------
// GET /memberships/:membershipId/consent  — response shape
// ---------------------------------------------------------------------------

export const ConsentStateResponseSchema = z.object({
  membership_id:        z.string().uuid(),
  state:                ConsentStateSchema,
  metrics_consent:      z.boolean(),
  ai_narrative_consent: z.boolean(),
  invited_at:           z.string().datetime().nullable(),
  accepted_at:          z.string().datetime().nullable(),
  consent_granted_at:   z.string().datetime().nullable(),
  paused_at:            z.string().datetime().nullable(),
  updated_at:           z.string().datetime(),
});

export type ConsentStateResponse = z.infer<typeof ConsentStateResponseSchema>;

// ---------------------------------------------------------------------------
// Member list entry (used in GET /workspaces/:id/members)
// Consent-aware: name and email are present only when the workspace is not in
// pseudonymisation mode; the service layer enforces this, not the schema.
// ---------------------------------------------------------------------------

export const MemberConsentEntrySchema = z.object({
  membership_id:        z.string().uuid(),
  user_id:              z.string().uuid(),
  role:                 z.enum(['admin', 'manager', 'developer']),
  membership_status:    z.enum(['invited', 'active', 'removed']),
  /** Null when pseudonymise = true on the workspace. */
  full_name:            z.string().nullable(),
  /** Null when pseudonymise = true on the workspace. */
  email:                z.string().nullable(),
  consent_state:        ConsentStateSchema.nullable(),
  metrics_consent:      z.boolean(),
  ai_narrative_consent: z.boolean(),
  invited_at:           z.string().datetime().nullable(),
  accepted_at:          z.string().datetime().nullable(),
  consent_granted_at:   z.string().datetime().nullable(),
  paused_at:            z.string().datetime().nullable(),
});

export type MemberConsentEntry = z.infer<typeof MemberConsentEntrySchema>;
