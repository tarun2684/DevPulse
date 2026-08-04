/**
 * Password hashing and validation utilities (PRD §14.2, Rules §11.3).
 *
 * Algorithm: Argon2id — the current OWASP-recommended choice for password
 * hashing.  Parameters meet the Rules §11.3.1 minimums:
 *   memoryCost  ≥ 64 MB  (64 × 1024 = 65 536 KiB)
 *   parallelism ≥ 1
 *   timeCost    tuned for ~250 ms on production hardware (start at 3, measure)
 *
 * Password policy (Rules §11.3.2):
 *   - Minimum 8 characters
 *   - At least 1 uppercase letter (A–Z)
 *   - At least 1 digit (0–9)
 *   - At least 1 special character (anything that is not A–Z, a–z, 0–9)
 *
 * History enforcement (Rules §11.3.2):
 *   The last 5 stored hashes MUST be checked before accepting a new password.
 *   The service fetches the last 10 (buffer against concurrent writes) and
 *   calls `isPreviouslyUsed` on each.
 */

import argon2 from 'argon2';

// ---------------------------------------------------------------------------
// Argon2id parameters
// ---------------------------------------------------------------------------

const ARGON2_CONFIG: argon2.Options & { raw: false } = {
  type:        argon2.argon2id,
  memoryCost:  65_536,  // 64 MiB
  parallelism: 1,
  timeCost:    3,       // tune upward on production hardware until ~250 ms
  raw:         false,   // return encoded string, not raw Buffer
};

/**
 * Hashes a plain-text password using Argon2id.
 * The result is a self-describing encoded string that includes the salt,
 * parameters, and hash — safe to store directly in users.password_hash.
 *
 * @example
 * const hash = await hashPassword('MyS3cure!Pass');
 * // → '$argon2id$v=19$m=65536,t=3,p=1$...'
 */
export async function hashPassword(plaintext: string): Promise<string> {
  return argon2.hash(plaintext, ARGON2_CONFIG);
}

/**
 * Verifies a plain-text password against a stored Argon2id hash.
 * Returns false (not throws) on mismatch — callers decide the error.
 */
export async function verifyPassword(
  storedHash: string,
  plaintext:  string,
): Promise<boolean> {
  try {
    return await argon2.verify(storedHash, plaintext);
  } catch {
    return false;
  }
}

/**
 * Returns true if `plaintext` matches any hash in `recentHashes`.
 * Used to enforce the last-5-reuse rule (Rules §11.3.2).
 *
 * The caller passes the last 10 rows from password_history; this function
 * checks all of them (Argon2 is intentionally slow, so this runs sequentially
 * to avoid excessive memory pressure from parallel verify calls).
 *
 * @example
 * const hashes = await passwordHistoryRepo.fetchLast10(userId);
 * if (await isPreviouslyUsed(hashes.map(h => h.hash), newPassword)) {
 *   throw new AppError('PASSWORD_REUSE_DENIED');
 * }
 */
export async function isPreviouslyUsed(
  recentHashes: string[],
  plaintext:    string,
): Promise<boolean> {
  // Check only the most recent 5 (the rule is "last 5")
  const toCheck = recentHashes.slice(0, 5);
  for (const hash of toCheck) {
    if (await verifyPassword(hash, plaintext)) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Password policy validation
// ---------------------------------------------------------------------------

/**
 * Validates a password candidate against the DevPulse password policy.
 * Returns a list of violated rules (empty array = valid).
 *
 * @example
 * const violations = validatePasswordPolicy('weakpass');
 * // → ['Must contain at least 1 uppercase letter', ...]
 */
export function validatePasswordPolicy(password: string): string[] {
  const violations: string[] = [];

  if (password.length < 8) {
    violations.push('min_length');
  }
  if (!/[A-Z]/.test(password)) {
    violations.push('uppercase');
  }
  if (!/[0-9]/.test(password)) {
    violations.push('digit');
  }
  if (!/[^A-Za-z0-9]/.test(password)) {
    violations.push('special');
  }

  return violations;
}

/**
 * Returns true when `password` passes all policy rules.
 * Convenience wrapper around `validatePasswordPolicy`.
 */
export function isValidPassword(password: string): boolean {
  return validatePasswordPolicy(password).length === 0;
}
