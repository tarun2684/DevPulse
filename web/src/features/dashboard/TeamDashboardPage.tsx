import { useMemo, useState } from 'react';
import { useWorkspace } from '@/auth/WorkspaceContext';
import { useTeamKpis } from './dashboard-api';
import { useProjects } from '@/features/projects/projects-api';
import { TodayPulseCard } from './TodayPulseCard';
import { BusFactorChart } from './BusFactorChart';
import { IntentDistributionChart } from './IntentDistributionChart';
import { PageHeader } from '@/components/shared/PageHeader';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { StatCard } from '@/components/shared/StatCard';
import { Select, Field } from '@/components/ui/Field';
import { Button } from '@/components/ui/Button';
import { FullSpinner } from '@/components/ui/Spinner';
import { ErrorState, ForbiddenState } from '@/components/shared/States';
import { formatCompact, formatDuration, formatLines, formatPercent, isoDateDaysAgo, todayISODate } from '@/lib/format';

const MAX_RANGE = 365;

export function TeamDashboardPage() {
  const ws = useWorkspace();
  const [from, setFrom] = useState(isoDateDaysAgo(30));
  const [to, setTo] = useState(todayISODate());
  const [projectId, setProjectId] = useState<string>('');

  const rangeDays = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
  const rangeValid = rangeDays >= 0 && rangeDays <= MAX_RANGE;

  const projects = useProjects(ws.workspaceId, 'active');

  const kpis = useTeamKpis(ws.workspaceId, from, to, projectId || null);

  const lastBusFactor = useMemo(() => {
    const trend = kpis.data?.bus_factor_trend ?? [];
    for (let i = trend.length - 1; i >= 0; i--) if (trend[i].bus_factor !== null) return trend[i].bus_factor;
    return null;
  }, [kpis.data]);

  const setRange = (days: number) => {
    setTo(todayISODate());
    setFrom(isoDateDaysAgo(days));
  };

  if (kpis.error && (kpis.error as { status?: number }).status === 403) {
    return (
      <div>
        <PageHeader title="Team Dashboard" description="Anonymous team KPI rollup." />
        <Card><ForbiddenState message="The team dashboard is available to admins and managers." /></Card>
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        title="Team Dashboard"
        description="Anonymous, workspace-level engineering metrics. Not individual developer data."
      />

      <Card className="mb-5">
        <CardBody className="flex flex-wrap items-end gap-4">
          <Field label="From" htmlFor="from" className="w-36">
            <input id="from" type="date" className="input" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
          </Field>
          <Field label="To" htmlFor="to" className="w-36">
            <input id="to" type="date" className="input" value={to} min={from} max={todayISODate()} onChange={(e) => setTo(e.target.value)} />
          </Field>
          <div className="flex gap-1.5">
            <Button size="sm" variant="ghost" onClick={() => setRange(7)}>7d</Button>
            <Button size="sm" variant="ghost" onClick={() => setRange(30)}>30d</Button>
            <Button size="sm" variant="ghost" onClick={() => setRange(90)}>90d</Button>
          </div>
          {projects.data && projects.data.items.length > 0 && (
            <Field label="Project" htmlFor="proj" className="ml-auto w-56">
              <Select id="proj" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                <option value="">All projects</option>
                {projects.data.items.map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </Select>
            </Field>
          )}
          {!rangeValid && (
            <p className="w-full text-xs text-danger">
              The range must be valid and span at most {MAX_RANGE} days.
            </p>
          )}
        </CardBody>
      </Card>

      {rangeValid && kpis.isLoading && <FullSpinner label="Loading team metrics" />}
      {rangeValid && kpis.isError && <ErrorState message="We couldn't load team metrics for this range." onRetry={() => kpis.refetch()} />}

      {rangeValid && kpis.data && (
        <>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
            <StatCard label="Total commits" value={formatCompact(kpis.data.total_commits)} icon="activity" tone="primary" />
            <StatCard label="Lines changed" value={formatLines(kpis.data.total_lines_changed)} icon="refresh" tone="info" />
            <StatCard label="Active days" value={formatPercent(kpis.data.active_days_percentage)} icon="calendar" tone="success" hint="of the selected range" />
            <StatCard label="Bus factor" value={lastBusFactor ?? '—'} icon="users" tone="warning" hint="latest in range" />
            <StatCard label="Collaboration density" value={kpis.data.collaboration_density_score ?? '—'} icon="link" tone="neutral" />
            <StatCard label="Avg PR cycle time" value={formatDuration(kpis.data.avg_pr_cycle_time_seconds)} icon="clock" tone="info" />
            <StatCard label="PR merge rate" value={formatPercent(kpis.data.pr_merge_rate)} icon="check" tone="success" />
            <StatCard
              label="Team commit context"
              value={kpis.data.team_commit_context_score_average ?? '—'}
              icon="sparkles"
              tone="primary"
              hint={`based on ${kpis.data.eligible_ccs_developer_count} developer(s)`}
            />
          </div>

          <div className="mt-5 grid gap-5 lg:grid-cols-3">
            <Card className="lg:col-span-2">
              <CardHeader title="Bus factor trend" description="Knowledge concentration across the selected range." />
              <CardBody>
                <BusFactorChart data={kpis.data.bus_factor_trend ?? []} />
              </CardBody>
            </Card>
            <Card>
              <CardHeader title="Commit intent" description="How commits are classified." />
              <CardBody>
                <IntentDistributionChart data={kpis.data.commit_intent_distribution ?? null} />
              </CardBody>
            </Card>
          </div>

          <div className="mt-5">
            <TodayPulseCard workspaceId={ws.workspaceId} />
          </div>
        </>
      )}
    </div>
  );
}
