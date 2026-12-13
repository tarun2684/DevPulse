import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useWorkspace } from '@/auth/WorkspaceContext';
import { useWorkspaceDetail, workspacesApi, isWorkspaceSettings } from './workspaces-api';
import { qk } from '@/lib/query-keys';
import { PageHeader } from '@/components/shared/PageHeader';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Field, Input, Select, Checkbox, Toggle } from '@/components/ui/Field';
import { Badge } from '@/components/ui/Badge';
import { FullSpinner } from '@/components/ui/Spinner';
import { ErrorState } from '@/components/shared/States';
import { formatDateTime, weekdayLabel } from '@/lib/format';
import { toast } from '@/lib/toast';
import { apiErrorMessage } from '@/components/shared/States';
import type { UpdateWorkspaceBody, WorkspaceSettingsResponse, WorkspaceListItem } from '@/types/api';

const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7];

type Settings = WorkspaceSettingsResponse | WorkspaceListItem;

export function WorkspaceSettingsPage() {
  const ws = useWorkspace();
  const isAdmin = ws.role === 'admin';
  const qc = useQueryClient();
  const { data, isLoading, isError, refetch } = useWorkspaceDetail(ws.workspaceId);
  const detail = data as Settings | undefined;

  const [draft, setDraft] = useState<UpdateWorkspaceBody>({});
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!detail) return;
    setDraft({
      name: detail.name,
      timezone: detail.timezone,
      industry_tag: detail.industry_tag,
      retention_months: detail.retention_months,
      working_days: detail.working_days,
      daily_report_time: detail.daily_report_time,
      weekly_digest_day: detail.weekly_digest_day,
      report_channels: detail.report_channels as ('email' | 'in_app')[],
      weekend_skip: detail.weekend_skip,
      pseudonymise: detail.pseudonymise,
    });
  }, [detail]);

  const dirty = useMemo(() => {
    if (!detail) return false;
    return (Object.keys(draft) as (keyof UpdateWorkspaceBody)[]).some((k) => {
      const a = draft[k];
      const b = (detail as unknown as Record<string, unknown>)[k as string];
      if (Array.isArray(a) && Array.isArray(b)) return JSON.stringify(a) !== JSON.stringify(b);
      return a !== b;
    });
  }, [draft, detail]);

  const update = useMutation({
    mutationFn: (body: UpdateWorkspaceBody) => workspacesApi.update(ws.workspaceId, body),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.workspaceSettings(ws.workspaceId) });
      toast.success('Workspace settings saved');
    },
    onError: (err) => setError(apiErrorMessage(err, 'Could not save settings.')),
  });

  const onSave = () => {
    if (!detail) return;
    setError(null);
    // Send only changed fields.
    const body: UpdateWorkspaceBody = {};
    (Object.keys(draft) as (keyof UpdateWorkspaceBody)[]).forEach((k) => {
      const a = draft[k];
      const b = (detail as unknown as Record<string, unknown>)[k as string];
      if (Array.isArray(a) && Array.isArray(b)) {
        if (JSON.stringify(a) !== JSON.stringify(b)) body[k] = a as never;
      } else if (a !== b) {
        body[k] = a as never;
      }
    });
    if (Object.keys(body).length === 0) return;
    update.mutate(body);
  };

  if (isLoading) return <FullSpinner label="Loading workspace settings" />;
  if (isError || !detail) return <ErrorState onRetry={() => refetch()} />;

  const flags = isWorkspaceSettings(detail) ? detail.flags : undefined;

  return (
    <div>
      <PageHeader
        breadcrumb={[{ label: ws.name, to: `/w/${ws.workspaceId}/dashboard` }, { label: 'Settings' }]}
        title="Workspace settings"
        description={isAdmin ? 'Configuration for reports, retention, and privacy.' : 'Read-only view of workspace configuration.'}
        actions={
          isAdmin && dirty ? (
            <>
              <Button variant="secondary" onClick={() => setDraft({})} disabled={update.isPending}>
                Reset
              </Button>
              <Button onClick={onSave} loading={update.isPending}>
                Save changes
              </Button>
            </>
          ) : undefined
        }
      />
      {error && (
        <div className="mb-4 rounded-xl border border-danger-soft bg-danger-soft px-3.5 py-2.5 text-sm text-danger-fg">
          {error}
        </div>
      )}

      <div className="grid gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader title="General" />
          <CardBody className="flex flex-col gap-4">
            <Field label="Workspace name" htmlFor="name">
              <Input id="name" value={draft.name ?? ''} disabled={!isAdmin} onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))} />
            </Field>
            <Field label="Slug" htmlFor="slug" hint="Immutable URL identifier.">
              <Input id="slug" value={detail.slug} disabled />
            </Field>
            <Field label="Timezone" htmlFor="tz">
              <Input id="tz" value={draft.timezone ?? ''} disabled={!isAdmin} onChange={(e) => setDraft((d) => ({ ...d, timezone: e.target.value }))} />
            </Field>
            <Field label="Industry tag" htmlFor="industry" hint="Pass null to clear.">
              <Input
                id="industry"
                value={draft.industry_tag ?? ''}
                disabled={!isAdmin}
                placeholder="—"
                onChange={(e) => setDraft((d) => ({ ...d, industry_tag: e.target.value || null }))}
              />
            </Field>
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Reports & retention" />
          <CardBody className="flex flex-col gap-4">
            <Field label="Retention (months)" htmlFor="retention" hint="3–24 months.">
              <Input
                id="retention"
                type="number"
                min={3}
                max={24}
                disabled={!isAdmin}
                value={String(draft.retention_months ?? 6)}
                onChange={(e) => setDraft((d) => ({ ...d, retention_months: Number(e.target.value) }))}
              />
            </Field>
            <Field label="Working days" hint="Days the team works.">
              <div className="flex flex-wrap gap-2">
                {WEEKDAYS.map((d) => {
                  const checked = (draft.working_days ?? []).includes(d);
                  return (
                    <Checkbox
                      key={d}
                      checked={checked}
                      disabled={!isAdmin}
                      label={weekdayLabel(d)}
                      onChange={(v) =>
                        setDraft((s) => ({
                          ...s,
                          working_days: v
                            ? [...(s.working_days ?? []), d]
                            : (s.working_days ?? []).filter((x) => x !== d),
                        }))
                      }
                    />
                  );
                })}
              </div>
            </Field>
            <div className="grid grid-cols-2 gap-4">
              <Field label="Daily report time" htmlFor="daily" hint="HH:MM, local tz.">
                <Input id="daily" type="time" disabled={!isAdmin} value={draft.daily_report_time ?? '09:00'} onChange={(e) => setDraft((d) => ({ ...d, daily_report_time: e.target.value }))} />
              </Field>
              <Field label="Weekly digest day" htmlFor="weekly">
                <Select id="weekly" disabled={!isAdmin} value={String(draft.weekly_digest_day ?? 5)} onChange={(e) => setDraft((d) => ({ ...d, weekly_digest_day: Number(e.target.value) }))}>
                  {WEEKDAYS.map((d) => (
                    <option key={d} value={d}>{weekdayLabel(d)}</option>
                  ))}
                </Select>
              </Field>
            </div>
            <Field label="Report channels" hint="At least one.">
              <div className="flex gap-4">
                {(['email', 'in_app'] as const).map((c) => (
                  <Checkbox
                    key={c}
                    checked={(draft.report_channels ?? []).includes(c)}
                    disabled={!isAdmin}
                    label={c === 'email' ? 'Email' : 'In-app'}
                    onChange={(v) =>
                      setDraft((s) => ({
                        ...s,
                        report_channels: v
                          ? [...(s.report_channels ?? []), c]
                          : (s.report_channels ?? []).filter((x) => x !== c),
                      }))
                    }
                  />
                ))}
              </div>
            </Field>
            <div className="flex items-center justify-between rounded-xl border border-border bg-surface-2 px-4 py-3">
              <div>
                <p className="text-sm font-medium text-text">Skip reports on quiet days</p>
                <p className="text-xs text-muted-2">Suppress the daily report when there's no team activity.</p>
              </div>
              <Toggle checked={!!draft.weekend_skip} disabled={!isAdmin} onChange={(v) => setDraft((d) => ({ ...d, weekend_skip: v }))} />
            </div>
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Privacy" description="Pseudonymise replaces developer names on all output surfaces." />
          <CardBody>
            <div className="flex items-center justify-between rounded-xl border border-border bg-surface-2 px-4 py-3">
              <div>
                <p className="text-sm font-medium text-text">Pseudonymise names</p>
                <p className="text-xs text-muted-2">Managed here and mirrored by the feature flag.</p>
              </div>
              <Toggle checked={!!draft.pseudonymise} disabled={!isAdmin} onChange={(v) => setDraft((d) => ({ ...d, pseudonymise: v }))} />
            </div>
            {flags && (
              <div className="mt-4 flex flex-wrap gap-2">
                <Badge tone={flags.leaderboardEnabled ? 'success' : 'neutral'}>Leaderboard {flags.leaderboardEnabled ? 'on' : 'off'}</Badge>
                <Badge tone={flags.developerCardEnabled ? 'success' : 'neutral'}>Developer card {flags.developerCardEnabled ? 'on' : 'off'}</Badge>
              </div>
            )}
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Metadata" />
          <CardBody className="flex flex-col gap-3 text-sm">
            <Row label="Workspace ID" value={<code className="text-xs text-muted">{detail.id}</code>} />
            <Row label="Created" value={formatDateTime(detail.created_at)} />
            <Row label="Updated" value={formatDateTime(detail.updated_at)} />
            {isWorkspaceSettings(detail) && (
              <>
                <Row label="Status" value={<Badge tone={detail.status === 'active' ? 'success' : 'danger'} dot>{detail.status}</Badge>} />
                <Row label="Holidays this year" value={String(detail.holiday_count_this_year)} />
              </>
            )}
          </CardBody>
        </Card>
      </div>
    </div>
  );
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 border-b border-border pb-3 last:border-0 last:pb-0">
      <span className="text-muted-2">{label}</span>
      <span className="text-right text-text">{value}</span>
    </div>
  );
}
