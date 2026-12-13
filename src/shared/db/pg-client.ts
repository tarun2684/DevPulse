/**
 * Real Postgres wiring for local dev — constructs a pg.Pool and a
 * withTransaction implementation matching the DatabaseClient /
 * DatabaseTransaction interfaces (src/shared/db/types.ts).
 *
 * Not used by tests — vitest exercises repositories against hand-rolled
 * in-memory fakes. This file only runs when src/app.ts boots.
 */

import pg from 'pg';
import type { DatabaseClient, DatabaseTransaction } from './types.js';

export function createPool(connectionString: string): pg.Pool {
  return new pg.Pool({ connectionString });
}

/** pg.Pool.query already satisfies DatabaseClient structurally. */
export function poolAsDatabaseClient(pool: pg.Pool): DatabaseClient {
  return {
    query: async <T = Record<string, unknown>>(sql: string, params?: unknown[]) => {
      const { rows, rowCount } = await pool.query(sql, params as unknown[]);
      return { rows: rows as T[], rowCount };
    },
  };
}

export function makeWithTransaction(pool: pg.Pool): DatabaseTransaction {
  return async (fn, options) => {
    const client = await pool.connect();
    const tx: DatabaseClient = {
      query: async <T = Record<string, unknown>>(sql: string, params?: unknown[]) => {
        const { rows, rowCount } = await client.query(sql, params as unknown[]);
        return { rows: rows as T[], rowCount };
      },
    };
    try {
      const isolationLevel = options?.isolationLevel
        ? ` ISOLATION LEVEL ${options.isolationLevel}`
        : '';
      await client.query(`BEGIN${isolationLevel}`);
      const result = await fn(tx);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  };
}
