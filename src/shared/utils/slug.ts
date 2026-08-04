/**
 * Slug generation utilities for workspace creation (PRD §1.1).
 *
 * Slug rules:
 *   - lowercase alphanumeric + hyphens only
 *   - no leading or trailing hyphens
 *   - no consecutive hyphens
 *   - max 50 characters
 *   - unique across the platform (deleted workspace slugs stay reserved)
 *
 * Collision handling (backend plan §8.4):
 *   "My Company" (taken) → "my-company-2" → "my-company-3" … up to suffix 100,
 *   then a timestamp-based fallback that is effectively collision-free.
 */

/** Maximum slug length (applied before uniqueness check). */
const MAX_SLUG_LENGTH = 50;

/** Maximum numeric suffix to try before falling back to a timestamp. */
const MAX_SUFFIX_ATTEMPTS = 100;

/**
 * Converts a workspace name into a URL-safe slug base.
 * Returns 'workspace' for names that produce an empty result after normalization
 * (e.g. a name composed entirely of special characters).
 *
 * @example
 * slugify('My Company Ltd')   // → 'my-company-ltd'
 * slugify('Ångström & Co.')   // → 'angstrom-co'
 * slugify('  ---  ')          // → 'workspace'
 */
export function slugify(name: string): string {
  const normalized = name
    .toLowerCase()
    .normalize('NFD')                           // decompose unicode (e.g. é → e + ́)
    .replace(/[̀-ͯ]/g, '')            // strip diacritic combining marks
    .replace(/[^a-z0-9\s-]/g, '')               // keep alphanumeric, spaces, existing hyphens
    .trim()
    .replace(/[\s-]+/g, '-')                    // collapse whitespace and hyphens → single hyphen
    .replace(/^-+|-+$/g, '')                    // strip leading/trailing hyphens
    .slice(0, MAX_SLUG_LENGTH);

  return normalized.length > 0 ? normalized : 'workspace';
}

/**
 * Generates a slug that is unique according to `checkExists`.
 * Adds a numeric suffix ("-2", "-3", …) on collision.
 * Falls back to a timestamp suffix after `MAX_SUFFIX_ATTEMPTS` collisions
 * (extremely unlikely in practice).
 *
 * `checkExists` is an async predicate that MUST query the database including
 * soft-deleted workspaces (deleted slugs stay reserved).
 *
 * @example
 * const slug = await generateUniqueSlug(
 *   'My Company',
 *   async (s) => Boolean(await db.query('SELECT 1 FROM workspaces WHERE slug=$1', [s]).rows[0])
 * );
 */
export async function generateUniqueSlug(
  name: string,
  checkExists: (slug: string) => Promise<boolean>,
): Promise<string> {
  const base = slugify(name);

  if (!(await checkExists(base))) {
    return base;
  }

  for (let suffix = 2; suffix <= MAX_SUFFIX_ATTEMPTS; suffix++) {
    const suffixStr = `-${suffix}`;
    // Truncate base so the full candidate never exceeds MAX_SLUG_LENGTH
    const candidate = base.slice(0, MAX_SLUG_LENGTH - suffixStr.length) + suffixStr;
    if (!(await checkExists(candidate))) {
      return candidate;
    }
  }

  // Timestamp fallback: 13-digit ms epoch, keeps total ≤ 50 chars
  const ts       = Date.now().toString();
  const maxBase  = MAX_SLUG_LENGTH - ts.length - 1;
  return `${base.slice(0, maxBase)}-${ts}`;
}
