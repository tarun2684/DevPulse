/**
 * ProjectReposRepository — junction table project_repos.
 */

import type { DatabaseClient }  from '../../shared/db/types.js';
import type { WorkspaceId }     from '../../shared/types/branded.js';
import type { ProjectId }       from './projects.repository.js';
import type { RepositoryId }    from '../repositories/repositories.repository.js';

export interface ProjectRepoRow {
  project_id:             ProjectId;
  repository_id:          RepositoryId;
  added_by:               string;
  added_at:               Date;
  platform:               string;
  external_id:            string;
  repository_name:        string;
  repository_description: string | null;
  html_url:               string | null;
  is_archived:            boolean;
  monitored:              boolean;
  repository_health:      string;
}

export class ProjectReposRepository {
  constructor(private readonly db: DatabaseClient) {}

  async insert(
    input: { projectId: ProjectId; repositoryId: RepositoryId; addedBy: string },
    tx:    DatabaseClient,
  ): Promise<{ project_id: ProjectId; repository_id: RepositoryId; added_by: string; added_at: Date }> {
    const { rows } = await tx.query<{ project_id: string; repository_id: string; added_by: string; added_at: Date }>(
      `INSERT INTO project_repos (project_id, repository_id, added_by)
       VALUES ($1::uuid, $2::uuid, $3::uuid)
       RETURNING project_id, repository_id, added_by, added_at`,
      [input.projectId, input.repositoryId, input.addedBy],
    );
    const row = rows[0];
    if (!row) throw new Error('insert_project_repo returned no rows');
    return row as { project_id: ProjectId; repository_id: RepositoryId; added_by: string; added_at: Date };
  }

  async delete(
    projectId:    ProjectId,
    repositoryId: RepositoryId,
    workspaceId:  WorkspaceId,
    tx:           DatabaseClient,
  ): Promise<boolean> {
    const { rows } = await tx.query<{ project_id: string }>(
      `DELETE FROM project_repos pr
       USING repositories r
       WHERE pr.project_id    = $1::uuid
         AND pr.repository_id = $2::uuid
         AND r.id             = pr.repository_id
         AND r.workspace_id   = $3::uuid
       RETURNING pr.project_id`,
      [projectId, repositoryId, workspaceId],
    );
    return (rows.length ?? 0) > 0;
  }

  async listForProject(
    projectId:   ProjectId,
    workspaceId: WorkspaceId,
    client:      DatabaseClient = this.db,
  ): Promise<ProjectRepoRow[]> {
    const { rows } = await client.query<ProjectRepoRow>(
      `SELECT pr.project_id, pr.repository_id, pr.added_by, pr.added_at,
              r.platform, r.external_id, r.name AS repository_name,
              r.description AS repository_description, r.html_url,
              r.is_archived, r.monitored, r.health AS repository_health
       FROM project_repos pr
       INNER JOIN repositories r ON r.id = pr.repository_id
       WHERE pr.project_id = $1::uuid AND r.workspace_id = $2::uuid
       ORDER BY r.platform, r.name ASC`,
      [projectId, workspaceId],
    );
    return rows;
  }
}
