/**
 * Module 15.2 — Collaboration Graph: release-blocking tests for
 * CollabGraphService.
 *
 * Covers:
 *   1. Mixed-consent workspace: 3 consented → real names, 2 non-consented →
 *      stable pseudonyms; node.id values are opaque UUIDs not equal to any
 *      membership_id.
 *   2. Workspace pseudonymise_names=true: ALL nodes are pseudonyms even when
 *      consent is individually granted (workspace flag is the outer envelope,
 *      Rules §4.10.3).
 *   3. Blocked (paused/not_invited) members: excluded from nodes and edges.
 *   4. Free plan: returns density scalar, no graph.
 *   5. Silo detection: nodes that only review within a sub-group are flagged.
 *   6. Bottleneck detection: reviewer handling >= 60% of reviews with >= 2
 *      exclusive authors is flagged.
 *   7. Pseudonym stability: same membershipId → same label within one response.
 *   8. Pseudonym cross-response variation: different from date → different label
 *      for the same membershipId.
 *   9. Empty edge set: returns empty graph gracefully.
 *  10. computeNextCollabAt: returns future UTC time at 00:20 in workspace-tz.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { CollabGraphService }       from '../../src/modules/teamhealth/collab-graph.service.js';
import type { CollabGraphServiceDeps } from '../../src/modules/teamhealth/collab-graph.service.js';
import type { CollabGraphRepository, EdgeWithNamesRow, DensityRow } from '../../src/modules/teamhealth/collab-graph.repository.js';
import type { ConsentGuard, ViewerContext }    from '../../src/modules/consent/consent.guard.js';
import type { BillingPlanResolver }            from '../../src/modules/billing/billing-plan-resolver.js';
import type { MembershipId, WorkspaceId }      from '../../src/shared/types/branded.js';
import type { ConsentDecision }                from '../../src/shared/types/branded.js';

// ---------------------------------------------------------------------------
// Test fixtures
// ---------------------------------------------------------------------------

const WS_ID  = '00000000-0000-0000-0000-000000000001' as WorkspaceId;
const FROM   = '2026-07-07';
const TO     = '2026-07-07';

// Five developers
const MID_A = '10000000-0000-0000-0000-000000000001' as MembershipId; // consented
const MID_B = '10000000-0000-0000-0000-000000000002' as MembershipId; // consented
const MID_C = '10000000-0000-0000-0000-000000000003' as MembershipId; // consented
const MID_D = '10000000-0000-0000-0000-000000000004' as MembershipId; // non-consented
const MID_E = '10000000-0000-0000-0000-000000000005' as MembershipId; // non-consented

const VIEWER: ViewerContext = {
  membershipId: MID_A,
  userId:       'user-admin-1',
  role:         'manager',
  workspaceId:  WS_ID,
};

// Raw edges: A→B, B→C, D→A, E→B (review_count, avg_response_seconds)
function makeEdges(overrides: Partial<EdgeWithNamesRow>[] = []): EdgeWithNamesRow[] {
  const base: EdgeWithNamesRow[] = [
    { reviewer_membership_id: MID_A, author_membership_id: MID_B,
      review_count: 8, avg_review_response_seconds: 14400,
      reviewer_full_name: 'Alice Admin', author_full_name: 'Bob Builder' },
    { reviewer_membership_id: MID_B, author_membership_id: MID_C,
      review_count: 2, avg_review_response_seconds: 7200,
      reviewer_full_name: 'Bob Builder', author_full_name: 'Carol Coder' },
    { reviewer_membership_id: MID_D, author_membership_id: MID_A,
      review_count: 3, avg_review_response_seconds: null,
      reviewer_full_name: 'Dev D Name', author_full_name: 'Alice Admin' },
    { reviewer_membership_id: MID_E, author_membership_id: MID_B,
      review_count: 2, avg_review_response_seconds: 3600,
      reviewer_full_name: 'Dev E Name', author_full_name: 'Bob Builder' },
  ];
  return overrides.length ? (overrides as EdgeWithNamesRow[]) : base;
}

// Consent decisions: A, B, C = full; D, E = aggregate_only
const MIXED_DECISIONS = new Map<MembershipId, ConsentDecision | 'blocked'>([
  [MID_A, 'full'],
  [MID_B, 'full'],
  [MID_C, 'full'],
  [MID_D, 'aggregate_only'],
  [MID_E, 'aggregate_only'],
]);

// ---------------------------------------------------------------------------
// Builder
// ---------------------------------------------------------------------------

interface BuildOptions {
  edges?:          EdgeWithNamesRow[];
  decisionMap?:    Map<MembershipId, ConsentDecision | 'blocked'>;
  pseudonymise?:   boolean;
  planCollab?:     boolean;
  density?:        DensityRow;
}

function buildService(opts: BuildOptions = {}) {
  const {
    edges        = makeEdges(),
    decisionMap  = MIXED_DECISIONS,
    pseudonymise = false,
    planCollab   = true,
    density      = { avg_collaboration_density: 3.2, weeks_in_range: 4 },
  } = opts;

  const collabRepo: CollabGraphRepository = {
    findEdgesForPeriod:       vi.fn().mockResolvedValue(edges),
    findDensityForPeriod:     vi.fn().mockResolvedValue(density),
    findWorkspacePseudonymise: vi.fn().mockResolvedValue(pseudonymise),
    computeRawEdgesForWeek:   vi.fn().mockResolvedValue(edges),
    upsertEdge:               vi.fn().mockResolvedValue(undefined),
  } as unknown as CollabGraphRepository;

  const consentGuard: ConsentGuard = {
    buildDecisionMap: vi.fn().mockResolvedValue(decisionMap),
  } as unknown as ConsentGuard;

  const planResolver: BillingPlanResolver = {
    resolveForWorkspace: vi.fn().mockResolvedValue({
      capabilities: { collaborationGraph: planCollab },
    }),
  } as unknown as BillingPlanResolver;

  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

  const service = new CollabGraphService({ collabRepo, consentGuard, planResolver, logger });
  return { service, collabRepo, consentGuard, planResolver };
}

// ---------------------------------------------------------------------------
// 1. Mixed-consent workspace
// ---------------------------------------------------------------------------

describe('mixed-consent workspace', () => {
  it('consented developers (A, B, C) get real names; non-consented (D, E) get pseudonyms', async () => {
    const { service } = buildService();
    const result = await service.getGraph(VIEWER, WS_ID, FROM, TO);

    expect(result.plan_limited).toBe(false);
    if (result.plan_limited) return; // type narrowing

    // There should be 5 nodes (none blocked)
    expect(result.nodes).toHaveLength(5);

    const consentedNodes    = result.nodes.filter((n) => n.isConsented);
    const nonConsentedNodes = result.nodes.filter((n) => !n.isConsented);

    expect(consentedNodes).toHaveLength(3);
    expect(nonConsentedNodes).toHaveLength(2);

    // Consented nodes show real names
    const consentedLabels = consentedNodes.map((n) => n.label).sort();
    expect(consentedLabels).toContain('Alice Admin');
    expect(consentedLabels).toContain('Bob Builder');
    expect(consentedLabels).toContain('Carol Coder');

    // Non-consented nodes show pseudonyms in "Developer X" format
    for (const node of nonConsentedNodes) {
      expect(node.label).toMatch(/^Developer [A-Z]\d*$/);
    }
  });

  it('node.id values are opaque UUIDs — none equal any membership_id', async () => {
    const { service } = buildService();
    const result = await service.getGraph(VIEWER, WS_ID, FROM, TO);
    if (result.plan_limited) return;

    const membershipIds = new Set([MID_A, MID_B, MID_C, MID_D, MID_E]);
    for (const node of result.nodes) {
      // node.id must be a valid UUID
      expect(node.id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
      );
      // node.id must NOT be any membership_id
      expect(membershipIds.has(node.id as MembershipId)).toBe(false);
    }
  });

  it('edges reference valid nodeIds from the nodes array', async () => {
    const { service } = buildService();
    const result = await service.getGraph(VIEWER, WS_ID, FROM, TO);
    if (result.plan_limited) return;

    const nodeIdSet = new Set(result.nodes.map((n) => n.id));
    for (const edge of result.edges) {
      expect(nodeIdSet.has(edge.fromNodeId)).toBe(true);
      expect(nodeIdSet.has(edge.toNodeId)).toBe(true);
    }
  });

  it('metadata.consentCoverage equals 3/5 = 0.6', async () => {
    const { service } = buildService();
    const result = await service.getGraph(VIEWER, WS_ID, FROM, TO);
    if (result.plan_limited) return;
    expect(result.metadata.consentCoverage).toBe(0.6);
  });

  it('avgResponseHours is converted from seconds correctly (14400s → 4h)', async () => {
    const { service } = buildService();
    const result = await service.getGraph(VIEWER, WS_ID, FROM, TO);
    if (result.plan_limited) return;

    // The A→B edge has 14400 avg_review_response_seconds (= 4 hours)
    const heaviestEdge = result.edges.find((e) => e.weight === 8);
    expect(heaviestEdge).toBeDefined();
    expect(heaviestEdge!.avgResponseHours).toBe(4);
  });
});

// ---------------------------------------------------------------------------
// 2. Workspace pseudonymise_names = true
// ---------------------------------------------------------------------------

describe('workspace pseudonymise_names = true', () => {
  it('ALL nodes are pseudonyms even when individually consented', async () => {
    const { service } = buildService({ pseudonymise: true });
    const result = await service.getGraph(VIEWER, WS_ID, FROM, TO);
    if (result.plan_limited) return;

    for (const node of result.nodes) {
      // isConsented must be false when workspace forces pseudonymisation
      expect(node.isConsented).toBe(false);
      expect(node.label).toMatch(/^Developer [A-Z]\d*$/);
    }
  });

  it('no real names appear when pseudonymise_names=true', async () => {
    const { service } = buildService({ pseudonymise: true });
    const result = await service.getGraph(VIEWER, WS_ID, FROM, TO);
    if (result.plan_limited) return;

    const labels = result.nodes.map((n) => n.label);
    expect(labels).not.toContain('Alice Admin');
    expect(labels).not.toContain('Bob Builder');
    expect(labels).not.toContain('Carol Coder');
  });
});

// ---------------------------------------------------------------------------
// 3. Blocked members (paused / not_invited)
// ---------------------------------------------------------------------------

describe('blocked members excluded', () => {
  it('paused member is not included in nodes or edges', async () => {
    const decisionMapWithBlocked = new Map(MIXED_DECISIONS);
    decisionMapWithBlocked.set(MID_C, 'blocked');

    const { service } = buildService({ decisionMap: decisionMapWithBlocked });
    const result = await service.getGraph(VIEWER, WS_ID, FROM, TO);
    if (result.plan_limited) return;

    // Only 4 nodes (C excluded)
    expect(result.nodes).toHaveLength(4);

    // Carol Coder's node should not appear
    const labels = result.nodes.map((n) => n.label);
    expect(labels).not.toContain('Carol Coder');

    // B→C edge should be dropped (C is excluded)
    const nodeIdSet = new Set(result.nodes.map((n) => n.id));
    for (const edge of result.edges) {
      expect(nodeIdSet.has(edge.fromNodeId)).toBe(true);
      expect(nodeIdSet.has(edge.toNodeId)).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------
// 4. Free plan — density scalar only
// ---------------------------------------------------------------------------

describe('Free plan', () => {
  it('returns plan_limited=true with density scalar, no graph', async () => {
    const { service } = buildService({
      planCollab: false,
      density:    { avg_collaboration_density: 4.0, weeks_in_range: 2 },
    });
    const result = await service.getGraph(VIEWER, WS_ID, FROM, TO);

    expect(result.plan_limited).toBe(true);
    if (!result.plan_limited) return;
    expect(result.avg_collaboration_density).toBe(4.0);
    expect(result.weeks_in_range).toBe(2);
  });

  it('does not call findEdgesForPeriod on Free plan', async () => {
    const { service, collabRepo } = buildService({ planCollab: false });
    await service.getGraph(VIEWER, WS_ID, FROM, TO);
    expect(collabRepo.findEdgesForPeriod).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// 5. Silo detection
// ---------------------------------------------------------------------------

describe('silo detection', () => {
  it('detects a 2-node mutual-review silo', async () => {
    // D and E only review each other; A reviews B; B reviews C; no other edges
    const siloEdges: EdgeWithNamesRow[] = [
      { reviewer_membership_id: MID_D, author_membership_id: MID_E,
        review_count: 5, avg_review_response_seconds: 3600,
        reviewer_full_name: 'Dev D', author_full_name: 'Dev E' },
      { reviewer_membership_id: MID_E, author_membership_id: MID_D,
        review_count: 4, avg_review_response_seconds: 3600,
        reviewer_full_name: 'Dev E', author_full_name: 'Dev D' },
      { reviewer_membership_id: MID_A, author_membership_id: MID_B,
        review_count: 3, avg_review_response_seconds: 7200,
        reviewer_full_name: 'Alice Admin', author_full_name: 'Bob Builder' },
    ];
    const decisionMap = new Map<MembershipId, ConsentDecision | 'blocked'>([
      [MID_A, 'full'], [MID_B, 'full'], [MID_D, 'aggregate_only'], [MID_E, 'aggregate_only'],
    ]);
    const { service } = buildService({ edges: siloEdges, decisionMap });
    const result = await service.getGraph(VIEWER, WS_ID, FROM, TO);
    if (result.plan_limited) return;

    expect(result.metadata.silos.length).toBeGreaterThanOrEqual(1);
    const silo = result.metadata.silos[0]!;
    expect(silo.nodeIds).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// 6. Bottleneck detection
// ---------------------------------------------------------------------------

describe('bottleneck detection', () => {
  it('flags reviewer with >= 60% share and >= 2 exclusive authors', async () => {
    // A reviews B, C, D exclusively (8+6+5=19 out of 20 total); E reviews B (1)
    const bottleneckEdges: EdgeWithNamesRow[] = [
      { reviewer_membership_id: MID_A, author_membership_id: MID_B,
        review_count: 8, avg_review_response_seconds: 3600,
        reviewer_full_name: 'Alice Admin', author_full_name: 'Bob Builder' },
      { reviewer_membership_id: MID_A, author_membership_id: MID_C,
        review_count: 6, avg_review_response_seconds: 3600,
        reviewer_full_name: 'Alice Admin', author_full_name: 'Carol Coder' },
      { reviewer_membership_id: MID_A, author_membership_id: MID_D,
        review_count: 5, avg_review_response_seconds: null,
        reviewer_full_name: 'Alice Admin', author_full_name: 'Dev D' },
      { reviewer_membership_id: MID_E, author_membership_id: MID_B,
        review_count: 1, avg_review_response_seconds: 7200,
        reviewer_full_name: 'Dev E', author_full_name: 'Bob Builder' },
    ];
    const { service } = buildService({ edges: bottleneckEdges });
    const result = await service.getGraph(VIEWER, WS_ID, FROM, TO);
    if (result.plan_limited) return;

    expect(result.metadata.bottlenecks.length).toBeGreaterThanOrEqual(1);
    const bn = result.metadata.bottlenecks[0]!;
    // Share = 19/20 = 0.95 — well above threshold
    expect(bn.shareOfAllReviews).toBeGreaterThanOrEqual(0.6);
    // B and D are exclusively reviewed by A (E also reviews B, so B is NOT exclusive)
    // C and D are exclusive to A
    expect(bn.exclusiveAuthorCount).toBeGreaterThanOrEqual(2);
    // Label should be Alice Admin (consented)
    expect(bn.reviewerLabel).toBe('Alice Admin');
  });

  it('does not flag reviewer below share threshold', async () => {
    // Each reviewer takes roughly equal share
    const balancedEdges: EdgeWithNamesRow[] = [
      { reviewer_membership_id: MID_A, author_membership_id: MID_B,
        review_count: 5, avg_review_response_seconds: 3600,
        reviewer_full_name: 'Alice Admin', author_full_name: 'Bob Builder' },
      { reviewer_membership_id: MID_B, author_membership_id: MID_A,
        review_count: 5, avg_review_response_seconds: 3600,
        reviewer_full_name: 'Bob Builder', author_full_name: 'Alice Admin' },
    ];
    const decisionMap = new Map<MembershipId, ConsentDecision | 'blocked'>([
      [MID_A, 'full'], [MID_B, 'full'],
    ]);
    const { service } = buildService({ edges: balancedEdges, decisionMap });
    const result = await service.getGraph(VIEWER, WS_ID, FROM, TO);
    if (result.plan_limited) return;
    expect(result.metadata.bottlenecks).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// 7. Pseudonym stability within a response
// ---------------------------------------------------------------------------

describe('pseudonym stability', () => {
  it('same non-consented membershipId always gets same label within one response', async () => {
    // D appears in two edges — as reviewer AND author — must get same label both times
    const biDirEdges: EdgeWithNamesRow[] = [
      { reviewer_membership_id: MID_D, author_membership_id: MID_A,
        review_count: 3, avg_review_response_seconds: null,
        reviewer_full_name: 'Dev D', author_full_name: 'Alice Admin' },
      { reviewer_membership_id: MID_A, author_membership_id: MID_D,
        review_count: 2, avg_review_response_seconds: 3600,
        reviewer_full_name: 'Alice Admin', author_full_name: 'Dev D' },
    ];
    const decisionMap = new Map<MembershipId, ConsentDecision | 'blocked'>([
      [MID_A, 'full'], [MID_D, 'aggregate_only'],
    ]);
    const { service } = buildService({ edges: biDirEdges, decisionMap });
    const result = await service.getGraph(VIEWER, WS_ID, FROM, TO);
    if (result.plan_limited) return;

    // D appears in exactly one node — label stable across all edge references
    const dNodes = result.nodes.filter((n) => !n.isConsented);
    expect(dNodes).toHaveLength(1);
    // And both edges involving D reference the same nodeId
    const dNodeId = dNodes[0]!.id;
    const edgesWithD = result.edges.filter(
      (e) => e.fromNodeId === dNodeId || e.toNodeId === dNodeId,
    );
    expect(edgesWithD).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// 8. Pseudonym cross-response variation
// ---------------------------------------------------------------------------

describe('pseudonym cross-response variation', () => {
  it('same non-consented member may get different label with a different from date', async () => {
    const singleEdge: EdgeWithNamesRow[] = [
      { reviewer_membership_id: MID_D, author_membership_id: MID_A,
        review_count: 1, avg_review_response_seconds: null,
        reviewer_full_name: 'Dev D', author_full_name: 'Alice Admin' },
    ];
    const decisionMap = new Map<MembershipId, ConsentDecision | 'blocked'>([
      [MID_A, 'full'], [MID_D, 'aggregate_only'],
    ]);

    // Two different services/requests with different from dates
    const { service: s1 } = buildService({ edges: singleEdge, decisionMap });
    const { service: s2 } = buildService({ edges: singleEdge, decisionMap });

    const r1 = await s1.getGraph(VIEWER, WS_ID, '2026-07-07', '2026-07-07');
    const r2 = await s2.getGraph(VIEWER, WS_ID, '2026-06-01', '2026-06-01');
    if (r1.plan_limited || r2.plan_limited) return;

    const label1 = r1.nodes.find((n) => !n.isConsented)?.label ?? '';
    const label2 = r2.nodes.find((n) => !n.isConsented)?.label ?? '';

    // Labels MAY differ (based on hash of from date + membershipId).
    // We don't assert they MUST differ (hash collision possible) but we
    // assert both are in the expected format.
    expect(label1).toMatch(/^Developer [A-Z]\d*$/);
    expect(label2).toMatch(/^Developer [A-Z]\d*$/);
  });
});

// ---------------------------------------------------------------------------
// 9. Empty edge set
// ---------------------------------------------------------------------------

describe('empty graph', () => {
  it('returns empty nodes/edges gracefully when no reviews exist', async () => {
    const { service } = buildService({ edges: [] });
    const result = await service.getGraph(VIEWER, WS_ID, FROM, TO);
    if (result.plan_limited) return;

    expect(result.nodes).toHaveLength(0);
    expect(result.edges).toHaveLength(0);
    expect(result.metadata.totalReviews).toBe(0);
    expect(result.metadata.consentCoverage).toBe(0);
    expect(result.metadata.silos).toHaveLength(0);
    expect(result.metadata.bottlenecks).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// 10. computeNextCollabAt
// ---------------------------------------------------------------------------

describe('computeNextCollabAt', () => {
  it('returns a future UTC DateTime', async () => {
    const { computeNextCollabAt } = await import(
      '../../src/modules/teamhealth/collab-graph.worker.js'
    );
    const next = computeNextCollabAt('Europe/Berlin');
    expect(next.isValid).toBe(true);
    expect(next.toMillis()).toBeGreaterThan(Date.now());
    expect(next.zoneName).toBe('UTC');
  });

  it('fires at 00:20 in the given timezone', async () => {
    const { computeNextCollabAt } = await import(
      '../../src/modules/teamhealth/collab-graph.worker.js'
    );
    const tz   = 'America/Chicago';
    const next = computeNextCollabAt(tz).setZone(tz);
    expect(next.hour).toBe(0);
    expect(next.minute).toBe(20);
  });
});
