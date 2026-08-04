/**
 * kudos.schemas.ts — Module 9.5 Kudos and Peer Recognition (PRD §9.5).
 *
 * Kudos are the ONE exception to the Module-9 private rule: they are
 * workspace-visible by design.  Available on all plans (Free/Starter/Growth).
 *
 * Rules §8.3.1 — Zod validation at every controller boundary.
 * Rules §8.1.5 — responses projected through Zod before returning.
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// Shared enums
// ---------------------------------------------------------------------------

export const KudosTargetKindSchema = z.enum(['pr', 'commit']);
export type KudosTargetKind = z.infer<typeof KudosTargetKindSchema>;

// ---------------------------------------------------------------------------
// POST /api/v1/kudos — request body
// ---------------------------------------------------------------------------

/**
 * @example
 * {
 *   "toMembershipId": "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
 *   "targetKind": "pr",
 *   "targetRef": "11111111-2222-3333-4444-555555555555",
 *   "message": "Great fix on the auth edge case!"
 * }
 */
export const SendKudosBodySchema = z
  .object({
    toMembershipId: z.string().uuid('toMembershipId must be a valid UUID'),
    targetKind:     KudosTargetKindSchema,
    /** UUID of the PR (pull_requests.id) or commit (commits.id) being recognised. */
    targetRef:      z.string().uuid('targetRef must be a valid UUID'),
    /** Optional message, max 280 characters.  Omit or null for one-click kudos. */
    message:        z.string().max(280, 'message must not exceed 280 characters').nullable().optional(),
  });

export type SendKudosBody = z.infer<typeof SendKudosBodySchema>;

// ---------------------------------------------------------------------------
// Response schemas
// ---------------------------------------------------------------------------

/** Single kudos row in received/given lists. */
export const KudosItemSchema = z.object({
  id:           z.string().uuid(),
  targetKind:   KudosTargetKindSchema,
  targetRef:    z.string().uuid(),
  message:      z.string().max(280).nullable(),
  createdAt:    z.string().datetime(),
  /** Present in received list: who sent it. */
  fromMembership: z
    .object({
      membershipId: z.string().uuid(),
      displayName:  z.string(),
      avatarUrl:    z.string().nullable(),
    })
    .optional(),
  /** Present in given list: who received it. */
  toMembership: z
    .object({
      membershipId: z.string().uuid(),
      displayName:  z.string(),
      avatarUrl:    z.string().nullable(),
    })
    .optional(),
});
export type KudosItem = z.infer<typeof KudosItemSchema>;

/**
 * Response for POST /api/v1/kudos.
 * Returns the inserted kudos id, or 'already_sent' when idempotent duplicate.
 */
export const SendKudosResponseSchema = z.object({
  kudosId:  z.string().uuid().nullable(),
  /** 'created' = new row inserted; 'already_sent' = idempotent duplicate (ON CONFLICT DO NOTHING). */
  outcome:  z.enum(['created', 'already_sent']),
});
export type SendKudosResponse = z.infer<typeof SendKudosResponseSchema>;

/**
 * Response for GET /api/v1/me/kudos.
 *
 * @example
 * {
 *   "received": [ { "id": "...", "fromMembership": {...}, "targetKind": "pr", ... } ],
 *   "given":    [ { "id": "...", "toMembership": {...},   "targetKind": "commit", ... } ]
 * }
 */
export const MyKudosResponseSchema = z.object({
  received: z.array(KudosItemSchema),
  given:    z.array(KudosItemSchema),
});
export type MyKudosResponse = z.infer<typeof MyKudosResponseSchema>;

/** One row in the top_givers / top_receivers arrays. */
export const KudosLeaderEntrySchema = z.object({
  membershipId:   z.string().uuid(),
  displayName:    z.string(),
  avatarUrl:      z.string().nullable(),
  kudosGiven:     z.number().int().nonnegative().optional(),
  kudosReceived:  z.number().int().nonnegative().optional(),
});
export type KudosLeaderEntry = z.infer<typeof KudosLeaderEntrySchema>;

/**
 * Response for GET /api/v1/team/kudos.
 *
 * @example
 * {
 *   "topGivers":     [ { "membershipId": "...", "displayName": "Alice", "kudosGiven": 12 } ],
 *   "topReceivers":  [ { "membershipId": "...", "displayName": "Bob",  "kudosReceived": 17 } ],
 *   "totalThisWeek": 23,
 *   "totalAllTime":  412
 * }
 */
export const TeamKudosSummarySchema = z.object({
  topGivers:      z.array(KudosLeaderEntrySchema),
  topReceivers:   z.array(KudosLeaderEntrySchema),
  totalThisWeek:  z.number().int().nonnegative(),
  totalAllTime:   z.number().int().nonnegative(),
});
export type TeamKudosSummary = z.infer<typeof TeamKudosSummarySchema>;

// ---------------------------------------------------------------------------
// Query params
// ---------------------------------------------------------------------------

/** Pagination query for GET /me/kudos. */
export const MyKudosQuerySchema = z.object({
  limit:  z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
export type MyKudosQuery = z.infer<typeof MyKudosQuerySchema>;
