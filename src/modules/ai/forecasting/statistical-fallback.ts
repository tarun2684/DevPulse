/**
 * statistical-fallback.ts — Deterministic forecast signals (PRD §4.6, Rules
 * §9.11 extended).
 *
 * When the AI provider is unavailable (AiGateService.assertAiAvailable
 * throws AI_DISABLED), forecasting MUST still produce a result rather than
 * skipping — per the task spec, "the system always produces a forecast
 * result." These functions compute the same three forecast kinds from
 * simple linear regression / trend-counting over the aggregate series,
 * with no LLM call.
 *
 * Confidence is capped at 'medium' for statistical-only results — without
 * the LLM's qualitative read, a purely numeric trend should never be
 * presented as 'high' confidence (Rules §9.9).
 */

import type { ConfidenceLevel, Forecast, PaceAssessment } from '../llm-provider.interface.js';

const MAX_STATISTICAL_CONFIDENCE: ConfidenceLevel = 'medium';

/**
 * Ordinary least squares slope and R² for a series of (index, value) points.
 * Returns slope = 0 and r2 = 0 for fewer than 2 points or zero-variance x.
 */
export function linearRegressionTrend(values: number[]): { slope: number; r2: number } {
  const n = values.length;
  if (n < 2) return { slope: 0, r2: 0 };

  const xs = values.map((_, i) => i);
  const xMean = xs.reduce((a, b) => a + b, 0) / n;
  const yMean = values.reduce((a, b) => a + b, 0) / n;

  let ssXY = 0;
  let ssXX = 0;
  let ssYY = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i]! - xMean;
    const dy = values[i]! - yMean;
    ssXY += dx * dy;
    ssXX += dx * dx;
    ssYY += dy * dy;
  }

  if (ssXX === 0) return { slope: 0, r2: 0 };
  const slope = ssXY / ssXX;
  const r2 = ssYY === 0 ? 0 : (ssXY * ssXY) / (ssXX * ssYY);

  return { slope, r2 };
}

/** Confidence from regression fit: stronger/cleaner trend with more points -> higher (capped at 'medium'). */
function confidenceFromFit(n: number, r2: number): ConfidenceLevel {
  if (n >= 4 && r2 >= 0.5) return MAX_STATISTICAL_CONFIDENCE;
  return 'low';
}

/**
 * Statistical fallback for the 'pace' forecast — linear regression on
 * weekly commit velocity (PRD §4.6).
 *
 * @example
 * const forecast = assessPaceStatistically({
 *   workspaceId: 'ws-uuid', projectId: 'proj-uuid', projectName: 'Atlas',
 *   weeklyVelocity: [...], weeklyPrFlow: [],
 * });
 */
export function assessPaceStatistically(ctx: {
  workspaceId: string;
  projectId: string;
  projectName: string;
  weeklyVelocity: Array<{ weekStart: string; commits: number }>;
}): Forecast {
  const commits = ctx.weeklyVelocity.map((w) => w.commits);
  const { slope, r2 } = linearRegressionTrend(commits);

  // Slope threshold relative to mean to avoid flagging noise as a trend.
  const mean = commits.length > 0 ? commits.reduce((a, b) => a + b, 0) / commits.length : 0;
  const relativeSlope = mean > 0 ? slope / mean : 0;

  let paceAssessment: PaceAssessment;
  if (relativeSlope > 0.05) paceAssessment = 'accelerating';
  else if (relativeSlope < -0.05) paceAssessment = 'declining';
  else paceAssessment = 'sustainable';

  return {
    kind: 'pace',
    subjectType: 'project',
    subjectId: ctx.projectId,
    paceAssessment,
    summary: `${ctx.projectName} velocity is ${paceAssessment} based on a linear trend over the last ${commits.length} week(s) (statistical fallback).`,
    confidence: confidenceFromFit(commits.length, r2),
  };
}

/**
 * Statistical fallback for the 'inactivity' forecast — flags 2+ consecutive
 * weeks of declining commit counts for one developer (PRD §4.6).
 *
 * @example
 * const forecast = assessInactivityStatistically({
 *   workspaceId: 'ws-uuid', membershipId: 'mem-uuid', subjectLabel: 'a team member',
 *   weeklyCommits: [{ weekStart: '2026-05-18', commits: 10 }, { weekStart: '2026-05-25', commits: 6 }, { weekStart: '2026-06-01', commits: 2 }],
 * });
 */
export function assessInactivityStatistically(ctx: {
  workspaceId: string;
  membershipId: string;
  subjectLabel: string;
  weeklyCommits: Array<{ weekStart: string; commits: number }>;
}): Forecast {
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
      ? `${ctx.subjectLabel}'s weekly commit activity has declined for ${consecutiveDecliningWeeks} consecutive week(s) (statistical fallback).`
      : `${ctx.subjectLabel}'s weekly commit activity shows no sustained decline (statistical fallback).`,
    confidence: counts.length >= 4 && hasInactivityRisk ? MAX_STATISTICAL_CONFIDENCE : 'low',
  };
}

/**
 * Statistical fallback for the 'pr_backlog' forecast — flags 3+ consecutive
 * weeks where the open PR rate exceeds the merge rate for a project
 * (PRD §4.6).
 *
 * @example
 * const forecast = assessPrBacklogStatistically({
 *   workspaceId: 'ws-uuid', projectId: 'proj-uuid', projectName: 'Atlas',
 *   weeklyPrFlow: [{ weekStart: '2026-05-18', opened: 8, merged: 5 }, { weekStart: '2026-05-25', opened: 9, merged: 6 }, { weekStart: '2026-06-01', opened: 10, merged: 4 }],
 * });
 */
export function assessPrBacklogStatistically(ctx: {
  workspaceId: string;
  projectId: string;
  projectName: string;
  weeklyPrFlow: Array<{ weekStart: string; opened: number; merged: number }>;
}): Forecast {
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
      ? `${ctx.projectName} has had more PRs opened than merged for ${consecutiveWeeks} consecutive week(s) (statistical fallback).`
      : `${ctx.projectName}'s PR open/merge rate shows no sustained backlog growth (statistical fallback).`,
    confidence: ctx.weeklyPrFlow.length >= 4 && hasGrowingBacklog ? MAX_STATISTICAL_CONFIDENCE : 'low',
  };
}
