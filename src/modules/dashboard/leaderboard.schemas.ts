/**
 * leaderboard.schemas.ts
 * PRD §7.6 — Leaderboard: Zod schemas, TypeScript interfaces.
 *
 * CRITICAL DESIGN RULE (PRD §7.6, Rules §4.10.2):
 *   The leaderboard is a CARD VIEW WITH BADGES — never a ranked list.
 *   - No `position` or `rank` field anywhere in this file.
 *   - Cards are returned as an unordered array.
 *   - The backend computes a score for badge thresholds but does NOT transmit
 *     a sortable position that the frontend could use to render a ranked list.
 *
 * Consent rule: only developers with `individual_consent` AND `metrics_consent = true`
 * appear. All other consent states contribute to `count_excluded_by_consent` and
 * are entirely absent from the `cards` array (not redacted — absent).
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// Query schema
// ---------------------------------------------------------------------------

/** ISO date string (YYYY-MM-DD) */
const IsoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD format');

/**
 * Query params for GET /workspaces/:workspaceId/dashboard/leaderboard
 *
 * @example
 * { from: "2026-06-01", to: "2026-06-18" }
 */
export const LeaderboardQuerySchema = z
  .object({
    from: IsoDate,
    to:   IsoDate,
  })
  .refine(
    (d) => d.to >= d.from,
    { message: 'to must be on or after from', path: ['to'] },
  )
  .refine(
    (d) => {
      const msPerDay = 86_400_000;
      const days = (new Date(d.to).getTime() - new Date(d.from).getTime()) / msPerDay;
      return days <= 365;
    },
    { message: 'Date range must not exceed 365 days', path: ['to'] },
  );

export type LeaderboardQuery = z.infer<typeof LeaderboardQuerySchema>;

// ---------------------------------------------------------------------------
// Score bands — closed set
// ---------------------------------------------------------------------------

/**
 * Four score bands derived from the weekly CCS average.
 *
 *   excellent  ≥ 80
 *   good       60–79
 *   steady     40–59
 *   building   < 40 (or fewer than 3 active days — surface card without score)
 */
export type ScoreBand = 'excellent' | 'good' | 'steady' | 'building';

export function computeScoreBand(score: number | null): ScoreBand {
  if (score === null || score < 40)  return 'building';
  if (score < 60)                    return 'steady';
  if (score < 80)                    return 'good';
  return 'excellent';
}

// ---------------------------------------------------------------------------
// Achievement badge identifiers — closed set
// ---------------------------------------------------------------------------

/**
 * Badge identifiers the frontend maps to icons/copy.
 *
 *   streak_champion   — 5+ consecutive active days in range
 *   review_champion   — review_participation sub-score ≥ 80
 *   quality_writer    — message_quality sub-score ≥ 80
 *   consistent        — consistency sub-score ≥ 80
 *   deep_diver        — depth sub-score ≥ 80
 *   breadth_builder   — spread sub-score ≥ 80
 */
export type AchievementBadge =
  | 'streak_champion'
  | 'review_champion'
  | 'quality_writer'
  | 'consistent'
  | 'deep_diver'
  | 'breadth_builder';

// ---------------------------------------------------------------------------
// Trend direction
// ---------------------------------------------------------------------------

export type TrendDirection = 'up' | 'down' | 'flat';

function trendFromDelta(delta: number | null): TrendDirection {
  if (delta === null || Math.abs(delta) < 1) return 'flat';
  return delta > 0 ? 'up' : 'down';
}

// ---------------------------------------------------------------------------
// Card type
// ---------------------------------------------------------------------------

/**
 * One leaderboard card.
 *
 * NOTICE: There is intentionally no `position`, `rank`, or `order` field.
 * The frontend renders these as cards — not as a ranked list.
 * PRD §7.6: "Displayed as card view with badges — NOT a ranked list."
 * Rules §4.10.2: "Building a leaderboard as a ranked list is an anti-pattern."
 *
 * @example
 * {
 *   membership_id: "mid-001",
 *   developer_name: "Priya Shah",
 *   score_band: "excellent",
 *   score_value: 87.4,
 *   trend_direction: "up",
 *   achievement_badges: ["consistent", "review_champion"],
 *   top_three_badge: true
 * }
 */
export interface LeaderboardCard {
  membership_id:      string;
  developer_name:     string;
  /** Band label derived from score_value; null when score_value is null. */
  score_band:         ScoreBand;
  /** Weekly CCS average for the period; null when fewer than 3 active days. */
  score_value:        number | null;
  trend_direction:    TrendDirection;
  achievement_badges: AchievementBadge[];
  /**
   * TRUE for the three cards with the highest score_value (or null/false
   * for all others). Null when fewer than 3 eligible cards exist.
   * This flag lets the frontend decorate three cards — it carries no
   * ordinal meaning.
   */
  top_three_badge:    boolean;
}

// ---------------------------------------------------------------------------
// Response envelope
// ---------------------------------------------------------------------------

/**
 * Full leaderboard response.
 *
 * `cards` is an UNORDERED array. The server does not guarantee or promise
 * any ordering — consumers must not assume the first card is "the best."
 *
 * @example
 * {
 *   workspace_id: "ws-001",
 *   from: "2026-06-01",
 *   to: "2026-06-18",
 *   cards: [...],
 *   count_excluded_by_consent: 3
 * }
 */
export interface LeaderboardResponse {
  workspace_id:               string;
  from:                       string;
  to:                         string;
  /** Unordered card objects. Do not rank by array position. */
  cards:                      LeaderboardCard[];
  /**
   * Count of workspace members whose consent state prevented them from
   * appearing on the leaderboard. Surfaced so the UI can render an
   * explanation ("X team members not shown — they haven't granted consent").
   */
  count_excluded_by_consent:  number;
}

// ---------------------------------------------------------------------------
// Internal helper: build achievement badges from sub-scores
// ---------------------------------------------------------------------------

export function computeAchievementBadges(
  consistency:          number | null,
  depth:                number | null,
  message_quality:      number | null,
  review_participation: number | null,
  spread:               number | null,
  active_days:          number,
): AchievementBadge[] {
  const badges: AchievementBadge[] = [];
  if (active_days >= 5)                        badges.push('streak_champion');
  if (review_participation !== null && review_participation >= 80) badges.push('review_champion');
  if (message_quality      !== null && message_quality      >= 80) badges.push('quality_writer');
  if (consistency          !== null && consistency          >= 80) badges.push('consistent');
  if (depth                !== null && depth                >= 80) badges.push('deep_diver');
  if (spread               !== null && spread               >= 80) badges.push('breadth_builder');
  return badges;
}

// ---------------------------------------------------------------------------
// Internal helper: mark top-three cards
// (only the flag is set — no rank is emitted)
// ---------------------------------------------------------------------------

/**
 * Takes a mutable cards array sorted descending by score_value
 * (nulls last), marks the first three as top_three_badge=true, then
 * SHUFFLES the array so no ordinal information leaks to the client.
 */
export function markTopThreeAndShuffle(cards: LeaderboardCard[]): LeaderboardCard[] {
  // Sort descending by score to find the top three — temporary, internal only
  const sorted = [...cards].sort((a, b) => {
    if (a.score_value === null && b.score_value === null) return 0;
    if (a.score_value === null) return 1;
    if (b.score_value === null) return -1;
    return b.score_value - a.score_value;
  });

  const topThreeMids = new Set(
    sorted
      .filter((c) => c.score_value !== null)
      .slice(0, 3)
      .map((c) => c.membership_id),
  );

  // Apply the flag
  const tagged = cards.map((c) => ({
    ...c,
    top_three_badge: topThreeMids.has(c.membership_id),
  }));

  // Fisher-Yates shuffle — destroy rank information before returning
  for (let i = tagged.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [tagged[i]!, tagged[j]!] = [tagged[j]!, tagged[i]!];
  }

  return tagged;
}

export { trendFromDelta };
