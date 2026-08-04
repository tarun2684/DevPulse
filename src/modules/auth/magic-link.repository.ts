/**
 * MagicLinkRepository — raw SQL CRUD for the magic_links table.
 *
 * Token storage (Rules §11.3.4):
 *   Raw 32-byte token → base64url for the email link.
 *   SHA-256 hex stored in magic_links.token_hash — raw token never persisted.
 *
 * link_type = 'login' for all rows created by this module (migration 0073).
 */

import crypto                    from 'node:crypto';
import type { DatabaseClient }   from '../../shared/db/types.js';
import type { UserId }           from '../../shared/types/branded.js';

/** TTL for magic link tokens (PRD §14.1). */
export const MAGIC_LINK_TTL_MS = 15 * 60 * 1000; // 15 minutes

export interface MagicLinkRow {
  id:         string;
  user_id:    string;
  token_hash: string;
  expires_at: Date;
  used_at:    Date | null;
  link_type:  string;
  created_at: Date;
}

export class MagicLinkRepository {
  constructor(private readonly db: DatabaseClient) {}

  /**
   * Inserts a new magic link row and returns the RAW token (for emailing).
   * The raw token must never be stored or logged.
   */
  async insert(
    userId: UserId,
    tx: DatabaseClient,
  ): Promise<{ rawToken: string; expiresAt: Date }> {
    const rawToken  = crypto.randomBytes(32).toString('base64url');
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const expiresAt = new Date(Date.now() + MAGIC_LINK_TTL_MS);

    await tx.query(
      `INSERT INTO magic_links (user_id, token_hash, expires_at, link_type)
       VALUES ($1::uuid, $2::text, $3::timestamptz, 'login')`,
      [userId, tokenHash, expiresAt],
    );

    return { rawToken, expiresAt };
  }

  /**
   * Looks up a magic link by SHA-256 hash of the raw token.
   * Returns null when not found (caller treats as MAGIC_LINK_INVALID).
   */
  async findByHash(
    rawToken: string,
    client: DatabaseClient = this.db,
  ): Promise<MagicLinkRow | null> {
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const { rows } = await client.query<MagicLinkRow>(
      `SELECT id, user_id, token_hash, expires_at, used_at, link_type, created_at
       FROM magic_links
       WHERE token_hash = $1::text
         AND link_type  = 'login'`,
      [tokenHash],
    );
    return rows[0] ?? null;
  }

  /**
   * Marks a magic link as used.
   * Returns false if the row was already consumed (race condition guard).
   */
  async markUsed(id: string, tx: DatabaseClient): Promise<boolean> {
    const { rows } = await tx.query<{ id: string }>(
      `UPDATE magic_links
       SET used_at = now()
       WHERE id      = $1::uuid
         AND used_at IS NULL
       RETURNING id`,
      [id],
    );
    return (rows.length ?? 0) > 0;
  }

  /** SHA-256 helper — same algorithm as insert() and findByHash(). */
  static hashToken(rawToken: string): string {
    return crypto.createHash('sha256').update(rawToken).digest('hex');
  }
}
