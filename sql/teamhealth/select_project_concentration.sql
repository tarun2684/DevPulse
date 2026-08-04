-- Module 15.3 — Bottleneck Detection: critical_project_single_contributor
--
-- Per active project: the top contributor's share of commits in a trailing
-- $2-day window, and the number of distinct contributors in that window.
-- Returns one row per project that has at least $3 total commits in the
-- window (minimum-activity floor, caller passes e.g. 5).
--
-- Used to detect projects where a single person authors the overwhelming
-- majority of work AND the contributor pool is critically small (caller
-- applies both thresholds after receiving the rows).
--
-- Parameters:
--   $1 uuid     workspace_id
--   $2 integer  window_days              (e.g. 7)
--   $3 integer  min_commits_in_window    (e.g. 5)

SELECT
  p.id::text                                          AS project_id,
  p.name                                              AS project_name,
  COUNT(c.id)::INTEGER                                AS total_commits,
  COUNT(DISTINCT c.author_membership_id)::INTEGER     AS contributor_count,
  -- Top contributor's membership_id (arbitrary tie-break: smallest UUID)
  (
    SELECT sub.author_membership_id::text
    FROM commits sub
    JOIN project_repos pr2 ON pr2.repository_id = sub.repository_id
    WHERE pr2.project_id       = p.id
      AND sub.workspace_id     = $1::uuid
      AND sub.committed_at     >= now() - ($2::integer * INTERVAL '1 day')
      AND sub.author_membership_id IS NOT NULL
    GROUP BY sub.author_membership_id
    ORDER BY COUNT(*) DESC, sub.author_membership_id ASC
    LIMIT 1
  )                                                   AS top_contributor_membership_id,
  (
    SELECT COUNT(*)::INTEGER
    FROM commits sub
    JOIN project_repos pr2 ON pr2.repository_id = sub.repository_id
    WHERE pr2.project_id       = p.id
      AND sub.workspace_id     = $1::uuid
      AND sub.committed_at     >= now() - ($2::integer * INTERVAL '1 day')
      AND sub.author_membership_id = (
        SELECT sub2.author_membership_id
        FROM commits sub2
        JOIN project_repos pr3 ON pr3.repository_id = sub2.repository_id
        WHERE pr3.project_id       = p.id
          AND sub2.workspace_id    = $1::uuid
          AND sub2.committed_at    >= now() - ($2::integer * INTERVAL '1 day')
          AND sub2.author_membership_id IS NOT NULL
        GROUP BY sub2.author_membership_id
        ORDER BY COUNT(*) DESC, sub2.author_membership_id ASC
        LIMIT 1
      )
  )                                                   AS top_contributor_commits
FROM projects p
JOIN project_repos pr ON pr.project_id = p.id
JOIN commits c ON c.repository_id = pr.repository_id
              AND c.workspace_id  = $1::uuid
              AND c.committed_at  >= now() - ($2::integer * INTERVAL '1 day')
              AND c.author_membership_id IS NOT NULL
WHERE p.workspace_id = $1::uuid
  AND p.status       = 'active'
GROUP BY p.id, p.name
HAVING COUNT(c.id) >= $3::integer;
