/**
 * Zod schemas for Module 4.7 Manager NL Query (PRD §4.7, migration 0032).
 *
 * POST /workspaces/:wsId/nl-query is the highest-risk individual-data
 * surface in the product (Rules §4.8) — manager-only, Growth-plan-only,
 * strictly rate-limited (10/min, 50/day per manager membership).
 *
 * Response shapes mirror nl_query_history columns: `intent`, `response`
 * (NLAnswer), and `consent_decisions` (audit trail of per-developer
 * redaction). Non-consented developers NEVER appear by name anywhere in the
 * response — only as anonymous handles (developer_a, developer_b, ...).
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

export const NLQueryIntentSchema   = z.enum(['contributor', 'velocity', 'cycle_time', 'inactivity', 'other']);
export const ConsentDecisionSchema = z.enum(['full', 'aggregate_only', 'blocked']);
export const ConfidenceLevelSchema = z.enum(['high', 'medium', 'low']);

// ---------------------------------------------------------------------------
// POST /workspaces/:wsId/nl-query — request
// ---------------------------------------------------------------------------

/**
 * @example
 * {
 *   "query": "Who contributed most to the payment module this month?"
 * }
 *
 * @example
 * {
 *   "query": "Has anyone gone quiet recently?"
 * }
 */
export const SubmitNlQueryBodySchema = z.object({
  /** The manager's plain-English question, verbatim. 1-500 chars. */
  query: z.string().trim().min(1).max(500),
});

export type SubmitNlQueryBody = z.infer<typeof SubmitNlQueryBodySchema>;

// ---------------------------------------------------------------------------
// POST /workspaces/:wsId/nl-query — response
// ---------------------------------------------------------------------------

/**
 * One entry in `consent_decisions` — per-developer redaction record
 * (Rules §4.8.3). `handle` is non-null only when `decision` is
 * 'aggregate_only' or 'blocked'.
 *
 * @example consented developer — shown by real name, no handle assigned
 * { "decision": "full", "handle": null }
 *
 * @example non-consented developer — redacted to an anonymous handle
 * { "decision": "aggregate_only", "handle": "developer_a" }
 */
export const ConsentDecisionEntrySchema = z.object({
  decision: ConsentDecisionSchema,
  handle:   z.string().nullable(),
});

/**
 * @example contributor query, mixed consent
 * {
 *   "id": "a1b2c3d4-...",
 *   "query": "Who contributed most to the payment module this month?",
 *   "intent": "contributor",
 *   "answer": "developer_a led commit activity in the Payment Service this month with 42 commits, followed by Priya Shah with 31 commits.",
 *   "dataPoints": [
 *     { "developer": "developer_a", "total_commits": 42, "lines_added": 1820, "lines_removed": 410, "prs_merged": 6 },
 *     { "developer": "Priya Shah", "total_commits": 31, "lines_added": 1190, "lines_removed": 260, "prs_merged": 4 }
 *   ],
 *   "confidence": "high",
 *   "consent_decisions": {
 *     "8f3e2a10-...": { "decision": "aggregate_only", "handle": "developer_a" },
 *     "1a2b3c4d-...": { "decision": "full", "handle": null }
 *   },
 *   "created_at": "2026-06-13T09:00:00.000Z"
 * }
 *
 * @example query naming a non-consented developer — redaction is irreversible (Rules §4.8.4)
 * {
 *   "id": "b2c3d4e5-...",
 *   "query": "How many commits did Alex Chen make this week?",
 *   "intent": "contributor",
 *   "answer": "developer_b made 12 commits this week.",
 *   "dataPoints": [
 *     { "developer": "developer_b", "total_commits": 12, "lines_added": 305, "lines_removed": 90, "prs_merged": 1 }
 *   ],
 *   "confidence": "high",
 *   "consent_decisions": {
 *     "9c8b7a6d-...": { "decision": "aggregate_only", "handle": "developer_b" }
 *   },
 *   "created_at": "2026-06-13T09:05:00.000Z"
 * }
 *
 * @example 'other' intent — no structured data to answer the question
 * {
 *   "id": "c3d4e5f6-...",
 *   "query": "What's the weather like today?",
 *   "intent": "other",
 *   "answer": "This question isn't something I can answer from DevPulse's engineering metrics.",
 *   "dataPoints": [],
 *   "confidence": "low",
 *   "consent_decisions": {},
 *   "created_at": "2026-06-13T09:10:00.000Z"
 * }
 */
export const NlQueryResponseSchema = z.object({
  id:    z.string().uuid(),
  query: z.string(),
  intent: NLQueryIntentSchema,
  /** Conversational answer. Never names a redacted (non-consented) developer. */
  answer: z.string(),
  /** Underlying data points the answer was derived from — manager can drill in. */
  dataPoints: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.null()]))),
  confidence: ConfidenceLevelSchema,
  /** Audit trail of consent decisions applied per developer surfaced, keyed by membership_id. */
  consent_decisions: z.record(z.string(), ConsentDecisionEntrySchema),
  created_at: z.string().datetime(),
});

export type NlQueryResponse = z.infer<typeof NlQueryResponseSchema>;

// ---------------------------------------------------------------------------
// GET /workspaces/:wsId/nl-query/history — query
// ---------------------------------------------------------------------------

/**
 * @example
 * GET /api/v1/workspaces/ws-uuid/nl-query/history?page_size=20
 */
export const ListNlQueryHistoryQuerySchema = z.object({
  page_size: z.coerce.number().int().min(1).max(100).default(20),
  cursor:    z.string().datetime().optional(),
});

export type ListNlQueryHistoryQuery = z.infer<typeof ListNlQueryHistoryQuerySchema>;

// ---------------------------------------------------------------------------
// GET /workspaces/:wsId/nl-query/history — response
// ---------------------------------------------------------------------------

/**
 * @example
 * {
 *   "items": [
 *     {
 *       "id": "a1b2c3d4-...",
 *       "query": "Who contributed most to the payment module this month?",
 *       "intent": "contributor",
 *       "answer": "developer_a led commit activity in the Payment Service this month with 42 commits.",
 *       "dataPoints": [ { "developer": "developer_a", "total_commits": 42 } ],
 *       "confidence": "high",
 *       "consent_decisions": { "8f3e2a10-...": { "decision": "aggregate_only", "handle": "developer_a" } },
 *       "created_at": "2026-06-13T09:00:00.000Z"
 *     }
 *   ],
 *   "next_cursor": "2026-06-13T09:00:00.000Z"
 * }
 *
 * @example empty history
 * { "items": [], "next_cursor": null }
 */
export const NlQueryHistoryListResponseSchema = z.object({
  items: z.array(NlQueryResponseSchema),
  next_cursor: z.string().datetime().nullable(),
});

export type NlQueryHistoryListResponse = z.infer<typeof NlQueryHistoryListResponseSchema>;
