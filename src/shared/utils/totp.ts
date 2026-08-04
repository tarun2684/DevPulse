/**
 * totp.ts — TOTP (Time-based One-Time Password) utilities for 2FA.
 *
 * PRD §14.3 — Two-Factor Authentication
 * Rules §11.4.1 — TOTP secrets encrypted with a KMS-derived key before storage
 * Rules §11.4.2 — Recovery codes (10) generated at setup, hashed (Argon2id),
 *                  shown once, single-use; use rotates all codes.
 * Rules §11.4.3 — 2FA MUST NOT be disabled in non-local environments.
 *
 * Algorithm details:
 *   - RFC 6238 TOTP with SHA-1 (Google Authenticator / Authy default)
 *   - 6-digit code, 30-second window, ±1 window tolerance (90 s total)
 *   - Secret: 20 random bytes, Base32-encoded (standard for TOTP apps)
 *
 * Recovery code design:
 *   - 10 codes per user, each 10 uppercase alphanum chars (48 bits of entropy)
 *   - Hashed with Argon2id (same params as passwords) — offline brute-force
 *     is expensive even against a leaked DB dump.
 *   - All 10 codes are replaced atomically on each rotation (Rules §11.4.2).
 *
 * Encryption of TOTP secret at rest (Rules §11.4.1):
 *   - The application calls `encryptTotpSecret` / `decryptTotpSecret` which
 *     use AES-256-GCM with a key derived from the workspace KMS master key.
 *   - The encrypted blob is stored in users.totp_secret_enc.
 *   - Key rotation: re-encrypt the stored blob with the new key; the column
 *     stores the key version prefix so decryption knows which key to use.
 *
 * @module shared/utils/totp
 */

import crypto   from 'node:crypto';
import argon2   from 'argon2';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Number of Base32 characters per TOTP secret (20 raw bytes → 32 Base32 chars). */
const SECRET_BYTES    = 20;

/** Length of each recovery code (plain text shown to user). */
const RECOVERY_CODE_LENGTH = 10;

/** Total recovery codes issued per rotation. */
export const RECOVERY_CODE_COUNT = 10;

/** TOTP window tolerance: accept codes from ±1 window (i.e. ±30 s). */
const WINDOW_TOLERANCE = 1;

/** TOTP step in seconds (RFC 6238 default). */
const TOTP_STEP = 30;

/** Argon2id parameters for recovery-code hashing — same as password hashing. */
const ARGON2_RECOVERY: argon2.Options & { raw: false } = {
  type:        argon2.argon2id,
  memoryCost:  65_536,
  parallelism: 1,
  timeCost:    3,
  raw:         false,
};

/** AES-GCM IV size (12 bytes = 96 bits, recommended for GCM). */
const AES_GCM_IV_BYTES = 12;

/** AES-256-GCM auth tag length (bytes). */
const AES_GCM_TAG_BYTES = 16;

/** Version prefix embedded in the encrypted blob for key rotation support. */
const ENC_VERSION = 'v1';

// ---------------------------------------------------------------------------
// Base32 helpers (RFC 4648, no padding, uppercase)
// ---------------------------------------------------------------------------

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Encode(bytes: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return out;
}

function base32Decode(encoded: string): Buffer {
  const cleaned = encoded.toUpperCase().replace(/=+$/, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of cleaned) {
    const idx = BASE32_ALPHABET.indexOf(char);
    if (idx === -1) throw new Error(`Invalid Base32 character: ${char}`);
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

// ---------------------------------------------------------------------------
// TOTP implementation (RFC 6238 / HOTP RFC 4226)
// ---------------------------------------------------------------------------

function hotp(secret: Buffer, counter: bigint): string {
  // HMAC-SHA1(secret, counter as 8-byte big-endian)
  const counterBuf = Buffer.alloc(8);
  // Write BigInt as 8 bytes big-endian
  let c = counter;
  for (let i = 7; i >= 0; i--) {
    counterBuf[i] = Number(c & 0xffn);
    c >>= 8n;
  }
  const hmac   = crypto.createHmac('sha1', secret).update(counterBuf).digest();
  const offset = hmac[19]! & 0x0f;
  const code   = ((hmac[offset]! & 0x7f) << 24)
               | ((hmac[offset + 1]! & 0xff) << 16)
               | ((hmac[offset + 2]! & 0xff) << 8)
               |  (hmac[offset + 3]! & 0xff);
  return String(code % 1_000_000).padStart(6, '0');
}

/**
 * Generates a new TOTP secret (20 random bytes, Base32-encoded).
 * The returned value is stored in the vault (not the DB directly).
 *
 * @example
 * const secret = generateTotpSecret();
 * // → 'JBSWY3DPEHPK3PXP' (example — actual is random)
 */
export function generateTotpSecret(): string {
  return base32Encode(crypto.randomBytes(SECRET_BYTES));
}

/**
 * Builds the `otpauth://` URI for QR code generation (Google Authenticator / Authy).
 *
 * @example
 * const uri = buildTotpUri('alice@acme.com', 'DevPulse', 'JBSWY3DPEHPK3PXP');
 * // → 'otpauth://totp/DevPulse:alice%40acme.com?secret=JBSWY3DPEHPK3PXP&issuer=DevPulse&algorithm=SHA1&digits=6&period=30'
 */
export function buildTotpUri(
  accountName: string,
  issuer:      string,
  secret:      string,
): string {
  const label = encodeURIComponent(`${issuer}:${accountName}`);
  return (
    `otpauth://totp/${label}?` +
    `secret=${secret}&` +
    `issuer=${encodeURIComponent(issuer)}&` +
    `algorithm=SHA1&` +
    `digits=6&` +
    `period=${TOTP_STEP}`
  );
}

/**
 * Verifies a 6-digit TOTP code against the stored Base32 secret.
 * Accepts codes from ±WINDOW_TOLERANCE windows (±30 s by default).
 *
 * Constant-time comparison prevents timing attacks.
 *
 * @example
 * const ok = verifyTotpCode('123456', 'JBSWY3DPEHPK3PXP');
 * if (!ok) throw new AppError('TOTP_INVALID');
 */
export function verifyTotpCode(code: string, secret: string, now: Date = new Date()): boolean {
  if (!/^\d{6}$/.test(code)) return false;
  const secretBuf = base32Decode(secret);
  const counter   = BigInt(Math.floor(now.getTime() / 1_000 / TOTP_STEP));

  for (let delta = -WINDOW_TOLERANCE; delta <= WINDOW_TOLERANCE; delta++) {
    const expected = hotp(secretBuf, counter + BigInt(delta));
    // Constant-time comparison
    if (crypto.timingSafeEqual(Buffer.from(code), Buffer.from(expected))) {
      return true;
    }
  }
  return false;
}

/**
 * Generates the current 6-digit TOTP code for a given Base32 secret.
 * Primarily useful for tests that need to produce a code the way an
 * authenticator app would, without pulling in an external TOTP library.
 *
 * @example
 * const code = generateTotpCode('JBSWY3DPEHPK3PXP');
 * const ok   = verifyTotpCode(code, 'JBSWY3DPEHPK3PXP'); // true
 */
export function generateTotpCode(secret: string, now: Date = new Date()): string {
  const secretBuf = base32Decode(secret);
  const counter   = BigInt(Math.floor(now.getTime() / 1_000 / TOTP_STEP));
  return hotp(secretBuf, counter);
}

// ---------------------------------------------------------------------------
// Recovery codes
// ---------------------------------------------------------------------------

/**
 * Generates RECOVERY_CODE_COUNT plain-text recovery codes (10 × 10 chars).
 * The caller MUST show these to the user ONCE and then hash each one.
 *
 * @example
 * const codes = generateRecoveryCodes();
 * // ['ABCDE12345', 'FGHIJ67890', ...]
 */
export function generateRecoveryCodes(): string[] {
  const charset = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  return Array.from({ length: RECOVERY_CODE_COUNT }, () => {
    const bytes = crypto.randomBytes(RECOVERY_CODE_LENGTH);
    return Array.from(bytes, (b) => charset[b % charset.length]).join('');
  });
}

/**
 * Hashes a single plain-text recovery code with Argon2id.
 * Store the result in totp_recovery_codes.code_hash.
 *
 * @example
 * const hash = await hashRecoveryCode('ABCDE12345');
 */
export async function hashRecoveryCode(plainCode: string): Promise<string> {
  return argon2.hash(plainCode, ARGON2_RECOVERY);
}

/**
 * Verifies a plain-text recovery code against a stored Argon2id hash.
 * Returns false (not throws) on mismatch.
 *
 * @example
 * const ok = await verifyRecoveryCode('ABCDE12345', storedHash);
 */
export async function verifyRecoveryCode(
  plainCode:  string,
  storedHash: string,
): Promise<boolean> {
  try {
    return await argon2.verify(storedHash, plainCode);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// TOTP secret encryption / decryption (Rules §11.4.1)
// ---------------------------------------------------------------------------

/**
 * Encrypts a Base32 TOTP secret with AES-256-GCM using a KMS-derived key.
 *
 * Output format (Base64):
 *   <version>.<iv_hex>.<ciphertext_hex>.<tag_hex>
 *
 * The version prefix allows key rotation without breaking existing rows:
 *   - On rotation: re-encrypt stored blobs with the new key version.
 *   - Decrypt: parse version, load corresponding key, decrypt.
 *
 * @param plainSecret  Base32 TOTP secret (output of generateTotpSecret)
 * @param kmsKey       32-byte AES-256 key provided by the KMS/vault layer
 *
 * @example
 * const enc = await encryptTotpSecret('JBSWY3DPEHPK3PXP', kmsKey);
 * // → 'v1.<iv_hex>.<ct_hex>.<tag_hex>'
 * // Store enc in users.totp_secret_enc
 */
export function encryptTotpSecret(plainSecret: string, kmsKey: Buffer): string {
  if (kmsKey.length !== 32) throw new Error('KMS key must be 32 bytes for AES-256');
  const iv       = crypto.randomBytes(AES_GCM_IV_BYTES);
  const cipher   = crypto.createCipheriv('aes-256-gcm', kmsKey, iv);
  const ct       = Buffer.concat([cipher.update(plainSecret, 'utf8'), cipher.final()]);
  const tag      = cipher.getAuthTag();
  return [ENC_VERSION, iv.toString('hex'), ct.toString('hex'), tag.toString('hex')].join('.');
}

/**
 * Decrypts a stored AES-256-GCM blob back to the plain Base32 TOTP secret.
 *
 * @param encBlob  Value stored in users.totp_secret_enc
 * @param kmsKey   32-byte AES-256 key (must match the key used at encrypt time)
 *
 * @example
 * const secret = decryptTotpSecret(user.totp_secret_enc, kmsKey);
 */
export function decryptTotpSecret(encBlob: string, kmsKey: Buffer): string {
  if (kmsKey.length !== 32) throw new Error('KMS key must be 32 bytes for AES-256');
  const parts = encBlob.split('.');
  if (parts.length !== 4 || parts[0] !== ENC_VERSION) {
    throw new Error('Unrecognised totp_secret_enc format');
  }
  const [, ivHex, ctHex, tagHex] = parts as [string, string, string, string];
  const iv      = Buffer.from(ivHex,  'hex');
  const ct      = Buffer.from(ctHex,  'hex');
  const tag     = Buffer.from(tagHex, 'hex');
  if (tag.length !== AES_GCM_TAG_BYTES) throw new Error('Invalid GCM auth tag length');
  const decipher = crypto.createDecipheriv('aes-256-gcm', kmsKey, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
}
