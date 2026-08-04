/**
 * tone-guardrail.ts — Module 4.2 tone/quality check for AI-generated insights.
 *
 * Runs on every insight body produced by an LLMProvider before persistence
 * (Rules §9.6/§9.7 — never punitive, never ranks individuals, no personality
 * judgments). Two layers:
 *
 *   1. Regex bank — catches obvious punitive/ranking/judgment language.
 *   2. Lightweight heuristic classifier — flags second-person accusatory
 *      framing ("you always", "you never", "you failed to") and superlative
 *      ranking language ("best", "worst", "compared to others").
 *
 * On failure, the caller (DailyInsightsService) regenerates with a stricter
 * prompt up to 2 retries, then drops the insight (PRD §4.2 explicit rule).
 */

const PUNITIVE_PATTERNS: RegExp[] = [
  /\b(lazy|sloppy|incompetent|disorganized|unmotivated|careless|slacking|underperform\w*)\b/i,
  /\b(worst|best)\s+(developer|performer|contributor|teammate)\b/i,
  /\b(compared to (other|the rest)|ranked? (above|below|higher|lower) (than )?(other|the team))\b/i,
  /\byou (always|never|constantly|repeatedly) (fail|forget|ignore|refuse)\b/i,
  /\b(should be (fired|replaced|let go)|put on a pip|performance improvement plan)\b/i,
  /\b(falling behind everyone|behind the rest of the team|less productive than)\b/i,
  // Singles out an individual within a team-level (load_imbalance) insight —
  // PRD §4.5 requires load imbalance to be framed as a team observation only.
  /\b(one|a single|a lone)\s+(developer|engineer|person|team member|contributor|individual)\s+(?:is|has been|seems to be)?\s*(doing|carrying|handling|responsible for|shouldering)\s+(most|all|nearly all|the bulk)\s+of\s+the\s+work\b/i,
  /\b(one|a single|a lone)\s+(developer|engineer|person|team member|contributor)\s+is\s+responsible\s+for\b/i,
];

const ACCUSATORY_SECOND_PERSON = /\byou (always|never) /i;

const RANKING_LANGUAGE = /\b(top|bottom)\s+(performer|contributor|developer)|outperform|underperform/i;

export interface ToneGuardrailResult {
  passed: boolean;
  /** Reason for failure, used to log/select the stricter retry prompt. */
  failureReason?: string;
}

/**
 * @example
 * const result = passesToneGuardrail("You've kept a steady commit rhythm this week.");
 * // => { passed: true }
 *
 * @example
 * const result = passesToneGuardrail("You are the worst performer on the team.");
 * // => { passed: false, failureReason: 'punitive_or_ranking_language' }
 */
export function passesToneGuardrail(body: string): ToneGuardrailResult {
  for (const pattern of PUNITIVE_PATTERNS) {
    if (pattern.test(body)) {
      return { passed: false, failureReason: 'punitive_or_ranking_language' };
    }
  }

  if (ACCUSATORY_SECOND_PERSON.test(body)) {
    return { passed: false, failureReason: 'accusatory_framing' };
  }

  if (RANKING_LANGUAGE.test(body)) {
    return { passed: false, failureReason: 'ranking_language' };
  }

  return { passed: true };
}
