import { useQuery } from '@tanstack/react-query';
import { apiGet, apiPost, apiPatch } from '@/lib/api-client';
import { qk } from '@/lib/query-keys';
import type {
  CreateWorkspaceBody,
  PatchWorkspaceFlagsBody,
  UpdateWorkspaceBody,
  WorkspaceFlagsResponse,
  WorkspaceListItem,
  WorkspaceResponse,
  WorkspaceSettingsResponse,
} from '@/types/api';

export const workspacesApi = {
  list: () => apiGet<{ items: WorkspaceListItem[] }>('/workspaces'),
  get: (id: string, signal?: AbortSignal) =>
    apiGet<WorkspaceSettingsResponse | WorkspaceListItem>(`/workspaces/${id}`, undefined, signal),
  create: (body: CreateWorkspaceBody) => apiPost<WorkspaceListItem>('/workspaces', body),
  update: (id: string, body: UpdateWorkspaceBody) =>
    apiPatch<WorkspaceResponse>(`/workspaces/${id}`, body),
  updateFlags: (id: string, body: PatchWorkspaceFlagsBody) =>
    apiPatch<WorkspaceFlagsResponse>(`/workspaces/${id}/flags`, body),
};

export function useWorkspaces() {
  return useQuery({
    queryKey: qk.workspaces,
    queryFn: workspacesApi.list,
  });
}

export function useWorkspaceDetail(workspaceId: string) {
  return useQuery({
    queryKey: qk.workspaceSettings(workspaceId),
    queryFn: ({ signal }) => workspacesApi.get(workspaceId, signal),
  });
}

/** Type guard: the settings response (admin/manager) carries flags + status. */
export function isWorkspaceSettings(
  r: WorkspaceSettingsResponse | WorkspaceListItem | undefined,
): r is WorkspaceSettingsResponse {
  return !!r && 'flags' in r && r.flags !== undefined;
}
