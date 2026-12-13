/**
 * collab-graph.service.ts — Module 15.2 Collaboration Graph.
 *
 * Two public methods:
 *
 *   getGraph(viewer, workspaceId, from, to)
 *     Controller path.  Reads pre-computed edges, applies consent projection,
 *     builds the opaque-node-id response, detects silos and bottlenecks.
 *     Returns CollabGraphResponse (Starter/Growth) or
 *     CollabGraphDensityResponse (Free plan).
 *
 *   computeAndStoreEdges(workspaceId, periodStart)
 *     Worker path.  Runs the raw detection query and upserts results.
 *
 * ── Pseudonymisation precedence (PRD §15.2 + Appendix A open item) ─────────
 *
 *   workspace_flags.pseudonymise_names = true:
 *     ALL nodes are pseudonyms, even individually-consented developers.
 *     The workspace flag is the outer envelope (Rules §4.10.3).
 *
 *   workspace_flags.pseudonymise_names = false:
 *     ConsentGuard.buildDecisionMap() determines per developer:
 *       'full'           → real name shown, isConsented=true
 *       'aggregate_only' → stable pseudonym, isConsented=false
 *       'blocked'        → node excluded (not_invited or paused state)
 *
 * ── Node ID opacity (PRD §15.2) ─────────────────────────────────────────────
 *
 *   Each call to getGraph() generates fresh UUIDs for node IDs via
 *   crypto.randomUUID().  The map membershipId → nodeId is ephemeral and
 *   never persisted.  Edges carry only nodeIds; the raw membership_id is
 *   never in the response body.
 *
 * ── Pseudonym generation ─────────────────────────────────────────────────────
 *
 *   Within a response, non-consented nodes get a deterministic label:
 *     base  = fnv1a32(workspaceId + from + membershipId) % 26 → 'A'…'Z'
 *     label = 'Developer <base>' with numeric suffix if there's a collision:
 *             'Developer A', 'Developer A2', 'Developer A3', …
 *   The label is stable within ONE response but intentionally changes across
 *   responses (different from/to) so repeated queries cannot correlate
 *   non-consented identities across date ranges.
 *
 * ── Silo detection ───────────────────────────────────────────────────────────
 *
 *   A "review silo" is a set of 2+ nodes that ONLY review within the set
 *   and have no outbound edges to nodes outside the set.  Detected by
 *   building an adjacency map and finding strongly-connected components with
 *   no external outbound edges.  Capped at the top 3 silos by size.
 *
 * ── Bottleneck detection (graph-level, NOT the Module 15.3 anomaly) ─────────
 *
 *   A "bottleneck reviewer" is a node whose outbound edge weight accounts for
 *   >= BOTTLENECK_REVIEW_SHARE_THRESHOLD of all reviews in the graph AND who
 *   is the SOLE reviewer for >= BOTTLENECK_EXCLUSIVE_AUTHORS nodes.
 *   This is a graph-level observation surfaced in the endpoint response, not
 *   an anomaly row (the Module 15.3 anomaly worker is the persistent record).
 *
 * Rules §4.10.1 — detect over raw data; project at read time (this service).
 * Rules §7.7   — services orchestrate repositories; no SQL here.
 */

import { randomUUID }      from 'node:crypto';
import type { CollabGraphRepository, EdgeWithNamesRow } from './collab-graph.repository.js';
import type { ConsentGuard, ViewerContext }              from '../consent/consent.guard.js';
import type {
  CollabGraphResponse,
  CollabGraphDensityResponse,
  CollabGraphAnyResponse,
  CollabNode,
  CollabEdge,
  ReviewSilo,
  ReviewBottleneck,
} from './collab-graph.schemas.js';
import type { PlanResolver }              from '../../shared/billing/plan-limits.js';
import type { WorkspaceId, MembershipId } from '../../shared/types/branded.js';
import { toMembershipId }                 from '../../shared/types/branded.js';
import { hasCapability }                  from '../billing/plans.js';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Reviewer's share of total reviews above which they're flagged as a bottleneck. */
const BOTTLENECK_REVIEW_SHARE_THRESHOLD = 0.60;
/** Min number of authors for whom this reviewer is the SOLE reviewer. */
const BOTTLENECK_EXCLUSIVE_AUTHORS_MIN = 2;
/** Max silos to return in metadata (largest first). */
const MAX_SILOS_RETURNED = 3;

// ---------------------------------------------------------------------------
// Deps
// ---------------------------------------------------------------------------

export interface CollabGraphServiceDeps {
  collabRepo:   CollabGraphRepository;
  consentGuard: ConsentGuard;
  planResolver: PlanResolver;
  logger: {
    info:  (m: string, ctx?: object) => void;
    warn:  (m: string, ctx?: object) => void;
    error: (m: string, ctx?: object) => void;
  };
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export class CollabGraphService {
  constructor(private readonly deps: CollabGraphServiceDeps) {}

  // ── Controller path ───────────────────────────────────────────────────────

  /**
   * Returns the collaboration graph for the given workspace and date range.
   * Plan-gated: Free plan returns density scalar; Starter/Growth returns graph.
   *
   * @example
   * const graph = await service.getGraph(viewer, wsId, '2026-06-23', '2026-07-07');
   */
  async getGraph(
    viewer:      ViewerContext,
    workspaceId: WorkspaceId,
    from:        string,
    to:          string,
  ): Promise<CollabGraphAnyResponse> {
    const plan = await this.deps.planResolver.resolvePlan(workspaceId);
    const collaborationGraph = hasCapability(plan, 'collaborationGraph');

    if (!collaborationGraph) {
      return this.#buildDensityResponse(workspaceId, from, to);
    }

    return this.#buildFullGraph(viewer, workspaceId, from, to);
  }

  // ── Worker path ───────────────────────────────────────────────────────────

  /**
   * Computes raw edges from pr_reviews for one week and upserts them.
   * Idempotent — safe to replay (Rules §12.3).
   *
   * @example
   * await service.computeAndStoreEdges(wsId, '2026-07-07');
   */
  async computeAndStoreEdges(
    workspaceId: WorkspaceId,
    periodStart: string,
  ): Promise<number> {
    const edges = await this.deps.collabRepo.computeRawEdgesForWeek(workspaceId, periodStart);

    for (const edge of edges) {
      await this.deps.collabRepo.upsertEdge(
        workspaceId,
        periodStart,
        edge.reviewer_membership_id,
        edge.author_membership_id,
        edge.review_count,
        edge.avg_review_response_seconds,
      );
    }

    this.deps.logger.info('collab-graph: edges computed and stored', {
      workspaceId,
      periodStart,
      edgeCount: edges.length,
    });

    return edges.length;
  }

  // ── Free-plan density path ────────────────────────────────────────────────

  async #buildDensityResponse(
    workspaceId: WorkspaceId,
    from:        string,
    to:          string,
  ): Promise<CollabGraphDensityResponse> {
    const row = await this.deps.collabRepo.findDensityForPeriod(workspaceId, from, to);
    return {
      plan_limited:              true,
      avg_collaboration_density: row.avg_collaboration_density,
      weeks_in_range:            row.weeks_in_range,
    };
  }

  // ── Full graph path ───────────────────────────────────────────────────────

  async #buildFullGraph(
    viewer:      ViewerContext,
    workspaceId: WorkspaceId,
    from:        string,
    to:          string,
  ): Promise<CollabGraphResponse> {
    const [rawEdges, pseudonymise] = await Promise.all([
      this.deps.collabRepo.findEdgesForPeriod(workspaceId, from, to),
      this.deps.collabRepo.findWorkspacePseudonymise(workspaceId),
    ]);

    if (rawEdges.length === 0) {
      return {
        plan_limited: false,
        nodes: [],
        edges: [],
        metadata: {
          totalReviews:    0,
          uniqueReviewers: 0,
          uniqueAuthors:   0,
          consentCoverage: 0,
          silos:           [],
          bottlenecks:     [],
        },
      };
    }

    // Collect all unique membership IDs (both roles)
    const allMembershipIds = new Set<string>();
    for (const e of rawEdges) {
      allMembershipIds.add(e.reviewer_membership_id);
      allMembershipIds.add(e.author_membership_id);
    }

    // Build consent decision map (skips blocked — not_invited / paused)
    const decisionMap = await this.deps.consentGuard.buildDecisionMap(
      viewer,
      [...allMembershipIds].map(toMembershipId),
      'metrics',
    );

    // Build pseudonym engine for this response
    const pseudonymEngine = buildPseudonymEngine(workspaceId, from);

    // Build node map: membershipId → CollabNode
    // Compute per-node reviewCount and reviewedCount from edges first
    const reviewCounts   = new Map<string, number>();
    const reviewedCounts = new Map<string, number>();
    for (const e of rawEdges) {
      reviewCounts.set(e.reviewer_membership_id,
        (reviewCounts.get(e.reviewer_membership_id) ?? 0) + e.review_count);
      reviewedCounts.set(e.author_membership_id,
        (reviewedCounts.get(e.author_membership_id) ?? 0) + e.review_count);
    }

    // membershipId → nodeId (opaque per-response UUID)
    const nodeIdMap = new Map<string, string>();
    const nodes: CollabNode[] = [];

    // membershipId → full_name (from first edge row that mentions them)
    const nameMap = new Map<string, string>();
    for (const e of rawEdges) {
      nameMap.set(e.reviewer_membership_id, e.reviewer_full_name);
      nameMap.set(e.author_membership_id, e.author_full_name);
    }

    for (const mid of allMembershipIds) {
      const decision = decisionMap.get(toMembershipId(mid));
      if (decision === 'blocked') {
        // not_invited / paused — node excluded from graph entirely
        continue;
      }

      const nodeId = randomUUID();
      nodeIdMap.set(mid, nodeId);

      // Workspace pseudonymise_names flag overrides individual consent (Rules §4.10.3)
      const showRealName = !pseudonymise && decision === 'full';
      const label        = showRealName
        ? (nameMap.get(mid) ?? 'Unknown')
        : pseudonymEngine.labelFor(mid);

      nodes.push({
        id:            nodeId,
        label,
        reviewCount:   reviewCounts.get(mid) ?? 0,
        reviewedCount: reviewedCounts.get(mid) ?? 0,
        isConsented:   showRealName,
      });
    }

    // Build edges (skip edges where either endpoint was blocked/excluded)
    const edges: CollabEdge[] = [];
    let totalReviews = 0;

    for (const e of rawEdges) {
      const fromNodeId = nodeIdMap.get(e.reviewer_membership_id);
      const toNodeId   = nodeIdMap.get(e.author_membership_id);
      if (!fromNodeId || !toNodeId) continue; // one endpoint was blocked

      const avgHours = e.avg_review_response_seconds !== null
        ? Math.round((e.avg_review_response_seconds / 3600) * 100) / 100
        : null;

      edges.push({
        fromNodeId,
        toNodeId,
        weight:           e.review_count,
        avgResponseHours: avgHours,
      });
      totalReviews += e.review_count;
    }

    // Silo + bottleneck analysis (operates on nodeIds — no membership_ids)
    const silos       = detectSilos(nodes, edges);
    const bottlenecks = detectBottlenecks(nodes, edges, totalReviews);

    const consentedCount = nodes.filter((n) => n.isConsented).length;
    const consentCoverage = nodes.length > 0 ? consentedCount / nodes.length : 0;

    const reviewerNodeIds = new Set(edges.map((e) => e.fromNodeId));
    const authorNodeIds   = new Set(edges.map((e) => e.toNodeId));

    return {
      plan_limited: false,
      nodes,
      edges,
      metadata: {
        totalReviews,
        uniqueReviewers: reviewerNodeIds.size,
        uniqueAuthors:   authorNodeIds.size,
        consentCoverage: Math.round(consentCoverage * 100) / 100,
        silos,
        bottlenecks,
      },
    };
  }
}

// ---------------------------------------------------------------------------
// Pseudonym engine
// ---------------------------------------------------------------------------

/**
 * Builds a per-response pseudonym engine.
 * Labels are stable within one response (same workspaceId+from+membershipId
 * always yields the same letter) but differ across responses with different
 * from values (deliberate — cannot correlate across queries).
 */
function buildPseudonymEngine(workspaceId: string, from: string) {
  const usedLabels = new Map<string, string>(); // membershipId → label
  const letterCounts = new Map<string, number>(); // base letter → usage count

  return {
    labelFor(membershipId: string): string {
      const existing = usedLabels.get(membershipId);
      if (existing) return existing;

      const hash  = fnv1a32(workspaceId + from + membershipId);
      const base  = String.fromCharCode(65 + (hash % 26)); // 'A'–'Z'
      const count = (letterCounts.get(base) ?? 0) + 1;
      letterCounts.set(base, count);

      const label = count === 1 ? `Developer ${base}` : `Developer ${base}${count}`;
      usedLabels.set(membershipId, label);
      return label;
    },
  };
}

/**
 * FNV-1a 32-bit hash — fast, deterministic, no external dep.
 * Returns a non-negative integer.
 */
function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    // Multiply by FNV prime 0x01000193, keeping to 32 bits
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0; // unsigned 32-bit
}

// ---------------------------------------------------------------------------
// Silo detection
// ---------------------------------------------------------------------------

/**
 * Detects review silos: groups of nodes that ONLY review within the group.
 *
 * Algorithm:
 *   1. Build adjacency: nodeId → Set<nodeId> of nodes it reviews.
 *   2. For each node, check if ALL outbound edges stay within a candidate set.
 *   3. Return groups of 2+ nodes with zero outbound edges to non-members.
 *
 * Complexity is acceptable for team sizes < 50; the PRD targets teams of
 * 3–20 developers.
 */
function detectSilos(nodes: CollabNode[], edges: CollabEdge[]): ReviewSilo[] {
  if (nodes.length < 2) return [];

  const outbound = new Map<string, Set<string>>();
  for (const n of nodes) outbound.set(n.id, new Set());
  for (const e of edges)  outbound.get(e.fromNodeId)?.add(e.toNodeId);

  const allNodeIds = new Set(nodes.map((n) => n.id));
  const silos: ReviewSilo[] = [];
  const assignedToSilo = new Set<string>();

  // For each pair or larger group, check if all outbound edges stay within.
  // Simplified: check fully-connected sub-groups by trying each node as a
  // seed and expanding to all mutual reviewers.
  for (const seed of allNodeIds) {
    if (assignedToSilo.has(seed)) continue;

    // Candidate silo: seed + nodes that seed reviews AND review seed back
    const seedOut = outbound.get(seed) ?? new Set<string>();
    if (seedOut.size === 0) continue;

    // Find nodes that the seed reviews and that have NO outbound to outside
    let candidate = new Set<string>([seed, ...seedOut]);

    // Verify: every node in candidate has ALL outbound edges within candidate
    let isSilo = true;
    for (const nid of candidate) {
      if (nid === seed) continue;
      const nOut = outbound.get(nid) ?? new Set<string>();
      for (const target of nOut) {
        if (!candidate.has(target)) {
          isSilo = false;
          break;
        }
      }
      if (!isSilo) break;
    }

    // Also check seed's outbound stays inside
    for (const target of seedOut) {
      if (!candidate.has(target)) { isSilo = false; break; }
    }

    if (isSilo && candidate.size >= 2) {
      silos.push({
        nodeIds:     [...candidate],
        description: `Mutual-review sub-team (${candidate.size} members)`,
      });
      for (const nid of candidate) assignedToSilo.add(nid);
    }
  }

  // Return largest silos first, capped at MAX_SILOS_RETURNED
  return silos
    .sort((a, b) => b.nodeIds.length - a.nodeIds.length)
    .slice(0, MAX_SILOS_RETURNED);
}

// ---------------------------------------------------------------------------
// Bottleneck detection (graph-level, not the Module 15.3 anomaly worker)
// ---------------------------------------------------------------------------

function detectBottlenecks(
  nodes:        CollabNode[],
  edges:        CollabEdge[],
  totalReviews: number,
): ReviewBottleneck[] {
  if (totalReviews === 0) return [];

  // Per reviewer: total weight + set of authors they're the SOLE reviewer for
  const reviewerWeight = new Map<string, number>();
  const authorReviewers = new Map<string, Set<string>>();

  for (const e of edges) {
    reviewerWeight.set(e.fromNodeId,
      (reviewerWeight.get(e.fromNodeId) ?? 0) + e.weight);
    if (!authorReviewers.has(e.toNodeId)) authorReviewers.set(e.toNodeId, new Set());
    authorReviewers.get(e.toNodeId)!.add(e.fromNodeId);
  }

  const bottlenecks: ReviewBottleneck[] = [];
  const nodeById = new Map(nodes.map((n) => [n.id, n]));

  for (const [reviewerId, weight] of reviewerWeight) {
    const share = weight / totalReviews;
    if (share < BOTTLENECK_REVIEW_SHARE_THRESHOLD) continue;

    // Count authors for whom this reviewer is the SOLE reviewer
    let exclusiveCount = 0;
    for (const [, reviewers] of authorReviewers) {
      if (reviewers.size === 1 && reviewers.has(reviewerId)) exclusiveCount++;
    }
    if (exclusiveCount < BOTTLENECK_EXCLUSIVE_AUTHORS_MIN) continue;

    const node = nodeById.get(reviewerId);
    if (!node) continue;

    bottlenecks.push({
      reviewerNodeId:       reviewerId,
      reviewerLabel:        node.label,
      exclusiveAuthorCount: exclusiveCount,
      shareOfAllReviews:    Math.round(share * 1000) / 1000,
    });
  }

  return bottlenecks.sort((a, b) => b.shareOfAllReviews - a.shareOfAllReviews);
}
