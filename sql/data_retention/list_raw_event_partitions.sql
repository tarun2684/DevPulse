/* @name ListRawEventPartitions */
-- Queries pg_catalog to list all monthly partitions of raw_events.
-- Returns partition name and the partition bound expression.
-- Used by the partition manager worker to decide which partitions to create
-- or drop without hardcoding partition names.
--
-- No parameters — always queries the raw_events parent table.
SELECT
  child.relname                                       AS partition_name,
  pg_get_expr(child.relpartbound, child.oid, TRUE)   AS partition_bound,
  pg_size_pretty(pg_total_relation_size(child.oid))  AS size_pretty,
  pg_total_relation_size(child.oid)                  AS size_bytes,
  child.reltuples::bigint                            AS estimated_row_count
FROM pg_class parent
JOIN pg_inherits       ON pg_inherits.inhparent = parent.oid
JOIN pg_class child    ON child.oid             = pg_inherits.inhrelid
WHERE parent.relname   = 'raw_events'
  AND child.relkind    = 'r'
ORDER BY child.relname;
