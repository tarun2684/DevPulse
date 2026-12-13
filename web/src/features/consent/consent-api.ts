import { useQuery, useQueryClient } from '@tanstack/react-query';
import { apiGet, apiPatch, apiPost } from '@/lib/api-client';
import { qk } from '@/lib/query-keys';
import type {
  ConsentAuditTimelineResponse,
  ConsentListQuery,
  ConsentListResponse,
  ConsentStateResponse,
  ResendConsentInvitationResponse,
  UpdateConsentBody,
} from '@/types/api';

export const consentApi = {
  states: (ws: string, query: ConsentListQuery, signal?: AbortSignal) =>
    apiGet<ConsentListResponse>(
      `/workspaces/${ws}/consent-states`,
      { state: query.state, cursor: query.cursor, limit: query.limit },
      signal,
    ),
  resend: (ws: string, membershipId: string) =>
    apiPost<ResendConsentInvitationResponse>(`/workspaces/${ws}/memberships/${membershipId}/resend-consent-invitation`),
  audit: (ws: string, membershipId: string, signal?: AbortSignal) =>
    apiGet<ConsentAuditTimelineResponse>(`/workspaces/${ws}/memberships/${membershipId}/consent-audit`, undefined, signal),
  get: (ws: string, membershipId: string, signal?: AbortSignal) =>
    apiGet<ConsentStateResponse>(`/workspaces/${ws}/memberships/${membershipId}/consent`, undefined, signal),
  update: (ws: string, membershipId: string, body: UpdateConsentBody) =>
    apiPatch<ConsentStateResponse>(`/workspaces/${ws}/memberships/${membershipId}/consent`, body),
};

export function useConsentStates(ws: string, query: ConsentListQuery) {
  return useQuery({
    queryKey: qk.consentStates(ws, { state: query.state }),
    queryFn: ({ signal }) => consentApi.states(ws, { limit: 100, ...query }, signal),
  });
}

export function useConsentAudit(ws: string, membershipId: string, enabled = true) {
  return useQuery({
    queryKey: qk.consentAudit(ws, membershipId),
    queryFn: ({ signal }) => consentApi.audit(ws, membershipId, signal),
    enabled: !!membershipId && enabled,
  });
}

export function useMyConsent(ws: string, membershipId: string) {
  return useQuery({
    queryKey: qk.myConsent(ws, membershipId),
    queryFn: ({ signal }) => consentApi.get(ws, membershipId, signal),
    enabled: !!membershipId,
  });
}

export function useInvalidateConsent(ws: string) {
  const qc = useQueryClient();
  return (membershipId?: string) => {
    qc.invalidateQueries({ queryKey: ['workspaces', ws, 'consent-states'] });
    if (membershipId) {
      qc.invalidateQueries({ queryKey: qk.myConsent(ws, membershipId) });
      qc.invalidateQueries({ queryKey: qk.consentAudit(ws, membershipId) });
    }
  };
}
