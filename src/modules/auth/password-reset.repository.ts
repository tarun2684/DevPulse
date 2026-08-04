/**
 * PasswordResetRepository — raw SQL CRUD for the password_reset_tokens table.
 *
 * Token storage (Rules §11.3.4):
 *   Raw 32-byte token → base64url for the email link.
 *   SHA-256 hex stored in password_reset_tokens.token_hash — raw never persisted.
 *
 * TTL: 60 minutes (PRD §14.2, Backend Rules §11.3.4).
 */

import crypto                    from 'node:crypto';
import type { DatabaseClient }   from '../../shared/db/types.js';
import type { UserId }           from '../../shared/types/branded.js';

/** TTL for password reset tokens (PRD §14.2). */
export const PASSWORD_RESET_TTL_MS = 60 * 60 * 1000; // 60 minutes

export interface PasswordResetTokenRow {
  id:         string;
  user_id:    string;
  token_hash: string;
  expires_at: Date;
  used_at:    Date | null;
  created_at: Date;
}

export class PasswordResetRepository {
  constructor(private readonly db: DatabaseClient) {}

  /**
   * Inserts a new password reset token row and returns the RAW token (for emailing).
   * The raw token must never be stored or logged.
   */
  async insert(
    userId: UserId,
    tx: DatabaseClient,
  ): Promise<{ rawToken: string; expiresAt: Date }> {
    const rawToken  = crypto.randomBytes(32).toString('base64url');
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const expiresAt = new Date(Date.now() + PASSWORD_RESET_TTL_MS);

    await tx.query(
      `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at)
       VALUES ($1::uuid, $2::text, $3::timestamptz)`,
      [userId, tokenHash, expiresAt],
    );

    return { rawToken, expiresAt };
  }

  /**
   * Looks up a reset token by SHA-256 hash of the raw token.
   * Returns null when not found (caller treats as PASSWORD_RESET_INVALID).
   */
  async findByHash(
    rawToken: string,
    client: DatabaseClient = this.db,
  ): Promise<PasswordResetTokenRow | null> {
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const { rows } = await client.query<PasswordResetTokenRow>(
      `SELECT id, user_id, token_hash, expires_at, used_at, created_at
       FROM password_reset_tokens
       WHERE token_hash = $1::text`,
      [tokenHash],
    );
    return rows[0] ?? null;
  }

  /**
   * Marks a reset token as used.
   * Returns false if the row was already consumed (race condition guard).
   */
  async markUsed(id: string, tx: DatabaseClient): Promise<boolean> {
    const { rows } = await tx.query<{ id: string }>(
      `UPDATE password_reset_tokens
       SET used_at = now()
       WHERE id      = $1::uuid
         AND used_at IS NULL
       RETURNING id`,
      [id],
    );
    return (rows.length ?? 0) > 0;
  }
}
