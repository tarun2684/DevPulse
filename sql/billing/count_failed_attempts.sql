-- count_failed_attempts.sql
-- Returns the count of failed payment attempts for a workspace so the next
-- insert can set attempt_number = count + 1.
-- Called inside the invoice.payment_failed webhook handler before inserting
-- the new payment_attempts row.
SELECT COUNT(*)::int AS failed_count
FROM payment_attempts
WHERE
  workspace_id = $1::uuid
  AND outcome   = 'failed';
