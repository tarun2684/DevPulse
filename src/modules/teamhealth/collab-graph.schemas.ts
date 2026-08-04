/**
 * collab-graph.schemas.ts — Zod schemas for Module 15.2 Collaboration Graph.
 *
 * Consent projection contract (PRD §15.2, Rules §4.10.1, §4.10.3):
 *   - workspace_flags.pseudonymise_names = true → ALL nodes are pseudonyms,
 *     even if the developer has individual_consent. The workspace flag is the
 *     outer envelope (Rules §4.10.3 — honoured by every output surface).
 *   - When pseudonymise_names = false, consentGuard.buildDecisionMap()
 *     determines per-developer: 'full' → real name, 'aggregate_only' →
 *     stable pseudonym for this response.
 *
 * Node ID opacity (PRD §15.2):
 *   node.id is a fresh UUID generated per-response. It is never a
 *   membership_id.  Edges reference nodeIds; the frontend cannot resolve
 *   a nodeId to a developer identity.
 *
 * Plan gating (PRD §15.2):
 *   Free plan: response shape is CollabGraphDensityResponse (density scalar).
 *   Starter + Growth: response shape is CollabGraphResponse (full graph).
 *
 * Rules §8.3.1 — every request validated at controller boundary with Zod.
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// Query schema
// ---------------------------------------------------------------------------

/**
 * Validated query parameters for GET /api/v1/teamhealth/collaboration-graph.
 *
 * @example basic — 4 weeks ending last Monday
 * ?workspaceId=ws-uuid&from=2026-06-22&to=2026-07-13
 *
 * @example single week
 * ?workspaceId=ws-uuid&from=2026-07-07&to=2026-07-07
 */
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const CollabGraphQuerySchema = z.object({
  workspaceId: z.string().uuid({ message: 'workspaceId must be a valid UUID.' }),
  from: z.string().regex(ISO_DATE_RE, { message: 'from must be YYYY-MM-DD.' }),
  to:   z.string().regex(ISO_DATE_RE, { message: 'to must be YYYY-MM-DD.' }),
}).refine(
  (q) => q.from <= q.to,
  { message: 'from must be on or before to.', path: ['from'] },
).refine(
  (q) => {
    const fromMs = new Date(q.from).getTime();
    const toMs   = new Date(q.to).getTime();
    const days   = (toMs - fromMs) / 86_400_000;
    return days <= 84; // 12 weeks
  },
  { message: 'Date range cannot exceed 12 weeks (84 days).', path: ['to'] },
);

export type CollabGraphQuery = z.infer<typeof CollabGraphQuerySchema>;

// ---------------------------------------------------------------------------
// Response schemas — full graph (Starter + Growth)
// ---------------------------------------------------------------------------

/**
 * One node in the directed graph.
 *
 * @example consented developer
 * { "id": "c7f1a2b3-...", "label": "Priya Shah", "reviewCount": 12,
 *   "reviewedCount": 4, "isConsented": true }
 *
 * @example non-consented developer (or workspace pseudonymise_names=true)
 * { "id": "d8e4f5c6-...", "label": "Developer B", "reviewCount": 6,
 *   "reviewedCount": 9, "isConsented": false }
 */
export const CollabNodeSchema = z.object({
  /**
   * Opaque per-response UUID.  NEVER a membership_id.
   * Frontend uses this only to link edges — cannot resolve to an identity.
   */
  id:            z.string().uuid(),
  /** Real full_name (consented + workspace not pseudonymised) OR stable pseudonym. */
  label:         z.string(),
  /** Total reviews this node gave as reviewer across all edges in the period. */
  reviewCount:   z.number().int().min(0),
  /** Total reviews this node received as author across all edges in the period. */
  reviewedCount: z.number().int().min(0),
  /** True when real name is shown; false when pseudonym (non-consented or workspace pseudonymise). */
  isConsented:   z.boolean(),
});

export type CollabNode = z.infer<typeof CollabNodeSchema>;

/**
 * One directed edge: reviewer → author.
 *
 * @example
 * { "fromNodeId": "c7f1a2b3-...", "toNodeId": "d8e4f5c6-...",
 *   "weight": 8, "avgResponseHours": 4.5 }
 */
export const CollabEdgeSchema = z.object({
  /** nodeId of the reviewer (source of the directed edge). */
  fromNodeId:       z.string().uuid(),
  /** nodeId of the PR author (target of the directed edge). */
  toNodeId:         z.string().uuid(),
  /** Total review events in the period for this reviewer→author pair. */
  weight:           z.number().int().min(1),
  /** Mean hours from PR opened_at to review submitted_at. Null when unavailable. */
  avgResponseHours: z.number().nullable(),
});

export type CollabEdge = z.infer<typeof CollabEdgeSchema>;

/**
 * Detected review silos: pairs of (nodeId, nodeId) that ONLY review each
 * other's code with no outbound edges to the rest of the team.
 *
 * @example
 * { "nodeIds": ["c7f1a2b3-...", "d8e4f5c6-..."], "description": "Mutual-review sub-team" }
 */
export const ReviewSiloSchema = z.object({
  nodeIds:     z.array(z.string().uuid()).min(2),
  description: z.string(),
});

export type ReviewSilo = z.infer<typeof ReviewSiloSchema>;

/**
 * Detected review bottleneck: one reviewer is the sole reviewer for many
 * authors, creating a single point of failure.
 *
 * @example
 * { "reviewerNodeId": "c7f1a2b3-...", "reviewerLabel": "Priya Shah",
 *   "exclusiveAuthorCount": 3, "shareOfAllReviews": 0.73 }
 */
export const ReviewBottleneckSchema = z.object({
  reviewerNodeId:       z.string().uuid(),
  reviewerLabel:        z.string(),
  exclusiveAuthorCount: z.number().int().min(1),
  shareOfAllReviews:    z.number().min(0).max(1),
});

export type ReviewBottleneck = z.infer<typeof ReviewBottleneckSchema>;

/**
 * Graph metadata.
 *
 * @example
 * { "totalReviews": 47, "uniqueReviewers": 4, "uniqueAuthors": 5,
 *   "consentCoverage": 0.75, "silos": [], "bottlenecks": [] }
 */
export const CollabGraphMetadataSchema = z.object({
  totalReviews:     z.number().int().min(0),
  uniqueReviewers:  z.number().int().min(0),
  uniqueAuthors:    z.number().int().min(0),
  /** Fraction of nodes that are showing real names (isConsented=true). */
  consentCoverage:  z.number().min(0).max(1),
  silos:            z.array(ReviewSiloSchema),
  bottlenecks:      z.array(ReviewBottleneckSchema),
});

export type CollabGraphMetadata = z.infer<typeof CollabGraphMetadataSchema>;

/**
 * Full collaboration graph response (Starter + Growth plans).
 *
 * @example
 * {
 *   "plan_limited": false,
 *   "nodes": [
 *     { "id": "c7f1a2b3-...", "label": "Priya Shah", "reviewCount": 12,
 *       "reviewedCount": 4, "isConsented": true },
 *     { "id": "d8e4f5c6-...", "label": "Developer B", "reviewCount": 6,
 *       "reviewedCount": 9, "isConsented": false }
 *   ],
 *   "edges": [
 *     { "fromNodeId": "c7f1a2b3-...", "toNodeId": "d8e4f5c6-...",
 *       "weight": 6, "avgResponseHours": 4.5 }
 *   ],
 *   "metadata": {
 *     "totalReviews": 18, "uniqueReviewers": 2, "uniqueAuthors": 2,
 *     "consentCoverage": 0.5, "silos": [], "bottlenecks": []
 *   }
 * }
 */
export const CollabGraphResponseSchema = z.object({
  plan_limited: z.literal(false),
  nodes:        z.array(CollabNodeSchema),
  edges:        z.array(CollabEdgeSchema),
  metadata:     CollabGraphMetadataSchema,
});

export type CollabGraphResponse = z.infer<typeof CollabGraphResponseSchema>;

// ---------------------------------------------------------------------------
// Response schema — density fallback (Free plan)
// ---------------------------------------------------------------------------

/**
 * Reduced response for Free-plan workspaces.
 *
 * @example
 * { "plan_limited": true, "avg_collaboration_density": 3.2,
 *   "weeks_in_range": 4 }
 */
export const CollabGraphDensityResponseSchema = z.object({
  plan_limited:              z.literal(true),
  avg_collaboration_density: z.number().nullable(),
  weeks_in_range:            z.number().int().min(0),
});

export type CollabGraphDensityResponse = z.infer<typeof CollabGraphDensityResponseSchema>;

/** Union of both response shapes for controller return type. */
export const CollabGraphAnyResponseSchema = z.discriminatedUnion('plan_limited', [
  CollabGraphResponseSchema,
  CollabGraphDensityResponseSchema,
]);

export type CollabGraphAnyResponse = z.infer<typeof CollabGraphAnyResponseSchema>;
