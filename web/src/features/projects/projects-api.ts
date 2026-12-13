import { useQuery, useQueryClient } from '@tanstack/react-query';
import { apiGet, apiPost, apiPatch, apiDelete } from '@/lib/api-client';
import { qk } from '@/lib/query-keys';
import { useToastStore } from '@/lib/toast';
import type {
  AddProjectMemberBody,
  AddProjectRepoBody,
  CreateProjectBody,
  ProjectListResponse,
  ProjectMemberResponse,
  ProjectRepoResponse,
  ProjectResponse,
  UpdateProjectBody,
  ListProjectsQuery,
} from '@/types/api';

export const projectsApi = {
  list: (ws: string, query: ListProjectsQuery, signal?: AbortSignal) =>
    apiGet<ProjectListResponse>(
      `/workspaces/${ws}/projects`,
      { status: query.status, cursor: query.cursor, page_size: query.page_size },
      signal,
    ),
  get: (ws: string, id: string, signal?: AbortSignal) =>
    apiGet<ProjectResponse>(`/workspaces/${ws}/projects/${id}`, undefined, signal),
  create: (ws: string, body: CreateProjectBody) =>
    apiPost<ProjectResponse>(`/workspaces/${ws}/projects`, body),
  update: (ws: string, id: string, body: UpdateProjectBody) =>
    apiPatch<ProjectResponse>(`/workspaces/${ws}/projects/${id}`, body),
  archive: (ws: string, id: string) =>
    apiPost<ProjectResponse>(`/workspaces/${ws}/projects/${id}/archive`),
  restore: (ws: string, id: string) =>
    apiPost<ProjectResponse>(`/workspaces/${ws}/projects/${id}/restore`),
  members: (ws: string, id: string, signal?: AbortSignal) =>
    apiGet<{ items: ProjectMemberResponse[] }>(`/workspaces/${ws}/projects/${id}/members`, undefined, signal),
  addMember: (ws: string, id: string, body: AddProjectMemberBody) =>
    apiPost<ProjectMemberResponse>(`/workspaces/${ws}/projects/${id}/members`, body),
  removeMember: (ws: string, id: string, membershipId: string) =>
    apiDelete<void>(`/workspaces/${ws}/projects/${id}/members/${membershipId}`),
  repos: (ws: string, id: string, signal?: AbortSignal) =>
    apiGet<{ items: ProjectRepoResponse[] }>(`/workspaces/${ws}/projects/${id}/repositories`, undefined, signal),
  addRepo: (ws: string, id: string, body: AddProjectRepoBody) =>
    apiPost<ProjectRepoResponse>(`/workspaces/${ws}/projects/${id}/repositories`, body),
  removeRepo: (ws: string, id: string, repositoryId: string) =>
    apiDelete<void>(`/workspaces/${ws}/projects/${id}/repositories/${repositoryId}`),
};

export function useProjects(ws: string, status?: 'active' | 'archived' | 'pending_delete') {
  return useQuery({
    queryKey: qk.projects(ws, { status }),
    queryFn: ({ signal }) => projectsApi.list(ws, { status, page_size: 100 }, signal),
  });
}

export function useProject(ws: string, id: string) {
  return useQuery({ queryKey: qk.project(ws, id), queryFn: ({ signal }) => projectsApi.get(ws, id, signal) });
}

export function useProjectMembers(ws: string, id: string) {
  return useQuery({
    queryKey: qk.projectMembers(ws, id),
    queryFn: ({ signal }) => projectsApi.members(ws, id, signal),
  });
}

export function useProjectRepos(ws: string, id: string) {
  return useQuery({
    queryKey: qk.projectRepos(ws, id),
    queryFn: ({ signal }) => projectsApi.repos(ws, id, signal),
  });
}

/** Helper that invalidates all project-related caches for a workspace. */
export function useInvalidateProjects(ws: string) {
  const qc = useQueryClient();
  const notify = useToastStore((s) => s.push);
  return {
    invalidate: (extra?: { id?: string }) => {
      qc.invalidateQueries({ queryKey: ['workspaces', ws, 'projects'] });
      if (extra?.id) {
        qc.invalidateQueries({ queryKey: qk.project(ws, extra.id) });
        qc.invalidateQueries({ queryKey: qk.projectMembers(ws, extra.id) });
        qc.invalidateQueries({ queryKey: qk.projectRepos(ws, extra.id) });
      }
    },
    toast: notify,
  };
}
