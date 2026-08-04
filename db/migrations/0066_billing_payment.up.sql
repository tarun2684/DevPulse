-- Migration 0066: Module 12.4 Payment — invoices, payment_attempts, stripe_webhook_events
-- Adds the three tables required for Stripe Checkout + webhook idempotency + invoice history.
-- workspace_billing (0065) already holds the subscription state; this migration adds
-- the event-ledger and invoice-cache tables alongside it.
--
-- Rules §5.6.1: UUID PKs via gen_random_uuid().
-- Rules §5.6.3: all timestamps TIMESTAMPTZ.
-- Rules §5.6.4: money stored as BIGINT cents.
-- Rules §5.6.5: status columns use TEXT + CHECK (no Postgres ENUM — painful to alter).
-- Rules §5.5.1: every query pattern has a matching index in this migration.

-- ---------------------------------------------------------------------------
-- 1. invoices
--    Local cache of Stripe invoice objects. Populated by invoice.paid webhook.
--    The canonical record is always in Stripe; this table enables the paginated
--    GET /invoices endpoint without hitting the Stripe API per request.
-- ---------------------------------------------------------------------------

CREATE TABLE invoices (
  id                  UUID        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  workspace_id        UUID        NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  stripe_invoice_id   TEXT        NOT NULL,
  amount_cents        BIGINT      NOT NULL,
  currency            TEXT        NOT NULL DEFAULT 'usd',
  status              TEXT        NOT NULL
    CHECK (status IN ('draft','open','paid','uncollectible','void')),
  hosted_invoice_url  TEXT,
  pdf_url             TEXT,
  issued_at           TIMESTAMPTZ NOT NULL,
  paid_at             TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT invoices_stripe_invoice_id_unique UNIQUE (stripe_invoice_id)
);

-- Paginated invoice list ordered newest-first (PRD §13.1, endpoint spec).
CREATE INDEX invoices_workspace_issued_at_idx
  ON invoices (workspace_id, issued_at DESC);

-- ---------------------------------------------------------------------------
-- 2. payment_attempts
--    One row per invoice.payment_failed or invoice.paid webhook event.
--    Lets the billing UI show "attempt 2 of 3" and the retry countdown.
--    stripe_event_id is UNIQUE so webhook replays never produce duplicate rows.
-- ---------------------------------------------------------------------------

CREATE TABLE payment_attempts (
  id              UUID        NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  workspace_id    UUID        NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  stripe_event_id TEXT        NOT NULL,
  attempt_number  SMALLINT    NOT NULL CHECK (attempt_number >= 1),
  outcome         TEXT        NOT NULL CHECK (outcome IN ('success','failed','requires_action')),
  error_message   TEXT,
  attempted_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT payment_attempts_stripe_event_id_unique UNIQUE (stripe_event_id)
);

-- Most-recent attempts per workspace (subscription dashboard lookup).
CREATE INDEX payment_attempts_workspace_attempted_at_idx
  ON payment_attempts (workspace_id, attempted_at DESC);

-- ---------------------------------------------------------------------------
-- 3. stripe_webhook_events
--    Idempotency table — the FIRST thing every webhook handler does is attempt
--    an INSERT with ON CONFLICT DO NOTHING. If a conflict occurs, the event is
--    a Stripe replay and the handler returns 200 immediately without further
--    processing (Rules §8.5.2). Only after successful business processing is
--    processed_at stamped; errors are stored in the error column so Stripe's
--    retry mechanism re-delivers on 5xx.
--
--    BIGSERIAL PK — this is a high-volume append-only event log (§5.6.1 exception).
-- ---------------------------------------------------------------------------

CREATE TABLE stripe_webhook_events (
  id              BIGSERIAL   NOT NULL PRIMARY KEY,
  stripe_event_id TEXT        NOT NULL,
  event_type      TEXT        NOT NULL,
  received_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at    TIMESTAMPTZ,
  error           TEXT,
  CONSTRAINT stripe_webhook_events_stripe_event_id_unique UNIQUE (stripe_event_id)
);

-- Fast idempotency lookup and ops monitoring (unprocessed events query).
CREATE INDEX stripe_webhook_events_received_at_idx
  ON stripe_webhook_events (received_at DESC);
CREATE INDEX stripe_webhook_events_unprocessed_idx
  ON stripe_webhook_events (received_at DESC)
  WHERE processed_at IS NULL AND error IS NULL;
