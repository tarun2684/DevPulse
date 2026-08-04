/**
 * skill-profile.schemas.ts — Module 9.6 Skill and Focus Profile (PRD §9.6).
 *
 * The 5 focus dimensions were an open item in PRD Appendix A.  They are
 * resolved here as: Frontend, Backend, Testing, Refactoring, Documentation.
 * (Backend Plan §16.7 suggested defaults; confirmed by product.)
 *
 * Rules §8.1.5 — responses projected through these schemas before returning.
 * Rules §8.3.1 — all input validated at controller boundary.
 *
 * @example
 * // GET /api/v1/workspaces/:workspaceId/me/skill-profile
 * // → SkillProfileResponseSchema (developer-self: includes history)
 *
 * @example
 * // GET /api/v1/workspaces/:workspaceId/dashboard/individual/:membershipId/skill-profile
 * // → SkillProfileManagerViewSchema (manager: no history, only if shared)
 *
 * @example
 * // PATCH /api/v1/workspaces/:workspaceId/me/skill-profile/share
 * // { "sharedWithManager": true }
 * // → ShareUpdateResponseSchema
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** The 5 fixed skill dimensions (PRD open item resolved). */
export const SKILL_DIMENSIONS = [
  'Frontend',
  'Backend',
  'Testing',
  'Refactoring',
  'Documentation',
] as const;

export type SkillDimensionName = typeof SKILL_DIMENSIONS[number];

/** History cap: 26 weekly snapshots ≈ 6 months. */
export const SKILL_HISTORY_CAP = 26;

// ---------------------------------------------------------------------------
// Sub-schemas
// ---------------------------------------------------------------------------

/**
 * One radar axis: dimension name + score in [0, 100].
 *
 * @example
 * { "name": "Frontend", "score": 72 }
 */
export const SkillDimensionSchema = z.object({
  name:  z.enum(SKILL_DIMENSIONS),
  score: z.number().int().min(0).max(100),
});

export type SkillDimensionValue = z.infer<typeof SkillDimensionSchema>;

/**
 * One historical snapshot entry.
 *
 * @example
 * { "computedAt": "2026-06-27T06:00:00Z", "dimensions": [{ "name": "Frontend", "score": 68 }] }
 */
export const SkillHistoryEntrySchema = z.object({
  computedAt: z.string().datetime(),
  dimensions: z.array(SkillDimensionSchema),
});

export type SkillHistoryEntry = z.infer<typeof SkillHistoryEntrySchema>;

// ---------------------------------------------------------------------------
// Response schemas
// ---------------------------------------------------------------------------

/**
 * Developer-self response: full profile with history.
 *
 * @example
 * {
 *   "dimensions": [
 *     { "name": "Frontend", "score": 72 },
 *     { "name": "Backend", "score": 55 },
 *     { "name": "Testing", "score": 40 },
 *     { "name": "Refactoring", "score": 88 },
 *     { "name": "Documentation", "score": 30 }
 *   ],
 *   "history": [
 *     { "computedAt": "2026-06-27T06:00:00Z", "dimensions": [...] }
 *   ],
 *   "sharedWithManager": false,
 *   "computedAt": "2026-07-04T06:00:00Z"
 * }
 */
export const SkillProfileResponseSchema = z.object({
  /** Current radar data — always 5 entries for the 5 fixed dimensions. */
  dimensions:         z.array(SkillDimensionSchema).length(5),
  /** Up to 26 prior weekly snapshots, oldest first. */
  history:            z.array(SkillHistoryEntrySchema),
  /** Whether the developer has shared this profile with their manager. */
  sharedWithManager:  z.boolean(),
  /** When the current dimensions were last computed by the worker. */
  computedAt:         z.string().datetime(),
});

export type SkillProfileResponse = z.infer<typeof SkillProfileResponseSchema>;

/**
 * Manager/Admin view: current dimensions only, no history.
 * Only returned when shared_with_manager = true.
 *
 * @example
 * {
 *   "membershipId": "uuid",
 *   "dimensions": [ { "name": "Frontend", "score": 72 }, ... ],
 *   "computedAt": "2026-07-04T06:00:00Z"
 * }
 */
export const SkillProfileManagerViewSchema = z.object({
  membershipId: z.string().uuid(),
  dimensions:   z.array(SkillDimensionSchema).length(5),
  computedAt:   z.string().datetime(),
});

export type SkillProfileManagerView = z.infer<typeof SkillProfileManagerViewSchema>;

/**
 * Response for PATCH /me/skill-profile/share.
 *
 * @example
 * { "sharedWithManager": true }
 */
export const ShareUpdateResponseSchema = z.object({
  sharedWithManager: z.boolean(),
});

export type ShareUpdateResponse = z.infer<typeof ShareUpdateResponseSchema>;

// ---------------------------------------------------------------------------
// Request schemas
// ---------------------------------------------------------------------------

/**
 * Body for PATCH /me/skill-profile/share.
 *
 * @example
 * { "sharedWithManager": true }
 */
export const UpdateShareBodySchema = z.object({
  sharedWithManager: z.boolean({
    required_error: 'sharedWithManager is required',
    invalid_type_error: 'sharedWithManager must be a boolean',
  }),
});

export type UpdateShareBody = z.infer<typeof UpdateShareBodySchema>;

// ---------------------------------------------------------------------------
// Repository row types (internal — not Zod)
// ---------------------------------------------------------------------------

export interface SkillProfileRow {
  membership_id:       string;
  workspace_id:        string;
  /** JSONB stored as object: { Frontend: 72, Backend: 55, ... } */
  dimensions:          Record<string, number>;
  /** JSONB stored as array of { computed_at: string, dimensions: Record<string, number> } */
  history:             Array<{ computed_at: string; dimensions: Record<string, number> }>;
  shared_with_manager: boolean;
  computed_at:         Date;
  created_at:          Date;
  updated_at:          Date;
}

/** Minimal row returned by update_sharing.sql */
export interface ShareUpdateRow {
  membership_id:       string;
  shared_with_manager: boolean;
  updated_at:          Date;
}

/** Manager-view row (no history) */
export interface SkillProfileSharedRow {
  membership_id:       string;
  workspace_id:        string;
  dimensions:          Record<string, number>;
  shared_with_manager: boolean;
  computed_at:         Date;
}

/** Intent distribution row from select_intent_distribution.sql */
export interface IntentDistributionRow {
  intent_tag:  string;
  total_count: number;
}

/** PR review counts row */
export interface PrReviewCountsRow {
  prs_authored: number;
  prs_reviewed: number;
}
