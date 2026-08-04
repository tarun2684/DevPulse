-- 0077_team_pulse_snapshots.down.sql
-- Reverses 0077_team_pulse_snapshots.up.sql
-- Index is dropped automatically when the table is dropped (CASCADE).

DROP TABLE IF EXISTS team_pulse_snapshots;
