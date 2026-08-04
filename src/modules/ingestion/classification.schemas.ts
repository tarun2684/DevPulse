/**
 * classification.schemas.ts — Zod schemas for Module 2.6 Classification API.
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// Request schemas
// ---------------------------------------------------------------------------

/**
 * Body for POST /workspaces/:id/commits/:commitId/classification/override
 *
 * @example
 * { "tag": "bugfix" }
 */
export const OverrideClassificationBodySchema = z.object({
  /** @example "bugfix" */
  tag: z.enum(['feature', 'bugfix', 'refactor', 'test', 'docs', 'chore']),
});
export type OverrideClassificationBody = z.infer<typeof OverrideClassificationBodySchema>;

// ---------------------------------------------------------------------------
// Response schemas
// ---------------------------------------------------------------------------

/**
 * Commit classification response — includes a qualifier flag for low-confidence results.
 *
 * @example
 * {
 *   "commitId": "f47ac10b-...",
 *   "sha": "a1b2c3d4",
 *   "intentTag": "bugfix",
 *   "intentConfidence": 0.82,
 *   "lowConfidence": false,
 *   "overriddenBy": null,
 *   "overrideAt": null
 * }
 */
export const CommitClassificationResponseSchema = z.object({
  commitId:          z.string().uuid(),
  sha:               z.string(),
  intentTag:         z.enum(['feature', 'bugfix', 'refactor', 'test', 'docs', 'chore', 'unclassified']).nullable(),
  intentConfidence:  z.number().nullable(),
  /**
   * True when confidence < 0.6 — results MUST be displayed with a qualifier
   * (e.g. "~bugfix") in reports and dashboards per PRD §2.6.
   */
  lowConfidence:     z.boolean(),
  overriddenBy:      z.string().uuid().nullable(),
  overrideAt:        z.string().datetime().nullable(),
});
export type CommitClassificationResponse = z.infer<typeof CommitClassificationResponseSchema>;

export const OverrideClassificationResponseSchema = z.object({
  commitId:  z.string().uuid(),
  tag:       z.enum(['feature', 'bugfix', 'refactor', 'test', 'docs', 'chore']),
  overriddenBy: z.string().uuid(),
  overrideAt:   z.string().datetime(),
});
export type OverrideClassificationResponse = z.infer<typeof OverrideClassificationResponseSchema>;
