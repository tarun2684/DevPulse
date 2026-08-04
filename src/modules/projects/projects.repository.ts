/**
 * ProjectsRepository — reads and writes the projects table.
 */

import type { DatabaseClient } from '../../shared/db/types.js';
import type { WorkspaceId }    from '../../shared/types/branded.js';
import type { ProjectStatus }  from './projects.schemas.js';

export type ProjectId = string & { readonly __brand: 'ProjectId' };

export interface ProjectRow {
  id:           ProjectId;
  workspace_id: WorkspaceId;
  name:         string;
  description:  string | null;
  status:       ProjectStatus;
  delete_at:    Date | null;
  archived_at:  Date | null;
  member_count: number;
  repo_count:   number;
  created_at:   Date;
  updated_at:   Date;
}

export class ProjectsRepository {
  constructor(private readonly db: DatabaseClient) {}

  async insert(
    input:  { workspaceId: WorkspaceId; name: string; description: string | null },
    tx:     DatabaseClient,
  ): Promise<ProjectRow> {
    const { rows } = await tx.query<ProjectRow>(
      `INSERT INTO projects (workspace_id, name, description)
       VALUES ($1::uuid, $2::text, $3::text)
       RETURNING id, workspace_id, name, description, status, delete_at, archived_at,
                 0::integer AS member_count, 0::integer AS repo_count, created_at, updated_at`,
      [input.workspaceId, input.name, input.description],
    );
    const row = rows[0];
    if (!row) throw new Error('insert_project returned no rows');
    return row;
  }

  async findById(id: ProjectId, workspaceId: WorkspaceId, client: DatabaseClient = this.db): Promise<ProjectRow | null> {
    const { rows } = await client.query<ProjectRow>(
      `SELECT p.id, p.workspace_id, p.name, p.description, p.status, p.delete_at, p.archived_at,
              p.created_at, p.updated_at,
              (SELECT COUNT(*)::integer FROM project_members pm WHERE pm.project_id = p.id) AS member_count,
              (SELECT COUNT(*)::integer FROM project_repos   pr WHERE pr.project_id = p.id) AS repo_count
       FROM projects p
       WHERE p.id = $1::uuid AND p.workspace_id = $2::uuid`,
      [id, workspaceId],
    );
    return rows[0] ?? null;
  }

  async listForWorkspace(
    workspaceId:  WorkspaceId,
    statusFilter: ProjectStatus | null,
    cursorName:   string | null,
    cursorId:     ProjectId | null,
    pageSize:     number,
    client:       DatabaseClient = this.db,
  ): Promise<ProjectRow[]> {
    const { rows } = await client.query<ProjectRow>(
      `SELECT p.id, p.workspace_id, p.name, p.description, p.status, p.delete_at, p.archived_at,
              p.created_at, p.updated_at,
              (SELECT COUNT(*)::integer FROM project_members pm WHERE pm.project_id = p.id) AS member_count,
              (SELECT COUNT(*)::integer FROM project_repos   pr WHERE pr.project_id = p.id) AS repo_count
       FROM projects p
       WHERE p.workspace_id   = $1::uuid
         AND ($2::text IS NULL OR p.status = $2::text)
         AND ($3::text IS NULL OR $4::uuid IS NULL
              OR (p.name, p.id) > ($3::text, $4::uuid))
       ORDER BY p.name ASC, p.id ASC
       LIMIT LEAST($5::integer, 100)`,
      [workspaceId, statusFilter, cursorName, cursorId, pageSize],
    );
    return rows;
  }

  async update(
    id:          ProjectId,
    workspaceId: WorkspaceId,
    name:        string,
    description: string | null,
    tx:          DatabaseClient,
  ): Promise<ProjectRow | null> {
    const { rows } = await tx.query<ProjectRow>(
      `UPDATE projects
       SET name = $3::text, description = $4::text, updated_at = now()
       WHERE id = $1::uuid AND workspace_id = $2::uuid AND status != 'pending_delete'
       RETURNING id, workspace_id, name, description, status, delete_at, archived_at, created_at, updated_at`,
      [id, workspaceId, name, description],
    );
    if (!rows[0]) return null;
    // Attach counts separately (low-traffic path; inline subquery for findById is cleaner for GET)
    return { ...rows[0], member_count: 0, repo_count: 0 };
  }

  async archive(id: ProjectId, workspaceId: WorkspaceId, tx: DatabaseClient): Promise<ProjectRow | null> {
    const { rows } = await tx.query<Partial<ProjectRow>>(
      `UPDATE projects SET status = 'archived', archived_at = now(), updated_at = now()
       WHERE id = $1::uuid AND workspace_id = $2::uuid AND status = 'active'
       RETURNING id, workspace_id, name, description, status, archived_at, delete_at, created_at, updated_at`,
      [id, workspaceId],
    );
    if (!rows[0]) return null;
    return { ...(rows[0] as ProjectRow), member_count: 0, repo_count: 0 };
  }

  async restore(id: ProjectId, workspaceId: WorkspaceId, tx: DatabaseClient): Promise<ProjectRow | null> {
    const { rows } = await tx.query<Partial<ProjectRow>>(
      `UPDATE projects SET status = 'active', archived_at = NULL, delete_at = NULL, updated_at = now()
       WHERE id = $1::uuid AND workspace_id = $2::uuid AND status IN ('archived', 'pending_delete')
       RETURNING id, workspace_id, name, description, status, archived_at, delete_at, created_at, updated_at`,
      [id, workspaceId],
    );
    if (!rows[0]) return null;
    return { ...(rows[0] as ProjectRow), member_count: 0, repo_count: 0 };
  }

  async scheduleDelete(id: ProjectId, workspaceId: WorkspaceId, tx: DatabaseClient): Promise<ProjectRow | null> {
    const { rows } = await tx.query<Partial<ProjectRow>>(
      `UPDATE projects
       SET status = 'pending_delete', delete_at = now() + INTERVAL '30 days', updated_at = now()
       WHERE id = $1::uuid AND workspace_id = $2::uuid AND status IN ('active', 'archived')
       RETURNING id, workspace_id, name, description, status, delete_at, archived_at, created_at, updated_at`,
      [id, workspaceId],
    );
    if (!rows[0]) return null;
    return { ...(rows[0] as ProjectRow), member_count: 0, repo_count: 0 };
  }

  /** Returns projects past their grace period. Used by the hard-delete worker. */
  async listDueHardDelete(batchLimit: number, client: DatabaseClient = this.db): Promise<Array<{ id: ProjectId; workspace_id: WorkspaceId; name: string; delete_at: Date }>> {
    const { rows } = await client.query<{ id: string; workspace_id: string; name: string; delete_at: Date }>(
      `SELECT id, workspace_id, name, delete_at
       FROM projects WHERE status = 'pending_delete' AND delete_at < now()
       ORDER BY delete_at ASC LIMIT $1::integer`,
      [batchLimit],
    );
    return rows as Array<{ id: ProjectId; workspace_id: WorkspaceId; name: string; delete_at: Date }>;
  }

  /** Hard-deletes a project row (CASCADE removes junction table rows). */
  async hardDelete(id: ProjectId, tx: DatabaseClient): Promise<boolean> {
    const { rows } = await tx.query<{ id: string }>(
      `DELETE FROM projects WHERE id = $1::uuid AND status = 'pending_delete' AND delete_at < now()
       RETURNING id`,
      [id],
    );
    return (rows.length ?? 0) > 0;
  }
}
