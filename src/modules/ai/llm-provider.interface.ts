import type { WorkspaceId } from '../../shared/types/branded.js';

/**
 * llm-provider.interface.ts — Provider-agnostic LLM contract (Rules §9.1–§9.2).
 *
 * No vendor name appears in this file or any feature code that imports it.
 * Adapters live in `src/modules/ai/providers/`.
 * The active provider is selected via configuration (workspace_ai_settings
 * .provider_key, resolved by ProviderFactory) — switching providers is a
 * config change with no code change (Rules §9.4).
 *
 * Every method that produces a classification, insight, forecast, or
 * narrative returns a `confidence` value (Rules §9.9). Low-confidence
 * outputs are flagged and displayed with a qualifier by the caller.
 *
 * Rules §9.8 / §4.8: callers MUST apply the ConsentGuard and scrub
 * non-consented developer names BEFORE building any context object passed
 * to this interface. Context types below accept `subjectLabel` /
 * `developerLabel` fields that are either a real display name (consent
 * granted) or an anonymous handle (e.g. "developer_a") — never a raw
 * membership ID or platform username.
 */

// ---------------------------------------------------------------------------
// Shared primitives
// ---------------------------------------------------------------------------

/** Confidence band attached to every classification, insight, and forecast. */
export type ConfidenceLevel = 'high' | 'medium' | 'low';

/** Closed set of the 6 standard commit intent tags plus the fallback. */
export type IntentTag = 'feature' | 'bugfix' | 'refactor' | 'test' | 'docs' | 'chore';

/** Classification result for a single commit message. */
export interface CommitClassification {
  /** One of the 6 standard intent tags. */
  tag: IntentTag;
  /** Confidence score in the range [0.0, 1.0]. */
  confidence: number;
}

/** Message quality assessment result from the AI provider. */
export interface MessageQualityAssessment {
  /**
   * Quality score in the range [0, 100]:
   *   0–30  — too short, vague, or context-free ("fix", "wip", "update")
   *   31–60 — describes what changed but lacks intent context
   *   61–85 — clear, describes why, may include scope/ticket refs
   *   86–100 — excellent: concise, explains impact, follows conventional commits or similar
   */
  score: number;
  /** Confidence in the assessment [0.0, 1.0]. Low confidence when the message is ambiguous. */
  confidence: number;
}

/**
 * Pointer to the underlying data that triggered an insight or forecast
 * (PRD §4.8 — "every insight linked to the underlying data"). Stored
 * verbatim in `insights.source_data_ref` / `forecasts.result`.
 */
export interface SourceDataRef {
  /** Aggregate table or metric the value was read from, e.g. 'dev_daily_aggregates'. */
  metricKey: string;
  /** ISO date (yyyy-mm-dd), inclusive. */
  periodStart: string;
  /** ISO date (yyyy-mm-dd), inclusive. */
  periodEnd: string;
  /** The numeric or structured value that triggered the insight. */
  value: number | string | Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Insights (PRD §4.3–§4.5)
// ---------------------------------------------------------------------------

/** Insight category — drives copy/tone in the system prompt. */
export type InsightType = 'recognition' | 'flag' | 'suggestion' | 'anomaly' | 'workload_balance';

/** Insight urgency — drives notification routing (Module 10). */
export type InsightSeverity = 'info' | 'warning' | 'critical';

/**
 * A single AI-generated insight. Returned by generateDeveloperInsight,
 * generateProjectInsight, and generateTeamInsight; persisted to `insights`.
 *
 * Rules §9.7: MUST NOT be punitive, rank individuals by perceived worth, or
 * make personality judgments. Rules §9.6: passes the tone guardrail before
 * being returned to the caller.
 */
export interface Insight {
  type: InsightType;
  severity: InsightSeverity;
  /** Constructive, second-person-where-applicable body text. */
  body: string;
  confidence: ConfidenceLevel;
  /** Links the insight to the data that triggered it (PRD §4.8). */
  sourceDataRef: SourceDataRef;
}

/**
 * Context for generateDeveloperInsight. `developerLabel` is either the
 * developer's real name (when the insight is for the developer themselves,
 * or the manager has consent) or an anonymous handle — the caller resolves
 * this via ConsentGuard before constructing the context (Rules §9.8).
 */
export interface DeveloperInsightContext {
  workspaceId: string;
  /** Display label for the subject — real name or anonymous handle. */
  developerLabel: string;
  /** Trailing window of daily aggregates, oldest first. */
  dailyAggregates: Array<{
    date: string;
    commits: number;
    linesAdded: number;
    linesRemoved: number;
    filesTouched: number;
    prsOpened: number;
    prsMerged: number;
    prsReviewed: number;
    avgMessageLength: number;
    intentDistribution: Record<IntentTag, number>;
  }>;
  /** Commit Context Score trend for the same window (may be empty if <3 active days), incl. message_quality sub-score for commit_quality (PRD §4.3). */
  commitContextScoreTrend: Array<{ date: string; score: number | null; messageQuality: number | null }>;
  /** Late-night / weekend commit pattern over the window, for the "pattern" category (PRD §4.3). Null if the developer had zero commits in the window. */
  lateNightWeekendStats: {
    lateNightCommits: number;
    weekendCommits: number;
    totalCommits: number;
    periodStart: string;
    periodEnd: string;
  } | null;
  /** PRs authored vs reviewed over the window, for the "collaboration" category (PRD §4.3). */
  collaborationStats: {
    prsAuthored: number;
    prsReviewed: number;
    periodStart: string;
    periodEnd: string;
  } | null;
  /** Set when the developer has been inactive for 2+ working days after a period of activity, for the "anomaly" category (PRD §4.3). */
  inactivityFlag: {
    inactiveWorkingDays: number;
    lastActiveDate: string;
    priorActivityLevel: 'high' | 'normal';
  } | null;
  /** Previously-generated insight bodies for this subject, to avoid repetition. */
  recentInsightBodies: string[];
  /** Workspace insight sensitivity (PRD §11.6) — shapes tone strictness. */
  sensitivity: 'conservative' | 'standard';
}

/** Context for generateProjectInsight. */
export interface ProjectInsightContext {
  workspaceId: string;
  projectName: string;
  dailyAggregates: Array<{
    date: string;
    commits: number;
    linesChanged: number;
    activeContributors: number;
    prsOpened: number;
    prsMerged: number;
    prsClosed: number;
    branchesCreated: number;
    concentrationIndex: number;
  }>;
  prCycleTimeTrend: Array<{ date: string; avgCycleTimeHours: number | null }>;
  /** Trailing 3-8 weekly aggregates (oldest first), for velocity/momentum (PRD §4.4). */
  weeklyAggregates: Array<{
    weekStart: string;
    weekEnd: string;
    totalCommits: number;
  }>;
  /**
   * Pre-resolved, consent-redacted concentration risk signal (PRD §4.4).
   * Non-null only when the top contributor's share of commits in the most
   * recent period exceeds 80%. `contributorLabel` is either the developer's
   * real name (if they have individual_consent + ai_narrative_consent) or
   * the redacted label "one developer" — the underlying membership_id is
   * never included here or anywhere persisted.
   */
  concentrationRisk: {
    contributorLabel: string;
    concentrationPct: number;
    periodStart: string;
    periodEnd: string;
  } | null;
  /** PRs open beyond PR_BOTTLENECK_THRESHOLD_HOURS with no review activity (PRD §4.4). */
  prBottlenecks: Array<{
    prId: string;
    title: string;
    openedAt: string;
    ageHours: number;
  }>;
  sensitivity: 'conservative' | 'standard';
}

/** Context for generateTeamInsight. */
export interface TeamInsightContext {
  workspaceId: string;
  dailyAggregates: Array<{
    date: string;
    totalCommits: number;
    totalLinesChanged: number;
    activeMembers: number;
    inactiveMembers: number;
    busFactor: number;
    collaborationDensity: number;
    prMergeRate: number;
    avgPrCycleTimeHours: number | null;
  }>;
  /** Trailing 3-8 weekly aggregates (oldest first), for velocity_trend / pr_health_summary (PRD §4.5). */
  weeklyAggregates: Array<{
    weekStart: string;
    weekEnd: string;
    totalCommits: number;
    totalLinesChanged: number;
    busFactor: number;
    collaborationDensity: number;
    prMergeRate: number;
    avgPrCycleTimeHours: number | null;
  }>;
  sensitivity: 'conservative' | 'standard';
}

// ---------------------------------------------------------------------------
// Weekly narrative (PRD §6.3, §9.2)
// ---------------------------------------------------------------------------

/**
 * Context for generateWeeklyNarrative. Used for both the developer's "My
 * Week in Code" (§9.2) and the manager-visible weekly narrative (§6.3) —
 * the latter is only ever called when ai_narrative_consent is granted
 * (Rules §9.8).
 */
export interface NarrativeContext {
  workspaceId: string;
  developerLabel: string;
  weekStart: string;
  weekEnd: string;
  /** Aggregated weekly metrics — PRD §9.2: NO raw line counts in the output. */
  weekly: {
    commits: number;
    activeDays: number;
    streakDays: number;
    busiestDay: string | null;
    mostActiveProject: string | null;
    prsOpened: number;
    prsMerged: number;
    prsReviewed: number;
    intentDistribution: Record<IntentTag, number>;
  };
  /** Previous week's equivalent metrics, for week-over-week comparison. */
  previousWeek: NarrativeContext['weekly'] | null;
  /** Optional commit-context-score snapshot for qualitative context. */
  ccs?: {
    score: number | null;
    consistency: number | null;
    depth: number | null;
    messageQuality: number | null;
    reviewParticipation: number | null;
    spread: number | null;
    trend7d: number | null;
  } | null;
  /** Detected health-signal patterns the narrative should gently address. */
  detectedPatterns: Array<'late_night' | 'every_weekend' | 'declining_messages' | 'low_review_participation'>;
}

/** Result of generateWeeklyNarrative. */
export interface NarrativeResult {
  /** Second-person, constructive paragraph (Rules §9.7). */
  narrative: string;
  /** One actionable suggestion derived from the developer's own data. */
  suggestion: string;
  confidence: ConfidenceLevel;
}

// ---------------------------------------------------------------------------
// Skill / focus profile (PRD §9.6)
// ---------------------------------------------------------------------------

/** One axis of the 5-dimension skill radar chart. */
export interface SkillDimension {
  /** e.g. "Frontend", "Refactoring", "Testing", "Backend", "Documentation". */
  name: string;
  /** Score 0–100 for this dimension in the analysed window. */
  score: number;
}

/** Context for assessSkillDimensions. */
export interface SkillProfileContext {
  workspaceId: string;
  developerLabel: string;
  /** Trailing window of commit intent distribution + file path hints (no source content). */
  intentDistribution: Record<IntentTag, number>;
  /** Aggregated file path prefixes/extensions touched (metadata only — Rules §5.7.1). */
  filePathHints: string[];
  /** PR authored vs reviewed counts for breadth signal. */
  prsAuthored: number;
  prsReviewed: number;
}

// ---------------------------------------------------------------------------
// Goal Encouragement (PRD §9.4)
// ---------------------------------------------------------------------------

/** Context for generateGoalEncouragement. Contains only the developer's own data. */
export interface GoalEncouragementContext {
  /** Goal kind ('commit_frequency' | 'pr_review_count' | 'active_days' | 'commit_context_score' | 'custom'). */
  kind: string;
  /** Human-readable label derived from kind and target, e.g. "10 commits per week". */
  targetLabel: string;
  /** Current progress snapshot. */
  currentValue: number;
  percentComplete: number;
  onTrack: boolean;
  /** ISO dates for context, e.g. "2026-06-30" to "2026-07-06". */
  periodStart: string;
  periodEnd: string;
  /** Current workspace-local day of week (1=Monday…7=Sunday) for mid-week tone. */
  dayOfWeek: number;
}

/** Result of generateGoalEncouragement. */
export interface GoalEncouragement {
  /** Short encouragement note, max ~200 characters.  Tone: encouraging or neutral only. */
  note: string;
  confidence: 'high' | 'medium' | 'low';
}

// ---------------------------------------------------------------------------
// Forecasting (PRD §4.6)
// ---------------------------------------------------------------------------

export type ForecastKind = 'pace' | 'inactivity' | 'pr_backlog';
export type PaceAssessment = 'sustainable' | 'declining' | 'accelerating';

/** Context for forecastProjectPace and forecastPrBacklog — both are project-scoped. */
export interface ProjectForecastContext {
  workspaceId: WorkspaceId;
  projectId: string;
  projectName: string;
  /** Weekly commit velocity, oldest first (recommended: 8+ weeks). */
  weeklyVelocity: Array<{ weekStart: string; commits: number }>;
  /** Weekly open vs merged PR counts, oldest first (recommended: 4+ weeks). */
  weeklyPrFlow: Array<{ weekStart: string; opened: number; merged: number }>;
}

/**
 * Context for forecastDeveloperInactivity. `developerLabel` and
 * `subjectLabel` are resolved by the caller via ConsentGuard BEFORE this
 * context is constructed (Rules §9.8, §4.2.1): `subjectLabel` is the
 * developer's real name when ai_narrative_consent is granted, or the literal
 * string "a team member" otherwise (PRD §4.6). The LLM is given only
 * `subjectLabel` — never the membership ID.
 */
export interface DeveloperForecastContext {
  workspaceId: WorkspaceId;
  membershipId: string;
  /** "a team member" (no consent) or the developer's real name (consent granted). */
  subjectLabel: string;
  /** Weekly commit counts for this developer, oldest first (recommended: 4+ weeks). */
  weeklyCommits: Array<{ weekStart: string; commits: number }>;
}

/**
 * A computed forecast (PRD §4.6). Persisted to `forecasts.result` (the
 * kind-specific fields below) plus `forecasts.confidence` /
 * `forecasts.computed_at` stored alongside.
 *
 * Exactly one of `paceAssessment`, `inactivity`, `prBacklog` is populated,
 * matching `kind`.
 */
export interface Forecast {
  kind: ForecastKind;
  subjectType: 'project' | 'developer' | 'team';
  subjectId: string;
  /** Present when kind === 'pace'. */
  paceAssessment?: PaceAssessment;
  /** Present when kind === 'inactivity'. */
  inactivity?: {
    hasInactivityRisk: boolean;
    consecutiveDecliningWeeks: number;
    /** "a team member" or the developer's real name — same value as DeveloperForecastContext.subjectLabel. */
    subjectLabel: string;
  };
  /** Present when kind === 'pr_backlog'. */
  prBacklog?: {
    hasGrowingBacklog: boolean;
    consecutiveWeeks: number;
  };
  /** Human-readable summary of the forecast. */
  summary: string;
  confidence: ConfidenceLevel;
}

// ---------------------------------------------------------------------------
// Manager NL query (PRD §4.7, Rules §4.8)
// ---------------------------------------------------------------------------

/**
 * Pre-scrubbed data passed to answerNLQuery. ConsentGuard MUST have been
 * applied before this object is constructed (Rules §4.8.1):
 *   - Consented developers appear with their real display name.
 *   - Non-consented developers appear ONLY as anonymous handles
 *     (e.g. "developer_a", "developer_b") — Rules §4.8.2.
 *   - Aggregates over non-consented developers are allowed and labeled
 *     neutrally (e.g. "3 non-consented developers").
 */
export interface ScopedQueryData {
  workspaceId: string;
  /** The manager's original question, verbatim. */
  query: string;
  /** Resolved data rows — already consent-scrubbed. Shape is query-dependent. */
  rows: Array<Record<string, string | number | null>>;
  /**
   * Maps anonymous handles back to membership IDs for the audit trail
   * (`nl_query_history.consent_decisions`). NEVER sent to the LLM.
   */
  redactedHandles: Record<string, string>;
}

/** Result of answerNLQuery. */
export interface NLAnswer {
  /** Conversational answer. MUST NOT name a redacted developer (Rules §4.8.4). */
  answer: string;
  /** The underlying data points the answer was derived from (PRD §4.7). */
  dataPoints: Array<Record<string, string | number | null>>;
  confidence: ConfidenceLevel;
}

/**
 * Closed set of NL query intents (PRD §4.7, Rules §4.8). Drives which
 * metrics aggregate table(s) NLQueryRepository queries. 'other' covers
 * questions that don't map to a structured data query.
 */
export type NLQueryIntentTag = 'contributor' | 'velocity' | 'cycle_time' | 'inactivity' | 'other';

/** Result of classifyNLIntent — the LLM fallback for ambiguous queries. */
export interface NLIntentClassification {
  intent: NLQueryIntentTag;
  confidence: number;
}

// ---------------------------------------------------------------------------
// LLMProvider — the single interface all adapters implement
// ---------------------------------------------------------------------------

/**
 * Provider-agnostic LLM interface. Adapters live in `modules/ai/providers/`
 * and are selected at runtime by ProviderFactory based on
 * `workspace_ai_settings.provider_key` (or a global default).
 *
 * Rules §9.3: all methods are called server-side from worker processes only.
 * Rules §9.5: prompt bodies are loaded from `prompt_templates` by callers and
 * passed in as `renderedPrompt` — never inlined as string literals here.
 */
export interface LLMProvider {
  /**
   * Classify a commit message into one of the standard intent tags.
   *
   * @param renderedPrompt - Fully rendered prompt string (template vars substituted).
   * @param modelHint - Optional model identifier preference; provider may ignore.
   * @returns CommitClassification with tag and confidence.
   *
   * @example
   * const result = await provider.classifyCommit(renderedPrompt);
   * // => { tag: 'bugfix', confidence: 0.91 }
   */
  classifyCommit(
    renderedPrompt: string,
    modelHint?: string,
  ): Promise<CommitClassification>;

  /**
   * Assess the quality of a commit message on a 0–100 scale.
   *
   * @param renderedPrompt - Fully rendered prompt string with the commit message embedded.
   * @param modelHint - Optional model identifier preference; provider may ignore.
   * @returns MessageQualityAssessment with score and confidence.
   *
   * @example
   * const result = await provider.assessMessageQuality(renderedPrompt);
   * // => { score: 78, confidence: 0.85 }
   */
  assessMessageQuality(
    renderedPrompt: string,
    modelHint?: string,
  ): Promise<MessageQualityAssessment>;

  /**
   * Generate developer-level insights (PRD §4.3): recognition, pattern,
   * commit-quality, collaboration, and inactivity-anomaly insights.
   *
   * @param ctx - Pre-scrubbed developer context (Rules §9.8).
   * @param renderedPrompt - Fully rendered system/instruction prompt.
   * @returns Zero or more Insight objects, each tone-guardrail-checked by the caller.
   *
   * @example
   * const insights = await provider.generateDeveloperInsight(ctx, renderedPrompt);
   * // => [{ type: 'recognition', severity: 'info', body: '...', confidence: 'high', sourceDataRef: {...} }]
   */
  generateDeveloperInsight(
    ctx: DeveloperInsightContext,
    renderedPrompt: string,
  ): Promise<Insight[]>;

  /**
   * Generate project-level insights (PRD §4.4): velocity, concentration risk,
   * PR bottleneck, momentum, and inactivity flags.
   *
   * @example
   * const insights = await provider.generateProjectInsight(ctx, renderedPrompt);
   */
  generateProjectInsight(
    ctx: ProjectInsightContext,
    renderedPrompt: string,
  ): Promise<Insight[]>;

  /**
   * Generate team-level insights (PRD §4.5): collaboration pattern, load
   * imbalance, velocity trend, and PR health summary.
   *
   * @example
   * const insights = await provider.generateTeamInsight(ctx, renderedPrompt);
   */
  generateTeamInsight(
    ctx: TeamInsightContext,
    renderedPrompt: string,
  ): Promise<Insight[]>;

  /** Generate a short free-form narrative from a prepared prompt. */
  generateNarrative(prompt: string, maxTokens: number, temperature?: number): Promise<string>;

  /**
   * Generate the weekly narrative (PRD §6.3 manager view, §9.2 developer
   * "My Week in Code"). Second person, constructive, no raw line counts.
   *
   * @example
   * const result = await provider.generateWeeklyNarrative(ctx, renderedPrompt);
   * // => { narrative: 'This week you...', suggestion: 'Consider...', confidence: 'high' }
   */
  generateWeeklyNarrative(
    ctx: NarrativeContext,
    renderedPrompt: string,
  ): Promise<NarrativeResult>;

  /**
   * Derive the 5-dimension skill/focus profile (PRD §9.6) from commit intent
   * distribution, file path hints, and PR participation.
   *
   * @example
   * const dims = await provider.assessSkillDimensions(ctx, renderedPrompt);
   * // => [{ name: 'Frontend', score: 72 }, { name: 'Refactoring', score: 58 }, ...]
   */
  assessSkillDimensions(
    ctx: SkillProfileContext,
    renderedPrompt: string,
  ): Promise<SkillDimension[]>;

  /**
   * Forecast project pace (sustainable/declining/accelerating) from rolling
   * velocity and PR flow data (PRD §4.6).
   *
   * @example
   * const forecast = await provider.forecastProjectPace(ctx, renderedPrompt);
   * // => { kind: 'pace', paceAssessment: 'declining', summary: '...', confidence: 'medium' }
   */
  forecastProjectPace(
    ctx: ProjectForecastContext,
    renderedPrompt: string,
  ): Promise<Forecast>;

  /**
   * Forecast inactivity risk for one developer: flags a declining commit
   * trend over 2+ consecutive weeks (PRD §4.6). `ctx.subjectLabel` is
   * already consent-resolved by the caller — "a team member" without
   * consent, or the developer's real name with consent.
   *
   * @example
   * const forecast = await provider.forecastDeveloperInactivity(ctx, renderedPrompt);
   * // => { kind: 'inactivity', subjectType: 'developer', subjectId: '...', inactivity: { hasInactivityRisk: true, consecutiveDecliningWeeks: 2, subjectLabel: 'a team member' }, summary: '...', confidence: 'medium' }
   */
  forecastDeveloperInactivity(
    ctx: DeveloperForecastContext,
    renderedPrompt: string,
  ): Promise<Forecast>;

  /**
   * Forecast PR backlog growth for a project: flags when the open PR rate
   * has consistently exceeded the merge rate for 3+ consecutive weeks
   * (PRD §4.6).
   *
   * @example
   * const forecast = await provider.forecastPrBacklog(ctx, renderedPrompt);
   * // => { kind: 'pr_backlog', subjectType: 'project', subjectId: '...', prBacklog: { hasGrowingBacklog: true, consecutiveWeeks: 3 }, summary: '...', confidence: 'medium' }
   */
  forecastPrBacklog(
    ctx: ProjectForecastContext,
    renderedPrompt: string,
  ): Promise<Forecast>;

  /**
   * Answer a manager's natural-language query against pre-scrubbed,
   * consent-checked data (PRD §4.7, Rules §4.8). The LLM never receives a
   * non-consented developer's name — `scopedData` is scrubbed by the caller
   * before this method is invoked.
   *
   * @example
   * const result = await provider.answerNLQuery(scopedData, renderedPrompt);
   * // => { answer: 'developer_a contributed the most...', dataPoints: [...], confidence: 'high' }
   */
  answerNLQuery(
    scopedData: ScopedQueryData,
    renderedPrompt: string,
  ): Promise<NLAnswer>;

  /**
   * LLM fallback for classifying a manager's NL query intent (PRD §4.7,
   * Rules §4.8) when lightweight keyword heuristics are inconclusive.
   * Called BEFORE any consent scrubbing or data retrieval — the prompt
   * contains only the manager's question text, never individual data.
   *
   * @example
   * const result = await provider.classifyNLIntent(renderedPrompt);
   * // => { intent: 'cycle_time', confidence: 0.82 }
   */
  classifyNLIntent(
    renderedPrompt: string,
  ): Promise<NLIntentClassification>;

  /**
   * Generate a short mid-week encouragement note for a developer's active
   * personal goal (PRD §9.4).  Called by the `personal.goal_progress` worker
   * at mid-week when:
   *   - workspace_ai_settings.ai_enabled = true
   *   - membership.ai_encouragement_opt_in = true
   *   - encouragement_sent_at IS NULL for this goal
   *
   * Rules §9.6 — tone guardrail applied by caller before persisting/sending.
   * Rules §9.7 — MUST NOT nag, shame, or make personality judgments.
   *              Tone MUST be encouraging or neutral only.
   * Rules §9.8 — ctx contains only the developer's own data (no consent
   *              issue — developer accessing own data).
   *
   * @param ctx - Goal progress context for this developer.
   * @param renderedPrompt - Fully rendered prompt string from prompt_templates.
   * @returns GoalEncouragement with a short motivational note.
   *
   * @example
   * const note = await provider.generateGoalEncouragement(ctx, renderedPrompt);
   * // => { note: "You're already 60% of the way to your commit goal — great momentum!", confidence: 'high' }
   */
  generateGoalEncouragement(
    ctx: GoalEncouragementContext,
    renderedPrompt: string,
  ): Promise<GoalEncouragement>;

  /**
   * Returns the provider's current model version identifier for caching
   * and audit purposes. Must be stable for a given deployment
   * (e.g. "claude-3-5-haiku-20241022").
   */
  getModelVersion(): string;

  /**
   * Returns the provider's configuration key (matches
   * workspace_ai_settings.provider_key), e.g. "anthropic", "mock".
   * Used by ProviderFactory smoke tests to confirm the active adapter.
   */
  getProviderKey(): string;
}
