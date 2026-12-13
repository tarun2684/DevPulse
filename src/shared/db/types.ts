/**
 * Core database client and transaction types.
 * These interfaces are intentionally minimal — they describe only what
 * DevPulse's repositories need.  The concrete implementation (postgres.js,
 * node-postgres, etc.) is wired up in the app bootstrap and injected.
 *
 * Rules §5 — raw SQL only; no ORM.
 * Rules §5.4.1 — atomic write sequences use withTransaction(fn).
 */

/**
 * A database client that can execute parameterised SQL.
 * Both the connection pool and an in-transaction client satisfy this
 * interface, so repositories accept either without knowing which they got.
 */
export interface DatabaseClient {
  query<T = Record<string, unknown>>(
    sql:    string,
    params?: unknown[],
  ): Promise<{ rows: T[]; rowCount?: number | null }>;
}

/**
 * Wraps a function in a database transaction.
 * The function receives the transaction client; all queries on that client
 * share the same atomic unit of work.
 *
 * Rules §5.4.1: use withTransaction(fn) for all atomic write sequences.
 * Rules §5.4.3: never perform external I/O (HTTP, LLM calls) inside a
 *               transaction — commit first, then call.
 *
 * @example
 * const result = await withTransaction(async (tx) => {
 *   await repo.insert(data, tx);
 *   await auditRepo.insert(event, tx);  // same atomic unit
 *   return result;
 * });
 */
export interface DatabaseTransactionOptions {
  isolationLevel?: 'READ COMMITTED' | 'REPEATABLE READ' | 'SERIALIZABLE';
}

export type DatabaseTransaction = <T>(
  fn: (tx: DatabaseClient) => Promise<T>,
  options?: DatabaseTransactionOptions,
) => Promise<T>;
