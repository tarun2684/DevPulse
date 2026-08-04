-- insert_invoice.sql
-- Inserts a new invoice row from a Stripe invoice.paid webhook.
-- ON CONFLICT DO NOTHING — invoice.paid replays are safe; idempotency is
-- enforced at the stripe_webhook_events layer before this call.
INSERT INTO invoices (
  workspace_id,
  stripe_invoice_id,
  amount_cents,
  currency,
  status,
  hosted_invoice_url,
  pdf_url,
  issued_at,
  paid_at
)
VALUES (
  $1::uuid,   -- workspace_id
  $2::text,   -- stripe_invoice_id
  $3::bigint, -- amount_cents
  $4::text,   -- currency
  $5::text,   -- status
  $6::text,   -- hosted_invoice_url (nullable)
  $7::text,   -- pdf_url (nullable)
  $8::timestamptz, -- issued_at
  $9::timestamptz  -- paid_at (nullable)
)
ON CONFLICT (stripe_invoice_id) DO NOTHING
RETURNING
  id,
  workspace_id,
  stripe_invoice_id,
  amount_cents,
  currency,
  status,
  hosted_invoice_url,
  pdf_url,
  issued_at,
  paid_at,
  created_at;
