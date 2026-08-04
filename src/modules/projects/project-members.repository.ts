/**
 * ProjectMembersRepository — junction table project_members.
 */

import type { DatabaseClient }   from '../../shared/db/types.js';
import type { WorkspaceId, MembershipId } from '../../shared/types/branded.js';
import type { ProjectId }        from './projects.repository.js';

export interface ProjectMemberRow {
  project_id:        ProjectId;
  membership_id:     MembershipId;
  added_by:          string;
  added_at:          Date;
  user_id:           string;
  role:              string;
  membership_status: string;
  email:             string;
  full_name:         string;
}

export class ProjectMembersRepository {
  constructor(private readonly db: DatabaseClient) {}

  async insert(
    input: { projectId: ProjectId; membershipId: MembershipId; addedBy: string },
    tx:    DatabaseClient,
  ): Promise<{ project_id: ProjectId; membership_id: MembershipId; added_by: string; added_at: Date }> {
    const { rows } = await tx.query<{ project_id: string; membership_id: string; added_by: string; added_at: Date }>(
      `INSERT INTO project_members (project_id, membership_id, added_by)
       VALUES ($1::uuid, $2::uuid, $3::uuid)
       RETURNING project_id, membership_id, added_by, added_at`,
      [input.projectId, input.membershipId, input.addedBy],
    );
    const row = rows[0];
    if (!row) throw new Error('insert_project_member returned no rows');
    return row as { project_id: ProjectId; membership_id: MembershipId; added_by: string; added_at: Date };
  }

  async delete(
    projectId:    ProjectId,
    membershipId: MembershipId,
    workspaceId:  WorkspaceId,
    tx:           DatabaseClient,
  ): Promise<boolean> {
    const { rows } = await tx.query<{ project_id: string }>(
      `DELETE FROM project_members pm
       USING memberships m
       WHERE pm.project_id    = $1::uuid
         AND pm.membership_id = $2::uuid
         AND m.id             = pm.membership_id
         AND m.workspace_id   = $3::uuid
       RETURNING pm.project_id`,
      [projectId, membershipId, workspaceId],
    );
    return (rows.length ?? 0) > 0;
  }

  async listForProject(
    projectId:   ProjectId,
    workspaceId: WorkspaceId,
    client:      DatabaseClient = this.db,
  ): Promise<ProjectMemberRow[]> {
    const { rows } = await client.query<ProjectMemberRow>(
      `SELECT pm.project_id, pm.membership_id, pm.added_by, pm.added_at,
              m.user_id, m.role, m.status AS membership_status, u.email, u.full_name
       FROM project_members pm
       INNER JOIN memberships m ON m.id = pm.membership_id
       INNER JOIN users       u ON u.id = m.user_id
       WHERE pm.project_id = $1::uuid AND m.workspace_id = $2::uuid
       ORDER BY pm.added_at ASC`,
      [projectId, workspaceId],
    );
    return rows;
  }
}
