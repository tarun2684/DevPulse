/**
 * Deterministic pseudonymisation helper (§4.10.3).
 *
 * When workspace_flags.pseudonymise_names = true, every API surface that
 * exposes a developer's full_name or email MUST pass through this helper
 * before serialising the response.
 *
 * Algorithm: first 8 hex characters of the membership UUID.
 *   e.g. '550e8400-e29b-...' → 'member_550e8400'
 *
 * This gives 32 bits of uniqueness — enough to avoid collisions within any
 * realistically sized workspace while remaining fully opaque.
 *
 * Email: always replace with null when pseudonymise_names = true.
 */

export function pseudonymiseName(membershipId: string): string {
  return `member_${membershipId.slice(0, 8)}`;
}

export function pseudonymiseEmail(_email: string | null): null {
  return null;
}
