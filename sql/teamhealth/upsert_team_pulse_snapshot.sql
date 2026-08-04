/* @name UpsertTeamPulseSnapshot */
/*
 * Idempotent UPSERT for one team_pulse_snapshots row (Rules §5.2.5).
 * Called by the teamhealth.pulse.compute BullMQ worker after all sub-metrics
 * for the completed week have been computed in memory.
 *
 * ON CONFLICT updates every derived column so a re-run of the worker
 * (e.g. after a backfill or manual re-trigger) produces the same final row
 * (Rules §12.3 — handlers are idempotent).
 *
 * updated_at is bumped on every upsert so staleness can be detected.
 */
INSERT INTO team_pulse_snapshots (
  workspace_id,
  period_start,
  energy_score,
  energy_band,
  cycle_time_p50_seconds,
  cycle_time_p90_seconds,
  throughput_commits,
  throughput_merges,
  throughput_variation,
  wip_open_prs,
  wip_growth_direction,
  computed_at
)
VALUES (
  $1::uuid,   -- workspace_id
  $2::date,   -- period_start (Monday of the ISO week, workspace-local)
  $3::real,   -- energy_score
  $4::text,   -- energy_band
  $5::integer,-- cycle_time_p50_seconds (nullable)
  $6::integer,-- cycle_time_p90_seconds (nullable)
  $7::integer,-- throughput_commits
  $8::integer,-- throughput_merges
  $9::real,   -- throughput_variation (nullable)
  $10::integer,-- wip_open_prs
  $11::text,  -- wip_growth_direction (nullable)
  now()
)
ON CONFLICT (workspace_id, period_start) DO UPDATE
  SET energy_score            = EXCLUDED.energy_score,
      energy_band             = EXCLUDED.energy_band,
      cycle_time_p50_seconds  = EXCLUDED.cycle_time_p50_seconds,
      cycle_time_p90_seconds  = EXCLUDED.cycle_time_p90_seconds,
      throughput_commits      = EXCLUDED.throughput_commits,
      throughput_merges       = EXCLUDED.throughput_merges,
      throughput_variation    = EXCLUDED.throughput_variation,
      wip_open_prs            = EXCLUDED.wip_open_prs,
      wip_growth_direction    = EXCLUDED.wip_growth_direction,
      computed_at             = EXCLUDED.computed_at,
      updated_at              = now();
