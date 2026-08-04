/**
 * RepoProjectRepository — SQL access for Module 11.4 Repository and Project Management.
 *
 * Rules:
 * §5.1.1 — all SQL in .sql files; no inline SQL strings.
 * §7.8   — maps SQL rows → domain types; no business logic.
 */

import { readFileSync }        from 'node:fs';
import { fileURLToPath }       from 'node:url';
import { join, dirname }       from 'node:path';
import type { DatabaseClient } from '../../shared/db/types.js';
import type { WorkspaceId }    from '../../shared/types/branded.js';

// ── SQL loader ────────────────────────────────────────────────────────────────

const __dir = dirname(fileURLToPath(import.meta.url));
const sql   = (dir: string, file: string) =>
  readFileSync(join(__dir, '../../../sql', dir, file), 'utf8');

const LIST_REPOSITORIES      = sql('repositories', 'list_repositories_for_workspace.sql');
const FIND_REPOSITORY        = sql('repositories', 'find_repository_by_id.sql');
const UPDATE_REPOSITORY      = sql('repositories', 'update_repository.sql');
const DELETE_REPOSITORY      = sql('repositories', 'delete_repository.sql');

const LIST_PROJECTS          = sql('projects', 'list_projects_for_workspace.sql');
const FIND_PROJECT           = sql('projects', 'find_project_by_id.sql');
const INSERT_PROJECT         = sql('projects', 'insert_project.sql');
const UPDATE_PROJECT         = sql('projects', 'update_project.sql');
const ARCHIVE_PROJECT        = sql('projects', 'archive_project.sql');
const SCHEDULE_DELETE        = sql('projects', 'schedule_project_delete.sql');
const RESTORE_PROJECT        = sql('projects', 'restore_project.sql');

const LIST_PROJECT_REPOS     = sql('project_repos', 'list_project_repos.sql');
const INSERT_PROJECT_REPO    = sql('project_repos', 'insert_project_repo.sql');
const DELETE_PROJECT_REPO    = sql('project_repos', 'delete_project_repo.sql');

const LIST_PROJECT_MEMBERS   = sql('project_members', 'list_project_members.sql');
const INSERT_PROJECT_MEMBER  = sql('project_members', 'insert_project_member.sql');
const DELETE_PROJECT_MEMBER  = sql('project_members', 'delete_project_member.sql');

const LIST_EXCLUSION_RULES   = sql('exclusion_rules', 'list_exclusion_rules_for_workspace.sql');
const INSERT_EXCLUSION_RULE  = sql('exclusion_rules', 'insert_exclusion_rule.sql');
const DELETE_EXCLUSION_RULE  = sql('exclusion_rules', 'delete_exclusion_rule.sql');
const FIND_EXCLUSION_RULE    = sql('exclusion_rules', 'find_exclusion_rule_by_id.sql');

// ── Row types ─────────────────────────────────────────────────────────────────

export interface RepositoryRow {
  id:                       string;
  workspace_id:             string;
  integration_id:           string;
  platform:                 string;
  external_id:              string;
  name:                     string;
  description:              string | null;
  default_branch:           string | null;
  html_url:                 string | null;
  is_archived:              boolean;
  is_fork:                  boolean;
  is_private:               boolean;
  monitored:                boolean;
  unmonitored_at:           Date | null;
  last_sync_at:             Date | null;
  health:                   string | null;
  created_at:               Date;
  updated_at:               Date;
  integration_account_name: string;
  integration_health?:      string | null;
}

export interface ProjectRow {
  id:           string;
  workspace_id: string;
  name:         string;
  description:  string | null;
  status:       string;
  delete_at:    Date | null;
  archived_at:  Date | null;
  created_at:   Date;
  updated_at:   Date;
  member_count: number;
  repo_count:   number;
}

export interface ProjectRepoRow {
  project_id:             string;
  repository_id:          string;
  added_by:               string | null;
  added_at:               Date;
  platform:               string;
  external_id:            string;
  repository_name:        string;
  repository_description: string | null;
  html_url:               string | null;
  is_archived:            boolean;
  monitored:              boolean;
  repository_health:      string | null;
}

export interface ProjectMemberRow {
  project_id:        string;
  membership_id:     string;
  added_by:          string | null;
  added_at:          Date;
  user_id:           string;
  role:              string;
  membership_status: string;
  email:             string;
  full_name:         string;
}

export interface ExclusionRuleRow {
  id:            string;
  workspace_id:  string;
  repository_id: string | null;
  type:          string;
  value:         string;
  description:   string | null;
  created_by:    string;
  created_at:    Date;
}

// ── Repository ────────────────────────────────────────────────────────────────

export class RepoProjectRepository {
  constructor(private readonly db: DatabaseClient) {}

  // ── Repositories ──────────────────────────────────────────────────────────

  async listRepositories(params: {
    workspaceId:          WorkspaceId;
    platform:             string | null;
    monitored:            boolean | null;
    includeArchived:      boolean | null;
    includeDisconnected:  boolean | null;
    nameSearch:           string | null;
    cursorName:           string | null;
    cursorId:             string | null;
    pageSize:             number;
  }): Promise<RepositoryRow[]> {
    const { rows } = await this.db.query<RepositoryRow>(LIST_REPOSITORIES, [
      params.workspaceId,
      params.platform,
      params.monitored,
      params.includeArchived,
      params.nameSearch,
      params.includeDisconnected,
      params.cursorName,
      params.cursorId,
      params.pageSize,
    ]);
    return rows;
  }

  async findRepository(repositoryId: string, workspaceId: WorkspaceId): Promise<RepositoryRow | null> {
    const { rows } = await this.db.query<RepositoryRow>(FIND_REPOSITORY, [repositoryId, workspaceId]);
    return rows[0] ?? null;
  }

  async deleteRepository(
    repositoryId: string,
    workspaceId:  WorkspaceId,
    client:       DatabaseClient = this.db,
  ): Promise<boolean> {
    const { rows } = await client.query<{ id: string }>(DELETE_REPOSITORY, [repositoryId, workspaceId]);
    return rows.length > 0;
  }

  async updateRepository(
    repositoryId: string,
    workspaceId:  WorkspaceId,
    monitored:    boolean,
    client:       DatabaseClient = this.db,
  ): Promise<RepositoryRow | null> {
    const { rows } = await client.query<RepositoryRow>(UPDATE_REPOSITORY, [
      repositoryId,
      workspaceId,
      monitored,
    ]);
    return rows[0] ?? null;
  }

  // ── Projects ──────────────────────────────────────────────────────────────

  async listProjects(params: {
    workspaceId:  WorkspaceId;
    statusFilter: string | null;
    cursorName:   string | null;
    cursorId:     string | null;
    pageSize:     number;
  }): Promise<ProjectRow[]> {
    const { rows } = await this.db.query<ProjectRow>(LIST_PROJECTS, [
      params.workspaceId,
      params.statusFilter,
      params.cursorName,
      params.cursorId,
      params.pageSize,
    ]);
    return rows;
  }

  async findProject(projectId: string, workspaceId: WorkspaceId): Promise<ProjectRow | null> {
    const { rows } = await this.db.query<ProjectRow>(FIND_PROJECT, [projectId, workspaceId]);
    return rows[0] ?? null;
  }

  async insertProject(
    workspaceId:  WorkspaceId,
    name:         string,
    description:  string | null,
    client:       DatabaseClient = this.db,
  ): Promise<ProjectRow> {
    const { rows } = await client.query<ProjectRow>(INSERT_PROJECT, [workspaceId, name, description]);
    return rows[0]!;
  }

  async updateProject(
    projectId:   string,
    workspaceId: WorkspaceId,
    name:        string,
    description: string | null,
    client:      DatabaseClient = this.db,
  ): Promise<ProjectRow | null> {
    const { rows } = await client.query<ProjectRow>(UPDATE_PROJECT, [
      projectId, workspaceId, name, description,
    ]);
    return rows[0] ?? null;
  }

  async archiveProject(
    projectId:   string,
    workspaceId: WorkspaceId,
    client:      DatabaseClient = this.db,
  ): Promise<ProjectRow | null> {
    const { rows } = await client.query<ProjectRow>(ARCHIVE_PROJECT, [projectId, workspaceId]);
    return rows[0] ?? null;
  }

  async scheduleDelete(
    projectId:   string,
    workspaceId: WorkspaceId,
    client:      DatabaseClient = this.db,
  ): Promise<ProjectRow | null> {
    const { rows } = await client.query<ProjectRow>(SCHEDULE_DELETE, [projectId, workspaceId]);
    return rows[0] ?? null;
  }

  async restoreProject(
    projectId:   string,
    workspaceId: WorkspaceId,
    client:      DatabaseClient = this.db,
  ): Promise<ProjectRow | null> {
    const { rows } = await client.query<ProjectRow>(RESTORE_PROJECT, [projectId, workspaceId]);
    return rows[0] ?? null;
  }

  // ── Project Repos ─────────────────────────────────────────────────────────

  async listProjectRepos(projectId: string, workspaceId: WorkspaceId): Promise<ProjectRepoRow[]> {
    const { rows } = await this.db.query<ProjectRepoRow>(LIST_PROJECT_REPOS, [projectId, workspaceId]);
    return rows;
  }

  async insertProjectRepo(
    projectId:    string,
    repositoryId: string,
    addedBy:      string,
    client:       DatabaseClient = this.db,
  ): Promise<void> {
    await client.query(INSERT_PROJECT_REPO, [projectId, repositoryId, addedBy]);
  }

  async deleteProjectRepo(
    projectId:    string,
    repositoryId: string,
    client:       DatabaseClient = this.db,
  ): Promise<void> {
    await client.query(DELETE_PROJECT_REPO, [projectId, repositoryId]);
  }

  // ── Project Members ───────────────────────────────────────────────────────

  async listProjectMembers(projectId: string, workspaceId: WorkspaceId): Promise<ProjectMemberRow[]> {
    const { rows } = await this.db.query<ProjectMemberRow>(LIST_PROJECT_MEMBERS, [projectId, workspaceId]);
    return rows;
  }

  async insertProjectMember(
    projectId:    string,
    membershipId: string,
    addedBy:      string,
    client:       DatabaseClient = this.db,
  ): Promise<void> {
    await client.query(INSERT_PROJECT_MEMBER, [projectId, membershipId, addedBy]);
  }

  async deleteProjectMember(
    projectId:    string,
    membershipId: string,
    client:       DatabaseClient = this.db,
  ): Promise<void> {
    await client.query(DELETE_PROJECT_MEMBER, [projectId, membershipId]);
  }

  // ── Exclusion Rules ───────────────────────────────────────────────────────

  async listExclusionRules(params: {
    workspaceId:        WorkspaceId;
    typeFilter:         string | null;
    scopeFilter:        string | null;
    repositoryIdFilter: string | null;
  }): Promise<ExclusionRuleRow[]> {
    const { rows } = await this.db.query<ExclusionRuleRow>(LIST_EXCLUSION_RULES, [
      params.workspaceId,
      params.typeFilter,
      params.scopeFilter,
      params.repositoryIdFilter,
    ]);
    return rows;
  }

  async insertExclusionRule(
    workspaceId:  WorkspaceId,
    repositoryId: string | null,
    type:         string,
    value:        string,
    description:  string | null,
    createdBy:    string,
    client:       DatabaseClient = this.db,
  ): Promise<ExclusionRuleRow> {
    const { rows } = await client.query<ExclusionRuleRow>(INSERT_EXCLUSION_RULE, [
      workspaceId, repositoryId, type, value, description, createdBy,
    ]);
    return rows[0]!;
  }

  async deleteExclusionRule(
    ruleId:      string,
    workspaceId: WorkspaceId,
    client:      DatabaseClient = this.db,
  ): Promise<ExclusionRuleRow | null> {
    const { rows } = await client.query<ExclusionRuleRow>(DELETE_EXCLUSION_RULE, [ruleId, workspaceId]);
    return rows[0] ?? null;
  }

  async findExclusionRule(ruleId: string, workspaceId: WorkspaceId): Promise<ExclusionRuleRow | null> {
    const { rows } = await this.db.query<ExclusionRuleRow>(FIND_EXCLUSION_RULE, [ruleId, workspaceId]);
    return rows[0] ?? null;
  }
}
