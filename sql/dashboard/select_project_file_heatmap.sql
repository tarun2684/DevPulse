/* @name SelectProjectFileHeatmap */
/*
 * select_project_file_heatmap.sql
 * PRD §7.4 — Project KPI Dashboard: file change heatmap.
 *
 * Aggregates the per-day file_heatmap JSONB across all daily project_aggregates
 * rows in range.  The result is a merged JSON object where each key is a
 * file-path bucket (directory depth ≤ 3) and the value is a day→line_count map.
 *
 * Uses jsonb_object_agg / jsonb_each to fold N daily rows into one flat object.
 * The service receives this and maps it to a frontend-consumable heatmap shape.
 *
 * Reads ONLY from project_aggregates.file_heatmap (added in migration 0043)
 * — no raw_events access (Rules §10.3).
 *
 * @param $1::uuid  project_id
 * @param $2::date  date_from
 * @param $3::date  date_to
 */
WITH daily_rows AS (
  SELECT file_heatmap
  FROM project_aggregates
  WHERE project_id   = $1::uuid
    AND period_type  = 'daily'
    AND period_start BETWEEN $2::date AND $3::date
    AND file_heatmap != '{}'::jsonb
),
-- Unnest each row's file_heatmap: {bucket → {date → lines}}
-- We emit (bucket, day_obj) pairs and re-aggregate into a combined structure.
bucket_pairs AS (
  SELECT
    kv.key                      AS bucket,
    kv.value                    AS day_obj
  FROM daily_rows dr,
       jsonb_each(dr.file_heatmap) AS kv(key, value)
)
SELECT
  COALESCE(
    jsonb_object_agg(bucket, day_obj),
    '{}'::jsonb
  ) AS file_heatmap
FROM bucket_pairs;
