-- list_invoices.sql
-- Cursor-paginated invoice list for GET /api/v1/workspaces/:id/invoices.
-- Cursor is the issued_at of the last item seen (ISO string); older items follow.
-- Rules §8.1.4: cursor-based pagination, max 100 per page.
-- Rules §5.3.2: ORDER BY column is hardcoded (not user-supplied).
SELECT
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
  created_at
FROM invoices
WHERE
  workspace_id = $1::uuid
  AND ($2::timestamptz IS NULL OR issued_at < $2::timestamptz)
ORDER BY issued_at DESC
LIMIT LEAST($3::int, 100);
