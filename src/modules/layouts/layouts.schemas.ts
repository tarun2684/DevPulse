/**
 * layouts.schemas.ts
 * PRD §7.1 — Saved layouts: Zod validation schemas.
 *
 * Widget key whitelist (closed set per Rules §5.3.1): user input chooses
 * widget keys — the validator rejects any key not in WIDGET_KEYS.
 * Unknown keys are a 400, not silently ignored, so a stale client cannot
 * persist junk into the JSONB config column.
 *
 * @example
 * // Valid config
 * const config = LayoutConfigSchema.parse({
 *   widgets: [
 *     { key: 'team_kpis', position: { col: 0, row: 0, w: 12, h: 4 }, visible: true },
 *     { key: 'today_pulse', position: { col: 0, row: 4, w: 6, h: 3 }, visible: true },
 *   ]
 * });
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// Widget key whitelist (closed set, Rules §5.3.1)
// ---------------------------------------------------------------------------

export const WIDGET_KEYS = [
  'team_kpis',
  'individual_kpis',
  'project_kpis',
  'today_pulse',
  'commit_intent_chart',
  'pr_cycle_time',
  'bus_factor',
  'leaderboard',
  'collaboration_density',
  'active_days',
  'streak',
  'activity_heatmap',
] as const;

export type WidgetKey = (typeof WIDGET_KEYS)[number];
export const WidgetKeySchema = z.enum(WIDGET_KEYS);

// ---------------------------------------------------------------------------
// Widget position — grid-layout compatible
// ---------------------------------------------------------------------------

const WidgetPositionSchema = z.object({
  /** Zero-based column start. */
  col: z.number().int().min(0).max(11),
  /** Zero-based row start. */
  row: z.number().int().min(0),
  /** Column span (1–12). */
  w:   z.number().int().min(1).max(12),
  /** Row span (1–20). */
  h:   z.number().int().min(1).max(20),
});

// ---------------------------------------------------------------------------
// Single widget entry
// ---------------------------------------------------------------------------

const WidgetEntrySchema = z.object({
  key:      WidgetKeySchema,
  position: WidgetPositionSchema,
  visible:  z.boolean().default(true),
});

export type WidgetEntry = z.infer<typeof WidgetEntrySchema>;

// ---------------------------------------------------------------------------
// Layout config (the JSONB blob stored in saved_layouts.config)
// ---------------------------------------------------------------------------

/**
 * Full layout config. The `widgets` array must contain at least one entry
 * and no duplicate keys (enforced by the refine).
 *
 * @example
 * LayoutConfigSchema.parse({ widgets: [{ key: 'team_kpis', position: { col: 0, row: 0, w: 12, h: 4 }, visible: true }] })
 */
export const LayoutConfigSchema = z
  .object({
    widgets: z
      .array(WidgetEntrySchema)
      .min(1, 'At least one widget required')
      .max(WIDGET_KEYS.length, `At most ${WIDGET_KEYS.length} widgets`)
      .refine(
        (arr) => {
          const keys = arr.map((w) => w.key);
          return new Set(keys).size === keys.length;
        },
        { message: 'Duplicate widget keys are not allowed' },
      ),
  });

export type LayoutConfig = z.infer<typeof LayoutConfigSchema>;

// ---------------------------------------------------------------------------
// Create layout body
// ---------------------------------------------------------------------------

/**
 * @example
 * CreateLayoutBodySchema.parse({
 *   name: 'My Sprint View',
 *   config: { widgets: [{ key: 'team_kpis', position: { col: 0, row: 0, w: 12, h: 4 }, visible: true }] },
 *   is_default: false
 * })
 */
export const CreateLayoutBodySchema = z.object({
  name:       z.string().min(1).max(100),
  config:     LayoutConfigSchema,
  is_default: z.boolean().default(false),
});

export type CreateLayoutBody = z.infer<typeof CreateLayoutBodySchema>;

// ---------------------------------------------------------------------------
// Patch layout body
// ---------------------------------------------------------------------------

/**
 * All fields optional. At least one must be provided (enforced by refine).
 *
 * @example
 * PatchLayoutBodySchema.parse({ name: 'Renamed View' })
 * PatchLayoutBodySchema.parse({ config: { widgets: [...] } })
 */
export const PatchLayoutBodySchema = z
  .object({
    name:   z.string().min(1).max(100).optional(),
    config: LayoutConfigSchema.optional(),
  })
  .refine(
    (d) => d.name !== undefined || d.config !== undefined,
    { message: 'At least one of name or config must be provided' },
  );

export type PatchLayoutBody = z.infer<typeof PatchLayoutBodySchema>;

// ---------------------------------------------------------------------------
// Layout row (response shape)
// ---------------------------------------------------------------------------

export interface LayoutRow {
  id:           string;
  workspace_id: string;
  user_id:      string;
  name:         string;
  config:       LayoutConfig;
  is_default:   boolean;
  created_at:   Date;
  updated_at:   Date;
}
