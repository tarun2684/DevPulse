/**
 * Zod schemas for the normalization pipeline admin API (PRD §2.5).
 *
 * Covers:
 *   - NormalizationResultResponse   — outcome of a single normalization run
 *   - LinkUnresolvedAuthorBody      — POST to link an unresolved author
 *   - NormalizedEventListQuery      — GET query params for normalized events list
 *   - UnresolvedAuthorsQuery        — GET query params for unresolved authors list
 *
 * No individual developer data is returned from normalization admin endpoints
 * without ConsentGuard enforcement in the controller.
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// Normalization outcome
// ---------------------------------------------------------------------------

export const NormalizationOutcomeSchema = z.enum([
  'normalized',
  'duplicate',
  'dropped_consent',
  'dropped_unsupported',
  'dropped_no_commits',
  'error',
]);

/**
 * @example normalized push
 * {
 *   "rawEventId": "847234",
 *   "outcome": "normalized",
 *   "normalizedEventId": "3fa85f64-...",
 *   "commitsInserted": 3,
 *   "commitsExcluded": 1,
 *   "issueRefsInserted": 2
 * }
 *
 * @example duplicate
 * { "rawEventId": "847234", "outcome": "duplicate", "commitsInserted": 0, "commitsExcluded": 0, "issueRefsInserted": 0 }
 *
 * @example consent paused
 * { "rawEventId": "847235", "outcome": "dropped_consent", "commitsInserted": 0, "commitsExcluded": 0, "issueRefsInserted": 0 }
 */
export const NormalizationResultResponseSchema = z.object({
  rawEventId:           z.string().describe('BIGINT raw event ID as string'),
  outcome:              NormalizationOutcomeSchema,
  normalizedEventId:    z.string().uuid().optional().describe('Set when outcome = normalized'),
  authorMembershipId:   z.string().uuid().nullable().optional(),
  commitsInserted:      z.number().int().min(0),
  commitsExcluded:      z.number().int().min(0),
  issueRefsInserted:    z.number().int().min(0),
  errorMessage:         z.string().optional(),
});

export type NormalizationResultResponse = z.infer<typeof NormalizationResultResponseSchema>;

// ---------------------------------------------------------------------------
// Link unresolved author
// ---------------------------------------------------------------------------

/**
 * Request body for POST /workspaces/:wsId/unresolved-authors/:id/link
 *
 * @example
 * {
 *   "platform": "github",
 *   "raw_identifier": "alice@contractor.example.com",
 *   "target_membership_id": "3fa85f64-5717-4562-b3fc-2c963f66afa6"
 * }
 */
export const LinkUnresolvedAuthorBodySchema = z.object({
  /**
   * Platform the unresolved identifier came from.
   * Must match the platform stored in unresolved_authors.
   */
  platform: z.enum(['github', 'gitlab']),

  /**
   * The raw identifier string exactly as it appears in unresolved_authors.
   * Can be an email address or a platform username.
   */
  raw_identifier: z.string().min(1).max(320).trim(),

  /**
   * The workspace membership ID to link this identifier to.
   * The membership must exist and be active in this workspace.
   */
  target_membership_id: z.string().uuid(),
});

export type LinkUnresolvedAuthorBody = z.infer<typeof LinkUnresolvedAuthorBodySchema>;

export const LinkUnresolvedAuthorResponseSchema = z.object({
  linked:               z.literal(true),
  platform:             z.enum(['github', 'gitlab']),
  raw_identifier:       z.string(),
  target_membership_id: z.string().uuid(),
  message:              z.string(),
});

// ---------------------------------------------------------------------------
// Query params
// ---------------------------------------------------------------------------

export const NormalizedEventListQuerySchema = z.object({
  repository_id: z.string().uuid().optional(),
  event_type:    z.enum([
    'push', 'force_push',
    'pr_opened', 'pr_updated', 'pr_merged', 'pr_closed',
    'pr_review', 'pr_comment',
    'mr_opened', 'mr_updated', 'mr_merged', 'mr_closed',
    'mr_review', 'mr_comment',
    'branch_created', 'branch_deleted',
    'tag_created',
  ] as const).optional(),
  from:          z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD').optional(),
  to:            z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD').optional(),
  cursor:        z.string().uuid().optional(),
  page_size:     z.coerce.number().int().min(1).max(100).default(50),
});

export type NormalizedEventListQuery = z.infer<typeof NormalizedEventListQuerySchema>;

export const UnresolvedAuthorsQuerySchema = z.object({
  platform:  z.enum(['github', 'gitlab']).optional(),
  page_size: z.coerce.number().int().min(1).max(100).default(50),
});

export type UnresolvedAuthorsQuery = z.infer<typeof UnresolvedAuthorsQuerySchema>;

// ---------------------------------------------------------------------------
// Admin manual re-normalize (POST /workspaces/:wsId/normalization/trigger)
// ---------------------------------------------------------------------------

/**
 * @example
 * { "raw_event_id": "847234" }
 */
export const TriggerNormalizationBodySchema = z.object({
  raw_event_id: z.string().min(1).max(20)
    .refine(v => /^\d+$/.test(v), { message: 'Must be a numeric bigint string' })
    .describe('BIGINT raw_events.id as a string'),
});

export type TriggerNormalizationBody = z.infer<typeof TriggerNormalizationBodySchema>;
