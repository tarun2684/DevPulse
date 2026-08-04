/**
 * weekly-digest.schemas.ts — Zod schemas and TypeScript types for the
 * Module 6 Weekly Narrative and Digest pipeline.
 *
 * Exported schemas are shared with the web client via the monorepo (Rules §8.3.1).
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// Section payloads — one Zod schema per section_key variant
// ---------------------------------------------------------------------------

/**
 * Payload shape for section_key = 'weekly_team_summary'.
 * Available on all plans (Free, Starter, Growth).
 *
 * @example
 * {
 *   "weekStart": "2026-06-09",
 *   "weekEnd": "2026-06-13",
 *   "totalCommits": 87,
 *   "prevTotalCommits": 74,
 *   "totalLinesChanged": 3420,
 *   "activeMembersCount": 5,
 *   "totalMembersCount": 6,
 *   "busFactor": 2,
 *   "collaborationDensity": 4,
 *   "prMergeRate": 0.83,
 *   "avgPrCycleTimeSeconds": 86400,
 *   "commitIntentDistribution": { "feature": 42, "bugfix": 18, "refactor": 27 },
 *   "aiSummary": "The team had a strong week...",
 *   "aiSummaryConfidence": "high"
 * }
 */
export const WeeklyTeamSummarySectionSchema = z.object({
  weekStart:                  z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  weekEnd:                    z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  totalCommits:               z.number().int().min(0),
  prevTotalCommits:           z.number().int().min(0).nullable(),
  totalLinesChanged:          z.number().int().min(0),
  activeMembersCount:         z.number().int().min(0),
  totalMembersCount:          z.number().int().min(0),
  busFactor:                  z.number().int().min(0).nullable(),
  collaborationDensity:       z.number().min(0).nullable(),
  prMergeRate:                z.number().min(0).max(1).nullable(),
  avgPrCycleTimeSeconds:      z.number().min(0).nullable(),
  commitIntentDistribution:   z.record(z.string(), z.number().int().min(0)),
  /** AI-generated team heartbeat summary paragraph. NULL on Free plan or AI outage. */
  aiSummary:                  z.string().nullable(),
  aiSummaryConfidence:        z.enum(['high', 'medium', 'low']).nullable(),
  /** Whether team worked in sync or independently (PRD §6.4). */
  teamSyncMode:               z.enum(['in_sync', 'parallel', 'mixed']).nullable(),
});

export type WeeklyTeamSummarySection = z.infer<typeof WeeklyTeamSummarySectionSchema>;

/**
 * Payload shape for section_key = 'weekly_per_member'.
 * One row per developer who has metrics_consent='full'. Starter+ only.
 *
 * @example
 * {
 *   "membershipId": "uuid",
 *   "developerLabel": "alice",
 *   "commitContextScore": 72,
 *   "prevCommitContextScore": 68,
 *   "totalCommits": 14,
 *   "activeDays": 4,
 *   "streakDays": 6,
 *   "busiestDay": "2026-06-10",
 *   "prsOpened": 2,
 *   "prsMerged": 1,
 *   "prsReviewed": 3,
 *   "mostActiveProject": "payment-service",
 *   "intentDistribution": { "feature": 8, "bugfix": 4, "refactor": 2 },
 *   "consistencyRating": "Steady",
 *   "narrative": "This week you made solid progress...",
 *   "suggestion": "Consider reviewing more PRs to...",
 *   "narrativeConfidence": "high"
 * }
 */
export const WeeklyPerMemberSectionSchema = z.object({
  membershipId:               z.string().uuid(),
  /** Consent-resolved display name: real name with consent, 'a team member' without. */
  developerLabel:             z.string().min(1).max(200),
  commitContextScore:         z.number().min(0).max(100).nullable(),
  prevCommitContextScore:     z.number().min(0).max(100).nullable(),
  totalCommits:               z.number().int().min(0),
  activeDays:                 z.number().int().min(0).max(7),
  streakDays:                 z.number().int().min(0),
  busiestDay:                 z.string().nullable(),
  prsOpened:                  z.number().int().min(0),
  prsMerged:                  z.number().int().min(0),
  prsReviewed:                z.number().int().min(0),
  mostActiveProject:          z.string().nullable(),
  intentDistribution:         z.record(z.string(), z.number().int().min(0)),
  /** 'Steady' | 'Burst' | 'Irregular' — derived from consistency_score. */
  consistencyRating:          z.enum(['Steady', 'Burst', 'Irregular']),
  /** AI-generated narrative paragraph. NULL when plan does not include narratives or AI outage. */
  narrative:                  z.string().nullable(),
  suggestion:                 z.string().nullable(),
  narrativeConfidence:        z.enum(['high', 'medium', 'low']).nullable(),
  /** Whether narrative was skipped due to plan gate (not AI outage). */
  narrativeSkipReason:        z.enum(['plan_not_eligible', 'insufficient_data', 'ai_outage']).nullable(),
});

export type WeeklyPerMemberSection = z.infer<typeof WeeklyPerMemberSectionSchema>;

/**
 * Payload shape for section_key = 'weekly_aggregate'.
 * Rollup row for developers without metrics_consent. All plans.
 *
 * @example
 * {
 *   "nonConsentedCount": 2,
 *   "combinedCommits": 9,
 *   "combinedLinesChanged": 420
 * }
 */
export const WeeklyAggregateSectionSchema = z.object({
  nonConsentedCount:   z.number().int().min(0),
  combinedCommits:     z.number().int().min(0),
  combinedLinesChanged: z.number().int().min(0),
});

export type WeeklyAggregateSection = z.infer<typeof WeeklyAggregateSectionSchema>;

/**
 * Payload shape for section_key = 'weekly_highlight'.
 * Growth plan only.
 *
 * @example
 * {
 *   "topContributorLabel": "alice",
 *   "topContributorScore": 84,
 *   "mostImprovedLabel": "bob",
 *   "mostImprovedScoreDelta": 11
 * }
 */
export const WeeklyHighlightSectionSchema = z.object({
  /** NULL when no consented developer had the top score (all non-consented). */
  topContributorLabel:        z.string().nullable(),
  topContributorScore:        z.number().min(0).max(100).nullable(),
  mostImprovedLabel:          z.string().nullable(),
  mostImprovedScoreDelta:     z.number().nullable(),
});

export type WeeklyHighlightSection = z.infer<typeof WeeklyHighlightSectionSchema>;

/**
 * One edge in the collaboration graph: reviewer → PR author.
 * Names are consent-governed; pseudonyms are stable within one heartbeat report.
 */
export const CollabGraphEdgeSchema = z.object({
  /** Consent-governed label for the reviewer. */
  reviewerLabel: z.string(),
  /** Consent-governed label for the PR author. */
  authorLabel:   z.string(),
  /** Number of reviews reviewer gave to author's PRs this week. */
  reviewCount:   z.number().int().min(1),
});
export type CollabGraphEdge = z.infer<typeof CollabGraphEdgeSchema>;

/**
 * Payload shape for section_key = 'weekly_heartbeat'.
 * PRD §6.4 — Team Heartbeat Summary.
 *
 * Plan gating:
 *   Free    — teamEnergyScore + energyBand + syncAssessment only.
 *   Starter — adds zeroActivityFlags + collaborationGraph (consent-governed names).
 *   Growth  — same as Starter (no additional fields here; Growth unlocks per-member narratives).
 *
 * @example
 * {
 *   "teamEnergyScore": 68,
 *   "energyBand": "high",
 *   "activityLevel": 0.8,
 *   "consistencyLevel": 0.65,
 *   "collaborationLevel": 0.55,
 *   "teamSyncMode": "in_sync",
 *   "syncAssessment": "Team worked in sync — high cross-member review activity and overlapping commit windows.",
 *   "zeroActivityFlags": [],
 *   "collaborationGraph": [],
 *   "kudosSummary": { "totalExchanged": 5, "topGiverLabel": null, "topReceiverLabel": null }
 * }
 */
export const WeeklyHeartbeatSectionSchema = z.object({
  /** 0–100 weighted composite: 40% activity, 30% consistency, 30% collaboration. */
  teamEnergyScore:     z.number().min(0).max(100).nullable(),
  /** Qualitative band derived from teamEnergyScore. */
  energyBand:          z.enum(['low', 'moderate', 'high', 'very_high']).nullable(),
  /** Normalized 0–1 input: commits this week vs 4-week rolling average. */
  activityLevel:       z.number().min(0).max(1).nullable(),
  /** Normalized 0–1 input: avg consistency_score across active members / 100. */
  consistencyLevel:    z.number().min(0).max(1).nullable(),
  /** Normalized 0–1 input: collaboration_density scaled against expected max of 5. */
  collaborationLevel:  z.number().min(0).max(1).nullable(),
  /** Enum summary of work mode. */
  teamSyncMode:        z.enum(['in_sync', 'parallel', 'mixed']).nullable(),
  /** Plain-English one-line assessment of sync/independent mode. Null on Free plan. */
  syncAssessment:      z.string().nullable(),
  /**
   * Members with 3+ consecutive zero-activity working days.
   * Null on Free plan. Empty array when no members qualify.
   * Naming: individual_consent state → real name (or pseudonym); otherwise 'a team member'.
   */
  zeroActivityFlags: z.array(z.object({
    memberLabel:     z.string(),
    consecutiveDays: z.number().int().min(1),
  })).nullable(),
  /**
   * Reviewer→author pairs for the week.
   * Null on Free plan. Both parties must have individual_consent for real names;
   * otherwise stable pseudonyms (pseudonym_a, pseudonym_b…) assigned per report.
   */
  collaborationGraph: z.array(CollabGraphEdgeSchema).nullable(),
  kudosSummary: z.object({
    totalExchanged:   z.number().int().min(0),
    topGiverLabel:    z.string().nullable(),
    topReceiverLabel: z.string().nullable(),
  }),
});

export type WeeklyHeartbeatSection = z.infer<typeof WeeklyHeartbeatSectionSchema>;

// ---------------------------------------------------------------------------
// Weekly narrative cache — developer personal view (PRD §9.2)
// ---------------------------------------------------------------------------

/**
 * @example
 * {
 *   "id": "uuid",
 *   "workspaceId": "uuid",
 *   "membershipId": "uuid",
 *   "weekStart": "2026-06-09",
 *   "digestDate": "2026-06-13",
 *   "narrative": "This week you shipped...",
 *   "suggestion": "Consider reviewing...",
 *   "metricSummary": { "commits": 14, "activeDays": 4, ... },
 *   "detectedPatterns": [],
 *   "confidence": "high",
 *   "planTierAtGeneration": "growth",
 *   "toneGuardrailPassed": true,
 *   "generatedAt": "2026-06-13T17:05:00Z"
 * }
 */
export const WeeklyNarrativeCacheSchema = z.object({
  id:                      z.string().uuid(),
  workspaceId:             z.string().uuid(),
  membershipId:            z.string().uuid(),
  weekStart:               z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  digestDate:              z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  narrative:               z.string().nullable(),
  suggestion:              z.string().nullable(),
  metricSummary:           z.record(z.string(), z.unknown()),
  detectedPatterns:        z.array(z.string()),
  confidence:              z.enum(['high', 'medium', 'low']).nullable(),
  planTierAtGeneration:    z.enum(['free', 'starter', 'growth']),
  toneGuardrailPassed:     z.boolean().nullable(),
  /** UUID share token set by the developer. Null = not shared publicly. */
  shareToken:              z.string().uuid().nullable(),
  generatedAt:             z.string().datetime(),
});

export type WeeklyNarrativeCache = z.infer<typeof WeeklyNarrativeCacheSchema>;

// ---------------------------------------------------------------------------
// Regenerate request — extends daily regenerate with week_start for weekly
// ---------------------------------------------------------------------------

/**
 * Request body for POST /api/v1/workspaces/:workspaceId/admin/reports/regenerate
 * when type = 'weekly'.
 *
 * For weekly digests, the caller supplies `week_start` (the Monday of the ISO
 * week) instead of a date or date range. The system regenerates exactly one
 * weekly digest per week_start.
 *
 * @example
 * { "type": "weekly", "week_start": "2026-06-09" }
 */
export const RegenerateWeeklyBodySchema = z.object({
  type:       z.literal('weekly'),
  week_start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'week_start must be YYYY-MM-DD'),
});

export type RegenerateWeeklyBody = z.infer<typeof RegenerateWeeklyBodySchema>;

// ---------------------------------------------------------------------------
// GET /api/v1/workspaces/:workspaceId/reports/:reportId/weekly-narrative
// Developer personal view — read own narrative
// ---------------------------------------------------------------------------

/**
 * @example
 * {
 *   "weekStart": "2026-06-09",
 *   "digestDate": "2026-06-13",
 *   "narrative": "This week you...",
 *   "suggestion": "Consider...",
 *   "metricSummary": { "commits": 14, "activeDays": 4, "streakDays": 6, "busiestDay": "Wednesday", "mostActiveProject": "api", "prsOpened": 2, "prsMerged": 1, "prsReviewed": 3, "intentDistribution": {} },
 *   "detectedPatterns": [],
 *   "confidence": "high",
 *   "planTierAtGeneration": "growth",
 *   "generatedAt": "2026-06-13T17:05:00Z"
 * }
 */
/**
 * Shape returned by GET /members/:membershipId/weekly-narrative
 * Developer sees own; manager sees only with ai_narrative_consent.
 * shareToken included so the developer knows whether the card is currently shared.
 */
export const WeeklyNarrativePersonalViewSchema = WeeklyNarrativeCacheSchema.omit({
  id: true, workspaceId: true, membershipId: true, toneGuardrailPassed: true,
});

export type WeeklyNarrativePersonalView = z.infer<typeof WeeklyNarrativePersonalViewSchema>;

/**
 * Shape returned by the share-token endpoint response:
 * POST /members/:membershipId/weekly-narrative/share
 *
 * @example
 * {
 *   "weekStart": "2026-06-09",
 *   "shareToken": "550e8400-e29b-41d4-a716-446655440000",
 *   "shareUrl": "/api/v1/weekly-narrative/shared/550e8400-e29b-41d4-a716-446655440000"
 * }
 */
export const NarrativeShareResponseSchema = z.object({
  weekStart:  z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  shareToken: z.string().uuid(),
  shareUrl:   z.string(),
});
export type NarrativeShareResponse = z.infer<typeof NarrativeShareResponseSchema>;

/**
 * Public read-only view returned by GET /weekly-narrative/shared/:shareToken.
 * No membership ID or workspace ID exposed — token already scopes it.
 * No metricSummary (could reveal raw numbers to the public) — narrative + suggestion only.
 *
 * @example
 * {
 *   "weekStart": "2026-06-09",
 *   "digestDate": "2026-06-13",
 *   "narrative": "This week you made steady progress...",
 *   "suggestion": "Consider reviewing one extra PR per day.",
 *   "detectedPatterns": [],
 *   "generatedAt": "2026-06-13T17:05:00Z"
 * }
 */
export const WeeklyNarrativeSharedViewSchema = z.object({
  weekStart:        z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  digestDate:       z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  narrative:        z.string(),
  suggestion:       z.string().nullable(),
  detectedPatterns: z.array(z.string()),
  generatedAt:      z.string().datetime(),
});
export type WeeklyNarrativeSharedView = z.infer<typeof WeeklyNarrativeSharedViewSchema>;

// ---------------------------------------------------------------------------
// Module 6.2 — Manager Weekly Summary section schemas
// ---------------------------------------------------------------------------

/**
 * Payload for section_key = 'weekly_manager_velocity'.
 * Team velocity trend — this week vs last week vs 4-week rolling average.
 * Team-level only, no consent needed.
 *
 * @example
 * {
 *   "weekStart": "2026-06-09",
 *   "weekEnd": "2026-06-13",
 *   "commitsThisWeek": 87,
 *   "commitsPrevWeek": 74,
 *   "commits4wRollingAvg": 79.25,
 *   "wowCommitDelta": 13,
 *   "wowCommitDeltaPct": 17.6,
 *   "wowDirection": "up",
 *   "linesChangedThisWeek": 3420,
 *   "linesPrevWeek": 2900
 * }
 */
export const WeeklyManagerVelocitySectionSchema = z.object({
  weekStart:             z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  weekEnd:               z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  commitsThisWeek:       z.number().int().min(0),
  commitsPrevWeek:       z.number().int().min(0).nullable(),
  /** Arithmetic mean of total_commits across the four weeks ending this week. */
  commits4wRollingAvg:   z.number().min(0).nullable(),
  /** commitsThisWeek − commitsPrevWeek. NULL when commitsPrevWeek is unknown. */
  wowCommitDelta:        z.number().int().nullable(),
  /** Percentage change: (delta / commitsPrevWeek) × 100. NULL when prev = 0 or unknown. */
  wowCommitDeltaPct:     z.number().nullable(),
  wowDirection:          z.enum(['up', 'down', 'flat']).nullable(),
  linesChangedThisWeek:  z.number().int().min(0),
  linesChangedPrevWeek:  z.number().int().min(0).nullable(),
});
export type WeeklyManagerVelocitySection = z.infer<typeof WeeklyManagerVelocitySectionSchema>;

/**
 * Payload for section_key = 'weekly_manager_top_contributor'.
 * Developer with the highest Commit Context Score for the week (NOT raw
 * commits — PRD §6.2 explicit). ConsentGuard applied before naming.
 *
 * When the top scorer has NOT granted individual_consent:
 *   - membershipId is omitted from the API response (never exposed)
 *   - developerLabel = "top contributor by Commit Context Score (name redacted by privacy settings)"
 *   - score = null (score band surfaced instead)
 *   - scoreBand = 'high' | 'medium' | 'low' based on score range
 * When individual_consent is granted:
 *   - developerLabel = real name (or pseudonym if workspace.pseudonymise)
 *   - score = actual numeric score
 *   - scoreBand = derived from score
 *
 * @example consent granted
 * {
 *   "developerLabel": "alice",
 *   "score": 84,
 *   "scoreBand": "high",
 *   "consentGranted": true,
 *   "noEligibleContributor": false
 * }
 *
 * @example no consent
 * {
 *   "developerLabel": "top contributor by Commit Context Score (name redacted by privacy settings)",
 *   "score": null,
 *   "scoreBand": "high",
 *   "consentGranted": false,
 *   "noEligibleContributor": false
 * }
 */
export const WeeklyManagerTopContributorSectionSchema = z.object({
  /** Consent-resolved display label. */
  developerLabel:        z.string().nullable(),
  /** Numeric score — null when no consent. */
  score:                 z.number().min(0).max(100).nullable(),
  /** Qualitative band derived from score range, surfaced even without consent. */
  scoreBand:             z.enum(['high', 'medium', 'low']).nullable(),
  consentGranted:        z.boolean(),
  /** True when no developer had a CCS for this week (insufficient data). */
  noEligibleContributor: z.boolean(),
});
export type WeeklyManagerTopContributorSection = z.infer<typeof WeeklyManagerTopContributorSectionSchema>;

/**
 * Payload for section_key = 'weekly_manager_most_improved'.
 * Developer with the biggest positive trend_7d delta on Commit Context Score.
 * Same consent guard rules as top_contributor.
 *
 * @example consent granted
 * {
 *   "developerLabel": "bob",
 *   "scoreDelta": 11,
 *   "consentGranted": true,
 *   "noEligibleContributor": false
 * }
 *
 * @example no consent
 * {
 *   "developerLabel": "most improved developer (name redacted by privacy settings)",
 *   "scoreDelta": null,
 *   "consentGranted": false,
 *   "noEligibleContributor": false
 * }
 */
export const WeeklyManagerMostImprovedSectionSchema = z.object({
  developerLabel:        z.string().nullable(),
  /** Positive CCS trend_7d delta — null when no consent. */
  scoreDelta:            z.number().nullable(),
  consentGranted:        z.boolean(),
  /** True when no developer had a positive delta this week. */
  noEligibleContributor: z.boolean(),
});
export type WeeklyManagerMostImprovedSection = z.infer<typeof WeeklyManagerMostImprovedSectionSchema>;

/**
 * Payload for section_key = 'weekly_manager_project_momentum'.
 * Projects with 3+ consecutive weeks of rising or falling total_commits.
 * Project-level data — no consent needed.
 *
 * @example
 * {
 *   "accelerated": [
 *     { "projectId": "uuid", "projectName": "payment-service", "weeksRising": 4, "commitsTrend": [42,51,60,74] }
 *   ],
 *   "slowed": [
 *     { "projectId": "uuid", "projectName": "admin-panel", "weeksFalling": 3, "commitsTrend": [28,20,11] }
 *   ]
 * }
 */
export const WeeklyManagerProjectMomentumSectionSchema = z.object({
  accelerated: z.array(z.object({
    projectId:    z.string().uuid(),
    projectName:  z.string(),
    /** Number of consecutive weeks with rising commit count (≥ 3). */
    weeksRising:  z.number().int().min(3),
    /** Ordered commit counts for those weeks (oldest first). */
    commitsTrend: z.array(z.number().int().min(0)),
  })),
  slowed: z.array(z.object({
    projectId:    z.string().uuid(),
    projectName:  z.string(),
    weeksFalling: z.number().int().min(3),
    commitsTrend: z.array(z.number().int().min(0)),
  })),
});
export type WeeklyManagerProjectMomentumSection = z.infer<typeof WeeklyManagerProjectMomentumSectionSchema>;

/**
 * Payload for section_key = 'weekly_manager_pr_health'.
 * Workspace-level PR health metrics for the week.
 *
 * oldestOpenPrProjectName — project name only; NEVER the PR author's name.
 * oldestOpenPrId is not exposed in the API response; used internally.
 *
 * @example
 * {
 *   "avgCycleTimeSecondsThisWeek": 79200,
 *   "avgCycleTimeSecondsPrevWeek": 93600,
 *   "oldestOpenPrAgeDays": 11,
 *   "oldestOpenPrProjectName": "payment-service",
 *   "reviewsGiven": 18,
 *   "prsOpenedThisWeek": 9,
 *   "reviewParticipationRate": 2.0
 * }
 */
export const WeeklyManagerPrHealthSectionSchema = z.object({
  avgCycleTimeSecondsThisWeek: z.number().min(0).nullable(),
  avgCycleTimeSecondsPrevWeek: z.number().min(0).nullable(),
  oldestOpenPrAgeDays:         z.number().min(0).nullable(),
  /** Project name of the stalest open PR — never the PR author. */
  oldestOpenPrProjectName:     z.string().nullable(),
  reviewsGiven:                z.number().int().min(0),
  prsOpenedThisWeek:           z.number().int().min(0),
  /** Ratio of reviews given to PRs opened. NULL when prsOpenedThisWeek = 0. */
  reviewParticipationRate:     z.number().min(0).nullable(),
});
export type WeeklyManagerPrHealthSection = z.infer<typeof WeeklyManagerPrHealthSectionSchema>;

/**
 * Payload for section_key = 'weekly_manager_wow_chart'.
 * Daily commit counts + PRs merged for this week and the prior week, for
 * rendering the week-over-week comparison chart (PRD §6.2).
 * Team-level only — no developer identity.
 *
 * @example
 * {
 *   "current": [
 *     { "date": "2026-06-09", "commits": 14, "prsMerged": 2 },
 *     { "date": "2026-06-10", "commits": 18, "prsMerged": 1 },
 *     { "date": "2026-06-11", "commits": 22, "prsMerged": 3 },
 *     { "date": "2026-06-12", "commits": 19, "prsMerged": 2 },
 *     { "date": "2026-06-13", "commits": 14, "prsMerged": 1 }
 *   ],
 *   "prior": [
 *     { "date": "2026-06-02", "commits": 11, "prsMerged": 1 },
 *     ...
 *   ]
 * }
 */
export const WowChartDaySchema = z.object({
  date:      z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  commits:   z.number().int().min(0),
  prsMerged: z.number().int().min(0),
});
export type WowChartDay = z.infer<typeof WowChartDaySchema>;

export const WeeklyManagerWowChartSectionSchema = z.object({
  current: z.array(WowChartDaySchema),
  prior:   z.array(WowChartDaySchema),
});
export type WeeklyManagerWowChartSection = z.infer<typeof WeeklyManagerWowChartSectionSchema>;
