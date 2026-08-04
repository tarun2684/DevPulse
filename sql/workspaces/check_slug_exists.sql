/* @name CheckSlugExists */
-- Returns a boolean indicating whether a slug is already taken.
-- Includes soft-deleted workspaces: deleted slugs stay reserved.
-- Used in the slug-generation loop to find an available suffix.
--
-- Parameters:
--   $1  slug  TEXT
SELECT EXISTS (
  SELECT 1
  FROM workspaces
  WHERE slug = $1::text
) AS exists;
