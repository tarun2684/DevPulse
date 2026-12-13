/**
 * mock.provider.ts — Deterministic in-memory adapter for the LLMProvider
 * interface (Rules §9.4).
 *
 * Used by:
 *   - The CI provider-swap smoke test, which sets
 *     workspace_ai_settings.provider_key = 'mock' and asserts that every
 *     feature module exercises the same code path regardless of which
 *     adapter is active.
 *   - Local development / unit tests, where no real API key is available.
 *
 * Responses are deterministic functions of the input so tests can assert on
 * exact output without network calls or fixtures.
 */

import type {
  CommitClassification,
  MessageQualityAssessment,
  LLMProvider,
  DeveloperInsightContext,
  ProjectInsightContext,
  TeamInsightContext,
  NarrativeContext,
  NarrativeResult,
  SkillProfileContext,
  SkillDimension,
  ProjectForecastContext,
  DeveloperForecastContext,
  Forecast,
  ScopedQueryData,
  NLAnswer,
  NLIntentClassification,
  GoalEncouragementContext,
  GoalEncouragement,
  Insight,
  IntentTag,
} from '../llm-provider.interface.js';

/** Active days in the window for the "recognition" developer insight category (PRD §4.3). */
const MIN_ACTIVE_DAYS_FOR_RECOGNITION = 5;
/** Minimum point drop in message_quality sub-score to trigger "commit_quality" (PRD §4.3). */
const MESSAGE_QUALITY_DECLINE_THRESHOLD = 10;
/** Minimum PRs authored with zero reviews to trigger "collaboration" (PRD §4.3). */
const COLLABORATION_MIN_PRS = 2;

const INTENT_KEYWORDS: Array<{ tag: IntentTag; pattern: RegExp }> = [
  { tag: 'bugfix', pattern: /\b(fix|bug|hotfix|patch)\b/i },
  { tag: 'feature', pattern: /\b(feat|add|implement|introduce)\b/i },
  { tag: 'refactor', pattern: /\b(refactor|cleanup|restructure)\b/i },
  { tag: 'test', pattern: /\b(test|spec)\b/i },
  { tag: 'docs', pattern: /\b(docs?|readme|comment)\b/i },
];

export class MockProvider implements LLMProvider {
  getModelVersion(): string {
    return 'mock-1.0';
  }

  getProviderKey(): string {
    return 'mock';
  }

  async classifyCommit(renderedPrompt: string): Promise<CommitClassification> {
    const match = INTENT_KEYWORDS.find((k) => k.pattern.test(renderedPrompt));
    return {
      tag: match?.tag ?? 'chore',
      confidence: match ? 0.9 : 0.5,
    };
  }

  async assessMessageQuality(renderedPrompt: string): Promise<MessageQualityAssessment> {
    const length = renderedPrompt.length;
    const score = Math.max(0, Math.min(100, Math.round((length % 100) / 100 * 70) + 20));
    return { score, confidence: 0.7 };
  }

  async generateDeveloperInsight(ctx: DeveloperInsightContext): Promise<Insight[]> {
    const lastDay = ctx.dailyAggregates.at(-1);
    if (!lastDay) return [];

    const insights: Insight[] = [];
    const periodStart = ctx.dailyAggregates[0]?.date ?? lastDay.date;

    // recognition: steady contribution across active days.
    const activeDays = ctx.dailyAggregates.filter((d) => d.commits > 0).length;
    if (activeDays >= MIN_ACTIVE_DAYS_FOR_RECOGNITION) {
      insights.push({
        type: 'recognition',
        severity: 'info',
        body: `${ctx.developerLabel} stayed active with commits on ${activeDays} of the last ${ctx.dailyAggregates.length} days.`,
        confidence: 'high',
        sourceDataRef: {
          metricKey: 'recognition',
          periodStart,
          periodEnd: lastDay.date,
          value: { activeDays, windowDays: ctx.dailyAggregates.length },
        },
      });
    }

    // pattern: late-night / weekend commit share — gentle nudge, not a flag.
    if (ctx.lateNightWeekendStats) {
      const { lateNightCommits, weekendCommits, totalCommits, periodStart: ps, periodEnd: pe } = ctx.lateNightWeekendStats;
      insights.push({
        type: 'suggestion',
        severity: 'info',
        body: `${ctx.developerLabel} has logged ${lateNightCommits + weekendCommits} of ${totalCommits} commits during late-night or weekend hours this period — worth a check-in on workload and pace.`,
        confidence: 'medium',
        sourceDataRef: {
          metricKey: 'pattern',
          periodStart: ps,
          periodEnd: pe,
          value: { lateNightCommits, weekendCommits, totalCommits },
        },
      });
    }

    // commit_quality: week-over-week decline in the message_quality sub-score.
    const scored = ctx.commitContextScoreTrend.filter((r) => r.messageQuality != null);
    if (scored.length >= 2) {
      const first = scored[0]!;
      const last = scored.at(-1)!;
      const delta = last.messageQuality! - first.messageQuality!;
      if (delta < -MESSAGE_QUALITY_DECLINE_THRESHOLD) {
        insights.push({
          type: 'flag',
          severity: 'info',
          body: `${ctx.developerLabel}'s commit message quality score has declined from ${Math.round(first.messageQuality!)} to ${Math.round(last.messageQuality!)} over this period — adding a short note on the "why" in commit messages can help here.`,
          confidence: 'medium',
          sourceDataRef: {
            metricKey: 'commit_quality',
            periodStart: first.date,
            periodEnd: last.date,
            value: { from: first.messageQuality, to: last.messageQuality },
          },
        });
      }
    }

    // collaboration: imbalance between PRs authored and reviewed.
    if (ctx.collaborationStats) {
      const { prsAuthored, prsReviewed, periodStart: ps, periodEnd: pe } = ctx.collaborationStats;
      if (prsAuthored >= COLLABORATION_MIN_PRS && prsReviewed === 0) {
        insights.push({
          type: 'suggestion',
          severity: 'info',
          body: `${ctx.developerLabel} opened ${prsAuthored} pull request(s) this period without logging any reviews — pairing some review time with your own PR work can help spread context across the team.`,
          confidence: 'medium',
          sourceDataRef: {
            metricKey: 'collaboration',
            periodStart: ps,
            periodEnd: pe,
            value: { prsAuthored, prsReviewed },
          },
        });
      }
    }

    // anomaly: 2+ working days inactive after a period of activity.
    if (ctx.inactivityFlag) {
      const { inactiveWorkingDays, lastActiveDate } = ctx.inactivityFlag;
      insights.push({
        type: 'anomaly',
        severity: 'warning',
        body: `${ctx.developerLabel} has been quiet since ${lastActiveDate} (${inactiveWorkingDays} working day(s)) after an active stretch — worth a quick check-in.`,
        confidence: 'medium',
        sourceDataRef: {
          metricKey: 'anomaly',
          periodStart: lastActiveDate,
          periodEnd: lastDay.date,
          value: { inactiveWorkingDays },
        },
      });
    }

    return insights;
  }

  async generateProjectInsight(ctx: ProjectInsightContext): Promise<Insight[]> {
    const lastDay = ctx.dailyAggregates.at(-1);
    if (!lastDay) return [];

    const insights: Insight[] = [];

    // velocity: week-over-week % delta from weeklyAggregates.
    if (ctx.weeklyAggregates.length >= 2) {
      const prev = ctx.weeklyAggregates.at(-2)!;
      const curr = ctx.weeklyAggregates.at(-1)!;
      if (prev.totalCommits > 0 && curr.totalCommits !== prev.totalCommits) {
        const deltaPct = Math.round(((curr.totalCommits - prev.totalCommits) / prev.totalCommits) * 100);
        insights.push({
          type: deltaPct > 0 ? 'recognition' : 'flag',
          severity: 'info',
          body: `Commit activity for ${ctx.projectName} ${deltaPct > 0 ? 'increased' : 'decreased'} by ${Math.abs(deltaPct)}% compared to the prior week.`,
          confidence: 'medium',
          sourceDataRef: {
            metricKey: 'velocity',
            periodStart: prev.weekStart,
            periodEnd: curr.weekEnd,
            value: { deltaPct, fromCommits: prev.totalCommits, toCommits: curr.totalCommits },
          },
        });
      }
    }

    // concentration_risk: pre-resolved, consent-redacted contributor label.
    if (ctx.concentrationRisk) {
      const { contributorLabel, concentrationPct, periodStart, periodEnd } = ctx.concentrationRisk;
      insights.push({
        type: 'flag',
        severity: 'warning',
        body: `Commit activity for ${ctx.projectName} is concentrated, with ${contributorLabel} accounting for ${Math.round(concentrationPct)}% of commits this period.`,
        confidence: 'medium',
        sourceDataRef: {
          metricKey: 'concentration_risk',
          periodStart,
          periodEnd,
          value: { concentrationPct },
        },
      });
    }

    // pr_bottleneck: PRs open beyond threshold with no review activity.
    if (ctx.prBottlenecks.length > 0) {
      const oldest = ctx.prBottlenecks[0]!;
      insights.push({
        type: 'flag',
        severity: 'warning',
        body: `${ctx.projectName} has ${ctx.prBottlenecks.length} pull request(s) open for more than 72 hours with no review activity, the oldest for ${Math.round(oldest.ageHours)} hours.`,
        confidence: 'high',
        sourceDataRef: {
          metricKey: 'pr_bottleneck',
          periodStart: lastDay.date,
          periodEnd: lastDay.date,
          value: { staleCount: ctx.prBottlenecks.length, oldestAgeHours: Math.round(oldest.ageHours), prIds: ctx.prBottlenecks.map((pr) => pr.prId) },
        },
      });
    }

    // momentum: 3+ consecutive weeks of increasing commits.
    if (ctx.weeklyAggregates.length >= 3) {
      const recent = ctx.weeklyAggregates.slice(-3);
      const increasing = recent[1]!.totalCommits > recent[0]!.totalCommits
        && recent[2]!.totalCommits > recent[1]!.totalCommits;
      if (increasing) {
        insights.push({
          type: 'recognition',
          severity: 'info',
          body: `${ctx.projectName} has seen commit volume increase for 3 consecutive weeks.`,
          confidence: 'medium',
          sourceDataRef: {
            metricKey: 'momentum',
            periodStart: recent[0]!.weekStart,
            periodEnd: recent[2]!.weekEnd,
            value: { weeks: 3, commitCounts: recent.map((w) => w.totalCommits) },
          },
        });
      }
    }

    // inactivity: zero commits for the last 3+ days in the window.
    if (ctx.dailyAggregates.length >= 3) {
      const recentDays = ctx.dailyAggregates.slice(-3);
      if (recentDays.every((d) => d.commits === 0)) {
        insights.push({
          type: 'flag',
          severity: 'warning',
          body: `${ctx.projectName} has had no commits for the last ${recentDays.length} days.`,
          confidence: 'high',
          sourceDataRef: {
            metricKey: 'inactivity',
            periodStart: recentDays[0]!.date,
            periodEnd: recentDays.at(-1)!.date,
            value: { inactiveDays: recentDays.length },
          },
        });
      }
    }

    if (insights.length === 0) {
      insights.push({
        type: 'suggestion',
        severity: 'info',
        body: `${ctx.projectName} had ${lastDay.activeContributors} active contributors on ${lastDay.date}.`,
        confidence: 'medium',
        sourceDataRef: {
          metricKey: 'project_daily_aggregates',
          periodStart: ctx.dailyAggregates[0]?.date ?? lastDay.date,
          periodEnd: lastDay.date,
          value: lastDay.activeContributors,
        },
      });
    }

    return insights;
  }

  async generateTeamInsight(ctx: TeamInsightContext): Promise<Insight[]> {
    const lastDay = ctx.dailyAggregates.at(-1);
    if (!lastDay) return [];

    const insights: Insight[] = [
      {
        type: 'flag',
        severity: lastDay.busFactor <= 1 ? 'warning' : 'info',
        body: lastDay.busFactor <= 1
          ? 'Commit activity is concentrated among a small number of contributors this period.'
          : `Team bus factor is ${lastDay.busFactor} as of ${lastDay.date}.`,
        confidence: 'medium',
        sourceDataRef: {
          metricKey: 'load_imbalance',
          periodStart: ctx.dailyAggregates[0]?.date ?? lastDay.date,
          periodEnd: lastDay.date,
          value: lastDay.busFactor,
        },
      },
    ];

    if (ctx.weeklyAggregates.length >= 3) {
      const first = ctx.weeklyAggregates[0]!;
      const last = ctx.weeklyAggregates.at(-1)!;
      if (last.totalCommits !== first.totalCommits) {
        const direction = last.totalCommits > first.totalCommits ? 'increased' : 'decreased';
        insights.push({
          type: direction === 'increased' ? 'recognition' : 'flag',
          severity: 'info',
          body: `Team commit volume has ${direction} from ${first.totalCommits} to ${last.totalCommits} over the last ${ctx.weeklyAggregates.length} weeks.`,
          confidence: 'medium',
          sourceDataRef: {
            metricKey: 'velocity_trend',
            periodStart: first.weekStart,
            periodEnd: last.weekEnd,
            value: { from: first.totalCommits, to: last.totalCommits },
          },
        });
      }
    }

    return insights;
  }

  async generateNarrative(
    _prompt: string,
    _maxTokens: number,
    _temperature?: number,
  ): Promise<string> {
    return 'The team is making progress through collaboration and shared context.';
  }

  async generateWeeklyNarrative(ctx: NarrativeContext): Promise<NarrativeResult> {
    return {
      narrative: `This week you made ${ctx.weekly.commits} commits across ${ctx.weekly.activeDays} active days.`,
      suggestion: ctx.weekly.prsReviewed === 0
        ? 'Consider reviewing a teammate\'s pull request next week.'
        : 'Keep up your review participation.',
      confidence: 'medium',
    };
  }

  async generateGoalEncouragement(ctx: GoalEncouragementContext): Promise<GoalEncouragement> {
    return {
      note: ctx.onTrack
        ? 'You are on track with your goal. Keep up a steady, sustainable pace.'
        : 'Every step counts toward your goal. Keep going at a sustainable pace.',
      confidence: 'high',
    };
  }

  async assessSkillDimensions(ctx: SkillProfileContext): Promise<SkillDimension[]> {
    const total = Object.values(ctx.intentDistribution).reduce((a, b) => a + b, 0) || 1;
    return [
      { name: 'Frontend', score: Math.round((ctx.intentDistribution.feature ?? 0) / total * 100) },
      { name: 'Refactoring', score: Math.round((ctx.intentDistribution.refactor ?? 0) / total * 100) },
      { name: 'Testing', score: Math.round((ctx.intentDistribution.test ?? 0) / total * 100) },
      { name: 'Backend', score: Math.round((ctx.intentDistribution.bugfix ?? 0) / total * 100) },
      { name: 'Documentation', score: Math.round((ctx.intentDistribution.docs ?? 0) / total * 100) },
    ];
  }

  async forecastProjectPace(ctx: ProjectForecastContext): Promise<Forecast> {
    const recent = ctx.weeklyVelocity.slice(-2);
    const trend = recent.length === 2 ? recent[1]!.commits - recent[0]!.commits : 0;
    const paceAssessment = trend > 0 ? 'accelerating' : trend < 0 ? 'declining' : 'sustainable';
    return {
      kind: 'pace',
      subjectType: 'project',
      subjectId: ctx.projectId,
      paceAssessment,
      summary: `${ctx.projectName} velocity is ${paceAssessment} based on the last two weeks.`,
      confidence: recent.length === 2 ? 'medium' : 'low',
    };
  }

  async forecastDeveloperInactivity(ctx: DeveloperForecastContext): Promise<Forecast> {
    const counts = ctx.weeklyCommits.map((w) => w.commits);

    let consecutiveDecliningWeeks = 0;
    for (let i = counts.length - 1; i > 0; i--) {
      if (counts[i]! < counts[i - 1]!) {
        consecutiveDecliningWeeks++;
      } else {
        break;
      }
    }

    const hasInactivityRisk = consecutiveDecliningWeeks >= 2;

    return {
      kind: 'inactivity',
      subjectType: 'developer',
      subjectId: ctx.membershipId,
      inactivity: {
        hasInactivityRisk,
        consecutiveDecliningWeeks,
        subjectLabel: ctx.subjectLabel,
      },
      summary: hasInactivityRisk
        ? `${ctx.subjectLabel}'s weekly commit activity has declined for ${consecutiveDecliningWeeks} consecutive week(s).`
        : `${ctx.subjectLabel}'s weekly commit activity shows no sustained decline.`,
      confidence: counts.length >= 4 && hasInactivityRisk ? 'medium' : 'low',
    };
  }

  async forecastPrBacklog(ctx: ProjectForecastContext): Promise<Forecast> {
    let consecutiveWeeks = 0;
    for (let i = ctx.weeklyPrFlow.length - 1; i >= 0; i--) {
      const week = ctx.weeklyPrFlow[i]!;
      if (week.opened > week.merged) {
        consecutiveWeeks++;
      } else {
        break;
      }
    }

    const hasGrowingBacklog = consecutiveWeeks >= 3;

    return {
      kind: 'pr_backlog',
      subjectType: 'project',
      subjectId: ctx.projectId,
      prBacklog: {
        hasGrowingBacklog,
        consecutiveWeeks,
      },
      summary: hasGrowingBacklog
        ? `${ctx.projectName} has had more PRs opened than merged for ${consecutiveWeeks} consecutive week(s).`
        : `${ctx.projectName}'s PR open/merge rate shows no sustained backlog growth.`,
      confidence: ctx.weeklyPrFlow.length >= 4 && hasGrowingBacklog ? 'medium' : 'low',
    };
  }

  async answerNLQuery(scopedData: ScopedQueryData): Promise<NLAnswer> {
    // Never echo the manager's raw query text — it may name a developer who
    // was redacted from `rows`/`redactedHandles` (Rules §4.8.4). Refer to
    // redacted developers only by their anonymous handle.
    const handles = Object.keys(scopedData.redactedHandles);
    const subject = handles.length > 0 ? handles.join(', ') : 'the requested developer(s)';
    return {
      answer: `Found ${scopedData.rows.length} matching row(s) for ${subject}.`,
      dataPoints: scopedData.rows,
      confidence: 'medium',
    };
  }

  async classifyNLIntent(renderedPrompt: string): Promise<NLIntentClassification> {
    // The rendered prompt's instructional boilerplate echoes every intent
    // name (e.g. "...into exactly one intent: \"contributor\", \"velocity\",
    // ..."), so matching against the full prompt would false-positive on
    // that boilerplate. Match only the manager's question text.
    const questionMatch = /^Question: (.*)$/m.exec(renderedPrompt);
    const question = questionMatch?.[1] ?? renderedPrompt;

    if (/\b(contribut|who.*(most|did))\b/i.test(question)) {
      return { intent: 'contributor', confidence: 0.6 };
    }
    if (/\b(velocity|pace|how (fast|much))\b/i.test(question)) {
      return { intent: 'velocity', confidence: 0.6 };
    }
    if (/\b(cycle.?time|how long|review time|merge time)\b/i.test(question)) {
      return { intent: 'cycle_time', confidence: 0.6 };
    }
    if (/\b(inactiv|hasn'?t (committed|worked)|gone quiet)\b/i.test(question)) {
      return { intent: 'inactivity', confidence: 0.6 };
    }
    return { intent: 'other', confidence: 0.3 };
  }
}
