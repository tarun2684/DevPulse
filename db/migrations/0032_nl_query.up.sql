-- Module 4.7 — Manager Natural Language Query (PRD §4.7, Plan §12.4/§12.5)
--
-- nl_query_history
--   Append-only audit trail of every NL query a manager submits, the final
--   (consent-scrubbed) response, and the consent decisions applied while
--   composing it.
--
--   This is the highest-risk individual-data surface in the product
--   (Rules §4.8). consent_decisions is a JSONB map of
--   membershipId -> { decision, handle } recording, for every developer
--   whose aggregate data was retrieved for this query, whether their real
--   name was shown ("full") or they were redacted to an anonymous handle
--   ("aggregate_only" / "blocked") and which handle (developer_a,
--   developer_b, ...) was assigned. This redaction is irreversible at read
--   time — the LLM never receives a non-consented developer's name
--   (Rules §4.8.2/§4.8.4).
--
--   response stores the full NLAnswer object returned to the manager
--   (answer, dataPoints, confidence) so the history endpoint can replay it
--   without recomputation.
--
--   intent is the parsed intent (heuristics + LLM fallback, Rules §4.8) —
--   one of the closed set used to route the query to the correct aggregate
--   table(s). Never 'raw_events' — NL queries read metrics aggregate tables
--   only (PRD §4.7).
--
--   Audit: every insert into nl_query_history is accompanied by an
--   audit_log row in the same transaction (Rules §4.7.1, §13.8), written by
--   NLQueryService — not by trigger.

CREATE TABLE nl_query_history (
  id                      UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id            UUID        NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,

  -- The manager who submitted the query.
  manager_membership_id   UUID        NOT NULL REFERENCES memberships(id),

  -- Verbatim plain-English question as submitted by the manager.
  query                   TEXT        NOT NULL,

  -- Parsed intent (Rules §4.8) — routes the query to the corresponding
  -- metrics aggregate table(s). 'other' covers queries that don't map to a
  -- structured data query; the LLM answers from the question alone.
  intent                  TEXT        NOT NULL
                          CHECK (intent IN ('contributor', 'velocity', 'cycle_time', 'inactivity', 'other')),

  -- The full NLAnswer returned to the manager: { answer, dataPoints, confidence }.
  response                JSONB       NOT NULL,

  -- Audit trail of consent decisions applied per developer surfaced in the
  -- underlying data, keyed by membership_id:
  --   { "<membershipId>": { "decision": "full"|"aggregate_only"|"blocked", "handle": "developer_a"|null } }
  -- Empty object ({}) when the query returned no individual-developer rows
  -- (e.g. project-level velocity/cycle_time, or intent='other').
  consent_decisions       JSONB       NOT NULL DEFAULT '{}',

  -- Mirrors response.confidence — duplicated as a column for filtering/
  -- reporting without unpacking JSONB.
  confidence              TEXT        NOT NULL
                          CHECK (confidence IN ('high', 'medium', 'low')),

  created_at              TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Supports: "this manager's NL query history, newest first"
-- (GET /workspaces/:wsId/nl-query/history, PRD §4.7/Plan §12.5).
CREATE INDEX nl_query_history_workspace_manager_idx
  ON nl_query_history (workspace_id, manager_membership_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- Seed the NL query answer prompt (v1). prompt_templates table created in
-- migration 0017.
-- ---------------------------------------------------------------------------
INSERT INTO prompt_templates (key, version, body, active) VALUES (
  'nl_query_answer',
  1,
  'You are an engineering analytics assistant answering a manager''s plain-English question about their team''s work, using ONLY the structured data provided below.

STRICT RULES (violating any of these makes the output unusable):
- Base every statement strictly on the provided data rows. Do not invent numbers, names, or trends not present in the data.
- The data rows may reference developers only by the handles given (e.g. "developer_a", "developer_b") or by real names where provided — use exactly the labels given, never infer or guess a real name for an anonymous handle.
- NEVER state or imply the identity behind an anonymous handle, even if the manager''s question names a specific person.
- If the data is empty or does not answer the question, say so plainly rather than speculating.
- Be concise and factual — 1-3 sentences.

Manager''s question: {{query}}
Parsed intent: {{intent}}
Data rows (JSON): {{rows}}

Respond with a JSON object:
{
  "answer": "concise, factual answer grounded in the data rows above",
  "dataPoints": [ /* the data rows relevant to the answer, copied from the input */ ],
  "confidence": "high" | "medium" | "low"
}',
  TRUE
) ON CONFLICT (key, version) DO NOTHING;
