import { apiGet, apiPost, apiDelete } from '@/lib/api-client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { qk } from '@/lib/query-keys';
import type {
  AcceptInvitationBody,
  AcceptInvitationResponse,
  BulkInviteResponse,
  CreateInvitationBody,
  InvitationListResponse,
} from '@/types/api';

export const invitationsApi = {
  create: (workspaceId: string, body: CreateInvitationBody) =>
    apiPost<BulkInviteResponse | { id: string; status: string }>(
      `/workspaces/${workspaceId}/invitations`,
      body,
    ),
  list: (workspaceId: string, signal?: AbortSignal) =>
    apiGet<InvitationListResponse>(`/workspaces/${workspaceId}/invitations`, undefined, signal),
  revoke: (workspaceId: string, invitationId: string) =>
    apiDelete<void>(`/workspaces/${workspaceId}/invitations/${invitationId}`),
  resend: (workspaceId: string, invitationId: string) =>
    apiPost<void>(`/workspaces/${workspaceId}/invitations/${invitationId}/resend`),
  accept: (body: AcceptInvitationBody) =>
    apiPost<AcceptInvitationResponse>(`/invitations/${encodeURIComponent(body.token)}/accept`, body),
};

export function useInvitations(workspaceId: string) {
  return useQuery({
    queryKey: qk.invitations(workspaceId),
    queryFn: ({ signal }) => invitationsApi.list(workspaceId, signal),
  });
}

export function useInvalidateInvitations(workspaceId: string) {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: qk.invitations(workspaceId) });
}
