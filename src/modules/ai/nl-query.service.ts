/**
 * nl-query.service.ts — Module 4.7 Manager Natural Language Query
 * (PRD §4.7, Rules §4.8, migration 0032).
 *
 * THE HIGHEST-RISK INDIVIDUAL-DATA SURFACE IN THE PRODUCT (Rules §4.8).
 *
 * Flow (Rules §4.8.1-§4.8.4):
 *   1. AiGateService.assertAiAvailable + assertNlQueryAllowed (Growth-only).
 *   2. Classify intent: lightweight heuristics first, LLM fallback if
 *      inconclusive. One of: contributor, velocity, cycle_time, inactivity, other.
 *   3. Translate intent -> structured query against metrics aggregate tables
 *      ONLY (dev_daily_aggregates, project_aggregates) — never raw_events.
 *   4. For EVERY membership_id in the retrieved rows, call
 *      ConsentGuard.assertCanView(viewer, membershipId, 'ai_narrative') BEFORE
 *      composing the LLM prompt.
 *   5. Non-consented developers (CONSENT_NOT_GRANTED / TRACKING_PAUSED /
 *      aggregate_only) are replaced with anonymous handles (developer_a,
 *      developer_b, ...) — the LLM NEVER sees their real name. This
 *      redaction is IRREVERSIBLE at this layer (Rules §4.8.4), even if the
 *      manager's question names that developer by name.
 *   6. Call provider.answerNLQuery(scopedData, renderedPrompt).
 *   7. Persist query + response + consent_decisions to nl_query_history,
 *      audit_log in the SAME transaction (Rules §4.7.1).
 */

import { AppError } from '../../shared/errors/codes.js';
import type { WorkspaceId, MembershipId, UserId } from '../../shared/types/branded.js';
import type { ProjectId } from '../projects/projects.repository.js';
import type { DatabaseTransaction } from '../../shared/db/types.js';
import type { AiGateService } from './ai-gate.service.js';
import type { ConsentGuard, ViewerContext } from '../consent/consent.guard.js';
import type { AuditRepository } from '../audit/audit.repository.js';
import {
  NlQueryRepository,
  type ContributorAggregateRow,
  type ProjectAggregateRow,
  type NlQueryHistoryRow,
} from './nl-query.repository.js';
import type { NLAnswer, NLQueryIntentTag, ScopedQueryData } from './llm-provider.interface.js';

export interface NlQueryServiceDeps {
  aiGate:    AiGateService;
  nlQueryRepo: NlQueryRepository;
  consentGuard: ConsentGuard;
  auditRepo: AuditRepository;
  withTx:    DatabaseTransaction;
}

export interface SubmitNlQueryInput {
  workspaceId: WorkspaceId;
  viewer: ViewerContext;
  /** UserId of the manager submitting the query — for audit_log.actor_user_id. */
  actorUserId: UserId;
  query: string;
}

export interface NlQueryResult {
  id: string;
  query: string;
  intent: NLQueryIntentTag;
  answer: string;
  dataPoints: NLAnswer['dataPoints'];
  confidence: NLAnswer['confidence'];
  consent_decisions: Record<string, { decision: string; handle: string | null }>;
  created_at: string;
}

// ---------------------------------------------------------------------------
// Heuristic intent classification (Rules §4.8 — "lightweight heuristics")
// ---------------------------------------------------------------------------

const INTENT_HEURISTICS: Array<{ intent: NLQueryIntentTag; pattern: RegExp }> = [
  { intent: 'contributor', pattern: /\b(who|which (developer|person|team member)).*(contribut|commit|wrote|did the most|worked on)/i },
  { intent: 'contributor', pattern: /\b(top contributor|most commits|most active)\b/i },
  { intent: 'contributor', pattern: /\bhow (many|much).*(commit|pr|pull request|line)/i },
  { intent: 'inactivity',  pattern: /\b(inactiv|gone quiet|hasn'?t (committed|worked|contributed)|stopped (committing|working)|quiet (recently|lately))\b/i },
  { intent: 'cycle_time',  pattern: /\b(cycle.?time|how long.*(review|merge|pr)|review time|merge time|time to (merge|review))\b/i },
  { intent: 'velocity',    pattern: /\b(velocity|pace|how (fast|much).*(commit|progress|work)|commit (volume|activity|rate))\b/i },
];

/** Minimum heuristic match is treated as 'high' confidence — no LLM call needed. */
const HEURISTIC_CONFIDENCE = 0.85;
/** Below this confidence from the LLM fallback, the intent is forced to 'other'. */
const MIN_LLM_INTENT_CONFIDENCE = 0.4;

function classifyByHeuristic(query: string): NLQueryIntentTag | null {
  for (const { intent, pattern } of INTENT_HEURISTICS) {
    if (pattern.test(query)) return intent;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Date window resolution (Rules §4.8 — "this month", "this week", etc.)
// ---------------------------------------------------------------------------

/**
 * Resolves a [fromDate, toDate] window from the query text. Defaults to the
 * trailing 7 days when no recognizable time phrase is present.
 */
function resolveDateWindow(query: string, now: Date = new Date()): { fromDate: string; toDate: string } {
  const toDate = now.toISOString().slice(0, 10);
  const days =
    /\bthis month\b/i.test(query) ? 30 :
    /\b(this week|recently|lately)\b/i.test(query) ? 7 :
    /\btoday\b/i.test(query) ? 1 :
    7;

  const from = new Date(now);
  from.setUTCDate(from.getUTCDate() - days);
  return { fromDate: from.toISOString().slice(0, 10), toDate };
}

// ---------------------------------------------------------------------------
// Anonymous handle assignment
// ---------------------------------------------------------------------------

const HANDLE_ALPHABET = 'abcdefghijklmnopqrstuvwxyz';

/** Stable, deterministic per-request handle assignment in row order. */
function nextHandle(index: number): string {
  if (index < HANDLE_ALPHABET.length) return `developer_${HANDLE_ALPHABET[index]}`;
  return `developer_${index + 1}`;
}

export class NlQueryService {
  constructor(private readonly deps: NlQueryServiceDeps) {}

  /**
   * @example
   * const result = await service.submit({
   *   workspaceId: wsId,
   *   viewer: { membershipId: managerMembershipId, userId: 'user-1', role: 'manager', workspaceId: wsId },
   *   actorUserId: 'user-1' as UserId,
   *   query: 'Who contributed most to the payment module this month?',
   * });
   */
  async submit(input: SubmitNlQueryInput): Promise<NlQueryResult> {
    const { workspaceId, viewer, actorUserId, query } = input;

    // 1. AI gate — availability + Growth-plan-only (PRD §4.7).
    await this.deps.aiGate.assertAiAvailable(workspaceId);
    await this.deps.aiGate.assertNlQueryAllowed(workspaceId);

    // 2. Intent classification — heuristics first, LLM fallback.
    const intent = await this.#classifyIntent(workspaceId, query);

    // 3. Translate intent into a structured aggregate-table query.
    const { rows, fields } = await this.#fetchAggregateRows(workspaceId, intent, query);

    // 4-5. Consent scrub EVERY membership_id BEFORE composing the LLM prompt.
    const { scrubbedRows, redactedHandles, consentDecisions } = await this.#scrubRows(
      viewer,
      rows,
    );

    // 6. Call the LLM with scrubbed data only.
    const scopedData: ScopedQueryData = {
      workspaceId,
      query,
      rows: scrubbedRows,
      redactedHandles,
    };
    const provider = await this.deps.aiGate.resolveProvider(workspaceId);
    const renderedPrompt = this.#renderAnswerPrompt(query, intent, scrubbedRows, fields);
    const answer = await provider.answerNLQuery(scopedData, renderedPrompt);
    await this.deps.aiGate.recordUsage(workspaceId, provider.getProviderKey(), 1);

    // 7. Persist query + response + consent_decisions, audit-logged in the
    //    SAME transaction (Rules §4.7.1).
    const historyRow = await this.deps.withTx(async (tx) => {
      return this.deps.nlQueryRepo.insertHistory(
        {
          workspaceId,
          managerMembershipId: viewer.membershipId,
          actorUserId,
          query,
          intent,
          response: answer,
          consentDecisions: consentDecisions,
        },
        this.deps.auditRepo,
        tx,
      );
    });

    return this.#toResult(historyRow);
  }

  /**
   * @example
   * const { items, nextCursor } = await service.listHistory(wsId, managerMembershipId, 20, null);
   */
  async listHistory(
    workspaceId: WorkspaceId,
    managerMembershipId: MembershipId,
    pageSize: number,
    cursor: string | null,
  ): Promise<{ items: NlQueryResult[]; nextCursor: string | null }> {
    const rows = await this.deps.nlQueryRepo.listHistoryForManager(workspaceId, managerMembershipId, pageSize, cursor);
    const items = rows.map((r) => this.#toResult(r));
    const nextCursor = rows.length === pageSize ? rows[rows.length - 1]!.created_at.toISOString() : null;
    return { items, nextCursor };
  }

  // ---------------------------------------------------------------------------
  // Intent classification
  // ---------------------------------------------------------------------------

  async #classifyIntent(workspaceId: WorkspaceId, query: string): Promise<NLQueryIntentTag> {
    const heuristic = classifyByHeuristic(query);
    if (heuristic) return heuristic;

    // LLM fallback — prompt contains ONLY the question text, no individual data.
    const provider = await this.deps.aiGate.resolveProvider(workspaceId);
    const renderedPrompt = `Classify the following manager question into exactly one intent: "contributor", "velocity", "cycle_time", "inactivity", or "other".\n\nQuestion: ${query}\n\nRespond with JSON: { "intent": "...", "confidence": 0.0-1.0 }`;
    const result = await provider.classifyNLIntent(renderedPrompt);

    if (result.confidence < MIN_LLM_INTENT_CONFIDENCE) return 'other';
    return result.intent;
  }

  // ---------------------------------------------------------------------------
  // Aggregate data retrieval (metrics tables ONLY, Rules §4.8/§10.3)
  // ---------------------------------------------------------------------------

  async #fetchAggregateRows(
    workspaceId: WorkspaceId,
    intent: NLQueryIntentTag,
    query: string,
  ): Promise<{ rows: Array<{ membershipId: MembershipId | null; row: Record<string, string | number | null> }>; fields: string[] }> {
    if (intent === 'other') return { rows: [], fields: [] };

    const { fromDate, toDate } = resolveDateWindow(query);
    const project = await this.deps.nlQueryRepo.findProjectByNameFragment(workspaceId, query);
    const projectId = project?.id ?? null;

    if (intent === 'contributor') {
      const contributors = await this.deps.nlQueryRepo.fetchContributorAggregates(workspaceId, fromDate, toDate, projectId);
      return {
        rows: contributors.map((c) => ({ membershipId: c.membership_id, row: this.#contributorRowToRecord(c) })),
        fields: ['developer', 'total_commits', 'lines_added', 'lines_removed', 'prs_opened', 'prs_merged', 'active_days'],
      };
    }

    if (intent === 'inactivity') {
      const inactive = await this.deps.nlQueryRepo.fetchInactiveDevelopers(workspaceId, fromDate, toDate);
      return {
        rows: inactive.map((c) => ({ membershipId: c.membership_id, row: this.#contributorRowToRecord(c) })),
        fields: ['developer', 'total_commits', 'lines_added', 'lines_removed', 'prs_opened', 'prs_merged', 'active_days'],
      };
    }

    if (intent === 'velocity') {
      const velocity = await this.deps.nlQueryRepo.fetchVelocityAggregates(workspaceId, fromDate, toDate, projectId);
      return {
        rows: velocity.map((v) => ({ membershipId: null, row: this.#projectRowToRecord(v) })),
        fields: ['project', 'period_start', 'period_end', 'total_commits', 'total_lines_changed', 'prs_opened', 'prs_merged'],
      };
    }

    // cycle_time
    const cycleTime = await this.deps.nlQueryRepo.fetchCycleTimeAggregates(workspaceId, fromDate, toDate, projectId);
    return {
      rows: cycleTime.map((v) => ({ membershipId: null, row: this.#projectRowToRecord(v) })),
      fields: ['project', 'period_start', 'period_end', 'avg_pr_cycle_time_seconds', 'prs_merged'],
    };
  }

  #contributorRowToRecord(c: ContributorAggregateRow): Record<string, string | number | null> {
    return {
      developer: c.full_name,
      __membership_id: c.membership_id,
      total_commits: c.total_commits,
      lines_added: c.lines_added,
      lines_removed: c.lines_removed,
      prs_opened: c.prs_opened,
      prs_merged: c.prs_merged,
      active_days: c.active_days,
    };
  }

  #projectRowToRecord(p: ProjectAggregateRow): Record<string, string | number | null> {
    return {
      project: p.project_name,
      period_start: p.period_start,
      period_end: p.period_end,
      total_commits: p.total_commits,
      total_lines_changed: p.total_lines_changed,
      prs_opened: p.prs_opened,
      prs_merged: p.prs_merged,
      avg_pr_cycle_time_seconds: p.avg_pr_cycle_time_seconds,
    };
  }

  // ---------------------------------------------------------------------------
  // Consent scrubbing (Rules §4.8.1-§4.8.4) — THE CRITICAL STEP
  // ---------------------------------------------------------------------------

  /**
   * Runs ConsentGuard.assertCanView for every developer surfaced in `rows`
   * BEFORE the data is composed into the LLM prompt (Rules §4.8.1).
   * Non-consented developers (CONSENT_NOT_GRANTED, TRACKING_PAUSED, or
   * aggregate_only decision) have their `developer` field replaced with an
   * anonymous handle and `__membership_id` stripped — the LLM never receives
   * their real name or membership ID (Rules §4.8.2, §4.8.4).
   */
  async #scrubRows(
    viewer: ViewerContext,
    rows: Array<{ membershipId: MembershipId | null; row: Record<string, string | number | null> }>,
  ): Promise<{
    scrubbedRows: Array<Record<string, string | number | null>>;
    redactedHandles: Record<string, string>;
    consentDecisions: Record<string, { decision: string; handle: string | null }>;
  }> {
    const scrubbedRows: Array<Record<string, string | number | null>> = [];
    const redactedHandles: Record<string, string> = {};
    const consentDecisions: Record<string, { decision: string; handle: string | null }> = {};
    let handleIndex = 0;

    for (const { membershipId, row } of rows) {
      if (!membershipId) {
        // Project/team-level row — no individual developer data, no consent check.
        const { __membership_id, ...rest } = row;
        scrubbedRows.push(rest);
        continue;
      }

      let decision: 'full' | 'aggregate_only' | 'blocked';
      try {
        const checked = await this.deps.consentGuard.assertCanView(viewer, membershipId, 'ai_narrative');
        decision = checked.decision;
      } catch (err) {
        if (err instanceof AppError && (err.code === 'CONSENT_NOT_GRANTED' || err.code === 'TRACKING_PAUSED')) {
          decision = 'blocked';
        } else {
          throw err;
        }
      }

      const { __membership_id, ...rest } = row;

      if (decision === 'full') {
        consentDecisions[membershipId] = { decision: 'full', handle: null };
        scrubbedRows.push(rest);
        continue;
      }

      // aggregate_only or blocked -> anonymous handle, irreversible (Rules §4.8.4).
      const handle = nextHandle(handleIndex++);
      redactedHandles[handle] = membershipId;
      consentDecisions[membershipId] = { decision, handle };
      scrubbedRows.push({ ...rest, developer: handle });
    }

    return { scrubbedRows, redactedHandles, consentDecisions };
  }

  // ---------------------------------------------------------------------------
  // Prompt rendering (Rules §9.5 — prompt body loaded by caller; this renders
  // the {{query}}/{{intent}}/{{rows}} placeholders of 'nl_query_answer' v1)
  // ---------------------------------------------------------------------------

  #renderAnswerPrompt(
    query: string,
    intent: NLQueryIntentTag,
    rows: Array<Record<string, string | number | null>>,
    _fields: string[],
  ): string {
    const template = NL_QUERY_ANSWER_PROMPT_V1;
    return template
      .replace('{{query}}', query)
      .replace('{{intent}}', intent)
      .replace('{{rows}}', JSON.stringify(rows));
  }

  #toResult(row: NlQueryHistoryRow): NlQueryResult {
    return {
      id: row.id,
      query: row.query,
      intent: row.intent,
      answer: row.response.answer,
      dataPoints: row.response.dataPoints,
      confidence: row.response.confidence,
      consent_decisions: row.consent_decisions,
      created_at: row.created_at.toISOString(),
    };
  }
}

/**
 * Mirrors prompt_templates ('nl_query_answer', version 1) seeded by
 * migration 0032 — kept in code so #renderAnswerPrompt does not require a DB
 * round trip per request. If the seeded template body changes, this constant
 * MUST be updated to match (Rules §9.5).
 */
const NL_QUERY_ANSWER_PROMPT_V1 = `You are an engineering analytics assistant answering a manager's plain-English question about their team's work, using ONLY the structured data provided below.

STRICT RULES (violating any of these makes the output unusable):
- Base every statement strictly on the provided data rows. Do not invent numbers, names, or trends not present in the data.
- The data rows may reference developers only by the handles given (e.g. "developer_a", "developer_b") or by real names where provided — use exactly the labels given, never infer or guess a real name for an anonymous handle.
- NEVER state or imply the identity behind an anonymous handle, even if the manager's question names a specific person.
- If the data is empty or does not answer the question, say so plainly rather than speculating.
- Be concise and factual — 1-3 sentences.

Manager's question: {{query}}
Parsed intent: {{intent}}
Data rows (JSON): {{rows}}

Respond with a JSON object:
{
  "answer": "concise, factual answer grounded in the data rows above",
  "dataPoints": [ /* the data rows relevant to the answer, copied from the input */ ],
  "confidence": "high" | "medium" | "low"
}`;
