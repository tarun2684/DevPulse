import { Card } from '@/components/ui/Card';
import { Icon } from '@/components/ui/Icon';
import { Badge } from '@/components/ui/Badge';
import { Spinner } from '@/components/ui/Spinner';
import { ErrorState } from '@/components/shared/States';
import { useTodayPulse } from './dashboard-api';
import { formatDate } from '@/lib/format';
import type { TodayPulseInsightItem } from '@/types/api';

const SEVERITY: Record<TodayPulseInsightItem['severity'], { tone: 'info' | 'warning' | 'danger'; icon: 'info' | 'alert' | 'alert' }> = {
  info: { tone: 'info', icon: 'info' },
  warning: { tone: 'warning', icon: 'alert' },
  critical: { tone: 'danger', icon: 'alert' },
};

export function TodayPulseCard({ workspaceId }: { workspaceId: string }) {
  const { data, isLoading, isError, refetch } = useTodayPulse(workspaceId);
  const insights = Array.isArray(data?.insights) ? data.insights : [];

  return (
    <Card className="overflow-hidden">
      <div className="flex items-center justify-between border-b border-border px-5 py-4">
        <div className="flex items-center gap-2.5">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary-soft text-primary">
            <Icon name="activity" size={18} />
          </span>
          <div>
            <h3 className="text-sm font-semibold text-text">Today's Pulse</h3>
            <p className="text-xs text-muted-2">Workspace-level summary for {data ? formatDate(data.date) : 'today'}</p>
          </div>
        </div>
        {data?.narrative_confidence === 'ai' && (
          <Badge tone="primary"><Icon name="sparkles" size={12} className="mr-1" />AI summary</Badge>
        )}
      </div>

      <div className="p-5">
        {isLoading && <div className="flex justify-center py-8"><Spinner /></div>}
        {isError && <ErrorState onRetry={() => refetch()} message="We couldn't load today's pulse." />}
        {data && !isLoading && !isError && (
          <>
            {data.narrative && (
              <p className="rounded-xl bg-surface-2 px-4 py-3 text-sm text-text">{data.narrative}</p>
            )}
            {insights.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-2">
                No insights yet for today. Activity will appear here as it's processed.
              </p>
            ) : (
              <ul className="mt-3 flex flex-col gap-2">
                {insights.map((insight) => {
                  const s = SEVERITY[insight.severity] ?? SEVERITY.info;
                  return (
                    <li key={insight.id} className="flex items-start gap-2.5 rounded-xl border border-border px-3.5 py-2.5">
                      <span className="mt-0.5 text-muted-2">
                        <Icon name={s.icon} size={16} />
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="text-sm text-text">{insight.body}</p>
                        <div className="mt-1 flex items-center gap-2">
                          <Badge tone={s.tone}>{insight.severity}</Badge>
                          <span className="text-xs text-muted-2">confidence: {insight.confidence}</span>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        )}
      </div>
    </Card>
  );
}
