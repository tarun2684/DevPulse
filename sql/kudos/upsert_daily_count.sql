-- upsert_daily_count.sql
-- Increments the kudos-sent counter for a member on a given workspace-local
-- date.  Called inside the same transaction as insert_kudos.sql.
-- Returns the updated count so the service can verify the limit.
--
-- $1  membership_id   UUID
-- $2  count_date      DATE  (workspace-local calendar date, e.g. '2026-07-02')

INSERT INTO kudos_daily_counts (membership_id, count_date, given_count, updated_at)
VALUES ($1, $2::date, 1, now())
ON CONFLICT (membership_id, count_date)
  DO UPDATE SET
    given_count = kudos_daily_counts.given_count + 1,
    updated_at  = now()
RETURNING given_count;
