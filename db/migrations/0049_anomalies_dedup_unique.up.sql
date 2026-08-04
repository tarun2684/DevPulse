-- Module 8.4 — Project Anomalies (PRD §8.4, Plan Phase 9)
--
-- Adds a partial unique index enabling INSERT ... ON CONFLICT (workspace_id,
-- type, subject_type, subject_id) DO UPDATE for detectors whose underlying
-- condition can persist across multiple daily runs (project_inactivity,
-- project_concentration_risk, project_contributor_drop — Module 8.4; also
-- reusable by future 8.1-8.3 detectors with the same persistence shape).
--
-- WHERE acknowledged = FALSE (partial, not full-table): once a manager
-- acknowledges an anomaly, a NEW occurrence of the same (type, subject)
-- condition must be able to insert a fresh row rather than colliding with
-- the acknowledged one — acknowledgment-based deduplication (PRD §8.5)
-- means "stop showing me this", not "never detect this again". Without the
-- partial WHERE, a recurring condition could never be re-flagged after
-- being acknowledged once.
--
-- This is a stricter, DB-enforced version of the app-level
-- find-then-update pattern already used by AnomalyRepository.findOpenAnomaly
-- / refreshDetail (Module 8.1) — project anomaly detectors use the
-- single-statement ON CONFLICT form instead because they upsert in a tight
-- per-project loop where a single round-trip per project matters more than
-- in 8.1's once-per-developer-per-day walk.
--
-- Down: 0049_anomalies_dedup_unique.down.sql

CREATE UNIQUE INDEX anomalies_open_dedup_uidx
  ON anomalies (workspace_id, type, subject_type, subject_id)
  WHERE acknowledged = FALSE;

COMMENT ON INDEX anomalies_open_dedup_uidx IS
  'Enables ON CONFLICT upsert for detectors whose condition persists across runs (PRD §8.4 project anomalies). Partial on acknowledged=FALSE so a re-occurring condition can be re-flagged after acknowledgment.';
