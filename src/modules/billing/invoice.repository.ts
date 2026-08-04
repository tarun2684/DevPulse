/**
 * invoice.repository.ts — DB access for the invoices and payment_attempts
 * tables (Module 12.4). No business logic; only DB↔domain mapping (Rules §7.8).
 *
 * Rules §5.1: all SQL in sql/billing/*.sql files.
 * Rules §5.6.3: timestamps are TIMESTAMPTZ.
 * Rules §5.6.4: money stored as BIGINT cents — never float.
 */

import { readFileSync }    from 'node:fs';
import { join, dirname }   from 'node:path';
import { fileURLToPath }   from 'node:url';
import type { DatabaseClient } from '../../shared/db/types.js';
import type { WorkspaceId }    from '../../shared/types/branded.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const sqlDir    = join(__dirname, '../../../sql/billing');

function sql(file: string): string {
  return readFileSync(join(sqlDir, file), 'utf-8');
}

const Q = {
  insertInvoice:           sql('insert_invoice.sql'),
  listInvoices:            sql('list_invoices.sql'),
  insertPaymentAttempt:    sql('insert_payment_attempt.sql'),
  countFailedAttempts:     sql('count_failed_attempts.sql'),
};

// ---------------------------------------------------------------------------
// Row types
// ---------------------------------------------------------------------------

export interface InvoiceRow {
  id:                 string;
  workspace_id:       WorkspaceId;
  stripe_invoice_id:  string;
  amount_cents:       bigint;
  currency:           string;
  status:             'draft' | 'open' | 'paid' | 'uncollectible' | 'void';
  hosted_invoice_url: string | null;
  pdf_url:            string | null;
  issued_at:          Date;
  paid_at:            Date | null;
  created_at:         Date;
}

export interface PaymentAttemptRow {
  id:              string;
  workspace_id:    WorkspaceId;
  stripe_event_id: string;
  attempt_number:  number;
  outcome:         'success' | 'failed' | 'requires_action';
  error_message:   string | null;
  attempted_at:    Date;
}

export interface InsertInvoiceInput {
  workspaceId:       WorkspaceId;
  stripeInvoiceId:   string;
  amountCents:       bigint;
  currency:          string;
  status:            InvoiceRow['status'];
  hostedInvoiceUrl:  string | null;
  pdfUrl:            string | null;
  issuedAt:          Date;
  paidAt:            Date | null;
}

export interface InsertPaymentAttemptInput {
  workspaceId:    WorkspaceId;
  stripeEventId:  string;
  attemptNumber:  number;
  outcome:        PaymentAttemptRow['outcome'];
  errorMessage:   string | null;
  attemptedAt:    Date;
}

// ---------------------------------------------------------------------------
// Repository
// ---------------------------------------------------------------------------

export class InvoiceRepository {
  constructor(private readonly db: DatabaseClient) {}

  /**
   * Inserts an invoice row from a Stripe invoice.paid webhook.
   * ON CONFLICT DO NOTHING — replays are safe.
   * Returns the inserted row, or null if it was a duplicate (replay).
   *
   * @example
   * const inv = await invoiceRepo.insert({
   *   workspaceId, stripeInvoiceId: 'in_xxx',
   *   amountCents: 5900n, currency: 'usd', status: 'paid',
   *   hostedInvoiceUrl: 'https://invoice.stripe.com/...',
   *   pdfUrl: null, issuedAt: new Date(), paidAt: new Date(),
   * }, tx);
   */
  async insert(
    input:  InsertInvoiceInput,
    client: DatabaseClient = this.db,
  ): Promise<InvoiceRow | null> {
    const { rows } = await client.query<InvoiceRow>(Q.insertInvoice, [
      input.workspaceId,
      input.stripeInvoiceId,
      input.amountCents,
      input.currency,
      input.status,
      input.hostedInvoiceUrl,
      input.pdfUrl,
      input.issuedAt,
      input.paidAt,
    ]);
    return rows[0] ?? null;
  }

  /**
   * Cursor-paginated list of invoices for GET /invoices.
   * Cursor is the issued_at ISO string of the last item seen.
   * Max page size capped server-side at 100 (Rules §5.3.3).
   *
   * @example
   * const page = await invoiceRepo.list(workspaceId, null, 25);
   * const next = await invoiceRepo.list(workspaceId, page[24]?.issued_at.toISOString() ?? null, 25);
   */
  async list(
    workspaceId: WorkspaceId,
    cursor:      Date | null,
    limit:       number,
  ): Promise<InvoiceRow[]> {
    const { rows } = await this.db.query<InvoiceRow>(Q.listInvoices, [
      workspaceId,
      cursor,
      Math.min(limit, 100),
    ]);
    return rows;
  }

  /**
   * Returns the count of failed payment attempts for a workspace.
   * Used to compute attempt_number for the next payment_attempts insert.
   *
   * @example
   * const count = await invoiceRepo.countFailedAttempts(workspaceId, tx);
   * // attempt_number = count + 1
   */
  async countFailedAttempts(
    workspaceId: WorkspaceId,
    client:      DatabaseClient = this.db,
  ): Promise<number> {
    const { rows } = await client.query<{ failed_count: number }>(
      Q.countFailedAttempts, [workspaceId],
    );
    return rows[0]?.failed_count ?? 0;
  }

  /**
   * Records a single payment attempt outcome.
   * ON CONFLICT DO NOTHING on stripe_event_id — replays are safe.
   * Returns the inserted row, or null if duplicate.
   *
   * @example
   * await invoiceRepo.insertPaymentAttempt({
   *   workspaceId, stripeEventId: 'evt_xxx',
   *   attemptNumber: 1, outcome: 'failed',
   *   errorMessage: 'Insufficient funds', attemptedAt: new Date(),
   * }, tx);
   */
  async insertPaymentAttempt(
    input:  InsertPaymentAttemptInput,
    client: DatabaseClient = this.db,
  ): Promise<PaymentAttemptRow | null> {
    const { rows } = await client.query<PaymentAttemptRow>(Q.insertPaymentAttempt, [
      input.workspaceId,
      input.stripeEventId,
      input.attemptNumber,
      input.outcome,
      input.errorMessage,
      input.attemptedAt,
    ]);
    return rows[0] ?? null;
  }
}
