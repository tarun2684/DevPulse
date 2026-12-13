import { useQuery } from '@tanstack/react-query';
import { apiGet } from '@/lib/api-client';
import { qk } from '@/lib/query-keys';
import type { TodayPulseResponse, TeamKpiResponse } from '@/types/api';

export const dashboardApi = {
  teamKpis: (ws: string, from: string, to: string, projectId: string | null, signal?: AbortSignal) =>
    apiGet<TeamKpiResponse>(
      `/workspaces/${ws}/dashboard/team`,
      { from, to, ...(projectId ? { project_id: projectId } : {}) },
      signal,
    ),
  todayPulse: (ws: string, signal?: AbortSignal) =>
    apiGet<TodayPulseResponse>(`/workspaces/${ws}/dashboard/team/today-pulse`, undefined, signal),
};

export function useTeamKpis(ws: string, from: string, to: string, projectId: string | null) {
  return useQuery({
    queryKey: qk.teamKpis(ws, from, to, projectId),
    queryFn: ({ signal }) => dashboardApi.teamKpis(ws, from, to, projectId, signal),
    enabled: !!ws && !!from && !!to,
  });
}

export function useTodayPulse(ws: string) {
  return useQuery({
    queryKey: qk.todayPulse(ws),
    queryFn: ({ signal }) => dashboardApi.todayPulse(ws, signal),
    refetchInterval: 60_000,
  });
}
