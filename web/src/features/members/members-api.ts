import { useQuery, useQueryClient } from '@tanstack/react-query';
import { apiGet, apiPatch, apiPost, apiDelete } from '@/lib/api-client';
import { qk } from '@/lib/query-keys';
import type {
  AddGitIdentityBody,
  CreateLeaveBody,
  GitIdentityResponse,
  LeaveListResponse,
  MemberDetailResponse,
  MemberListQuery,
  MemberListResponse,
  PatchMemberBody,
  PatchMemberResponse,
  RemoveMemberResponse,
  ReinviteResponse,
  TransferAdminBody,
  TransferAdminResponse,
} from '@/types/api';

function listQuery(q: MemberListQuery): Record<string, string | number | boolean | undefined> {
  return {
    role: q.role,
    status: q.status,
    consent_state: q.consent_state,
    hasLinkedIdentities: q.hasLinkedIdentities === undefined ? undefined : String(q.hasLinkedIdentities),
    cursor: q.cursor,
    limit: q.limit,
  };
}

export const membersApi = {
  list: (ws: string, query: MemberListQuery, signal?: AbortSignal) =>
    apiGet<MemberListResponse>(`/workspaces/${ws}/members`, listQuery(query), signal),
  get: (ws: string, id: string, signal?: AbortSignal) =>
    apiGet<MemberDetailResponse>(`/workspaces/${ws}/memberships/${id}`, undefined, signal),
  patch: (ws: string, id: string, body: PatchMemberBody) =>
    apiPatch<PatchMemberResponse>(`/workspaces/${ws}/memberships/${id}`, body),
  remove: (ws: string, id: string) =>
    apiDelete<RemoveMemberResponse>(`/workspaces/${ws}/memberships/${id}`),
  reinvite: (ws: string, id: string) =>
    apiPost<ReinviteResponse>(`/workspaces/${ws}/memberships/${id}/reinvite`),
  transferAdmin: (ws: string, body: TransferAdminBody) =>
    apiPost<TransferAdminResponse>(`/workspaces/${ws}/transfer-admin`, body),
  listLeave: (ws: string, membershipId: string, signal?: AbortSignal) =>
    apiGet<LeaveListResponse>(`/workspaces/${ws}/memberships/${membershipId}/leave`, undefined, signal),
  logLeave: (ws: string, membershipId: string, body: CreateLeaveBody) =>
    apiPost<unknown>(`/workspaces/${ws}/memberships/${membershipId}/leave`, body),
  deleteLeave: (ws: string, leaveId: string) =>
    apiDelete<void>(`/workspaces/${ws}/leave/${leaveId}`),
  listGitIdentities: (ws: string, membershipId: string, signal?: AbortSignal) =>
    apiGet<{ items: GitIdentityResponse[] }>(`/workspaces/${ws}/memberships/${membershipId}/git-identities`, undefined, signal),
  addGitIdentity: (ws: string, membershipId: string, body: AddGitIdentityBody) =>
    apiPost<GitIdentityResponse>(`/workspaces/${ws}/memberships/${membershipId}/git-identities`, body),
  removeGitIdentity: (ws: string, gitIdentityId: string) =>
    apiDelete<void>(`/workspaces/${ws}/git-identities/${gitIdentityId}`),
};

export function useMembers(ws: string, query: MemberListQuery, enabled = true) {
  return useQuery({
    queryKey: qk.members(ws, { role: query.role, status: query.status, consent: query.consent_state, git: query.hasLinkedIdentities }),
    queryFn: ({ signal }) => membersApi.list(ws, { limit: 100, ...query }, signal),
    enabled,
  });
}

export function useMember(ws: string, id: string) {
  return useQuery({ queryKey: qk.member(ws, id), queryFn: ({ signal }) => membersApi.get(ws, id, signal) });
}

export function useGitIdentities(ws: string, membershipId: string) {
  return useQuery({
    queryKey: qk.gitIdentities(ws, membershipId),
    queryFn: ({ signal }) => membersApi.listGitIdentities(ws, membershipId, signal),
    enabled: !!membershipId,
  });
}

export function useLeave(ws: string, membershipId: string) {
  return useQuery({
    queryKey: qk.leave(ws, membershipId),
    queryFn: ({ signal }) => membersApi.listLeave(ws, membershipId, signal),
    enabled: !!membershipId,
  });
}

export function useInvalidateMembers(ws: string) {
  const qc = useQueryClient();
  return (membershipId?: string) => {
    qc.invalidateQueries({ queryKey: ['workspaces', ws, 'members'] });
    if (membershipId) qc.invalidateQueries({ queryKey: qk.member(ws, membershipId) });
  };
}
