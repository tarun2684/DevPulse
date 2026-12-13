import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useWorkspace } from '@/auth/WorkspaceContext';
import { useWorkspaceDetail, workspacesApi, isWorkspaceSettings } from './workspaces-api';
import { qk } from '@/lib/query-keys';
import { PageHeader } from '@/components/shared/PageHeader';
import { Card } from '@/components/ui/Card';
import { Toggle } from '@/components/ui/Field';
import { FullSpinner } from '@/components/ui/Spinner';
import { ErrorState } from '@/components/shared/States';
import { toast } from '@/lib/toast';
import { formatDateTime } from '@/lib/format';
import { apiErrorMessage } from '@/components/shared/States';

export function WorkspaceFlagsPage() {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const { data, isLoading, isError, refetch } = useWorkspaceDetail(ws.workspaceId);
  const flags = isWorkspaceSettings(data) ? data.flags : undefined;

  const update = useMutation({
    mutationFn: (body: { pseudonymiseNames?: boolean; leaderboardEnabled?: boolean; developerCardEnabled?: boolean }) =>
      workspacesApi.updateFlags(ws.workspaceId, body),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.workspaceSettings(ws.workspaceId) });
      toast.success('Feature flag updated');
    },
    onError: (err) => toast.error(apiErrorMessage(err, 'Could not update the flag.')),
  });

  const toggle = (key: 'pseudonymiseNames' | 'leaderboardEnabled' | 'developerCardEnabled', value: boolean) =>
    update.mutate({ [key]: value });

  if (isLoading) return <FullSpinner label="Loading feature flags" />;
  if (isError) return <ErrorState onRetry={() => refetch()} />;
  if (!flags) return <ErrorState title="Not available" message="Feature flags are visible to admins and managers only." />;

  const rows = [
    {
      key: 'pseudonymiseNames' as const,
      title: 'Pseudonymise names',
      desc: 'Replace developer names with stable pseudonyms across all output surfaces.',
      tone: 'warning' as const,
    },
    {
      key: 'leaderboardEnabled' as const,
      title: 'Leaderboard',
      desc: 'When off, the leaderboard dashboard is hidden (returns FEATURE_DISABLED).',
      tone: 'info' as const,
    },
    {
      key: 'developerCardEnabled' as const,
      title: 'Developer daily card',
      desc: 'Include the per-developer card in generated reports.',
      tone: 'neutral' as const,
    },
  ];

  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader
        breadcrumb={[{ label: ws.name, to: `/w/${ws.workspaceId}/dashboard` }, { label: 'Feature flags' }]}
        title="Feature flags"
        description="Toggle workspace-wide features. Each change is recorded in the audit log."
      />
      <Card>
        <div className="flex flex-col divide-y divide-border">
          {rows.map((r) => (
            <div key={r.key} className="flex items-center justify-between gap-4 p-5">
              <div className="min-w-0">
                <p className="text-sm font-medium text-text">{r.title}</p>
                <p className="mt-0.5 text-sm text-muted">{r.desc}</p>
              </div>
              <Toggle
                checked={!!flags[r.key]}
                disabled={update.isPending}
                onChange={(v) => toggle(r.key, v)}
                label={r.title}
              />
            </div>
          ))}
        </div>
        {flags.updatedAt && (
          <div className="border-t border-border px-5 py-3 text-xs text-muted-2">
            Last changed {formatDateTime(flags.updatedAt)}
          </div>
        )}
      </Card>
    </div>
  );
}
