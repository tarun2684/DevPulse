/**
 * Applies db/migrations/*.up.sql to DATABASE_URL in lexical (sequential)
 * order, tracked in a schema_migrations bookkeeping table so reruns are
 * idempotent. Dev-only tool — not used by the test suite.
 *
 * Usage: npm run db:migrate
 */

import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname }             from 'node:path';
import { fileURLToPath }             from 'node:url';
import pg from 'pg';
import { config as loadEnv } from 'dotenv';

loadEnv({ path: '.env.local' });

const __dirname     = dirname(fileURLToPath(import.meta.url));
const migrationsDir = join(__dirname, '..', 'db', 'migrations');

/**
 * Splits a SQL file into individual statements on top-level semicolons,
 * respecting single-quoted strings ('' escapes) and $tag$ dollar-quoted
 * blocks so semicolons inside them aren't treated as statement separators.
 * Only used for CONCURRENTLY migrations, which must run each statement as
 * its own simple-query call (pg's multi-statement simple query protocol
 * implicitly wraps the whole string in a transaction otherwise).
 */
function splitStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = '';
  let i = 0;
  let inString = false;
  let dollarTag: string | null = null;

  while (i < sql.length) {
    const ch = sql[i];

    if (dollarTag) {
      if (sql.startsWith(dollarTag, i)) {
        current += dollarTag;
        i += dollarTag.length;
        dollarTag = null;
        continue;
      }
      current += ch;
      i += 1;
      continue;
    }

    if (inString) {
      current += ch;
      if (ch === "'") inString = false;
      i += 1;
      continue;
    }

    if (ch === "'") {
      inString = true;
      current += ch;
      i += 1;
      continue;
    }

    if (ch === '-' && sql[i + 1] === '-') {
      const lineEnd = sql.indexOf('\n', i);
      const end = lineEnd === -1 ? sql.length : lineEnd;
      current += sql.slice(i, end);
      i = end;
      continue;
    }

    const dollarMatch = /^\$[a-zA-Z_]*\$/.exec(sql.slice(i));
    if (dollarMatch) {
      dollarTag = dollarMatch[0];
      current += dollarTag;
      i += dollarTag.length;
      continue;
    }

    if (ch === ';') {
      statements.push(current.trim());
      current = '';
      i += 1;
      continue;
    }

    current += ch;
    i += 1;
  }

  if (current.trim()) statements.push(current.trim());
  return statements.filter((s) => s.length > 0);
}

async function main(): Promise<void> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('DATABASE_URL is not set — copy .env.example to .env.local and fill it in.');
  }

  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.up.sql'))
    .sort();

  const pool = new pg.Pool({ connectionString });

  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename    text PRIMARY KEY,
        applied_at  timestamptz NOT NULL DEFAULT now()
      )
    `);

    for (const file of files) {
      const { rows } = await pool.query(
        'SELECT 1 FROM schema_migrations WHERE filename = $1',
        [file],
      );
      if (rows.length > 0) {
        console.log(`skip  ${file} (already applied)`);
        continue;
      }

      const sql = readFileSync(join(migrationsDir, file), 'utf8');
      // CREATE INDEX CONCURRENTLY cannot run inside a transaction block —
      // such migrations are applied without a wrapping BEGIN/COMMIT and are
      // not atomic (matches how they'd run in production).
      const needsNoTransaction = /CONCURRENTLY/i.test(sql);
      const client = await pool.connect();
      try {
        if (needsNoTransaction) {
          for (const statement of splitStatements(sql)) {
            await client.query(statement);
          }
          await client.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [file]);
        } else {
          await client.query('BEGIN');
          await client.query(sql);
          await client.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [file]);
          await client.query('COMMIT');
        }
        console.log(`apply ${file}`);
      } catch (err) {
        if (!needsNoTransaction) {
          await client.query('ROLLBACK');
        }
        throw new Error(`Migration ${file} failed: ${(err as Error).message}`);
      } finally {
        client.release();
      }
    }

    console.log(`Done — ${files.length} migration(s) checked.`);
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
