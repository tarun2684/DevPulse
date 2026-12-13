import type { CommitIntentDistribution } from '@/types/api';
import { EmptyState } from '@/components/ui/EmptyState';

const ORDER: { key: keyof CommitIntentDistribution; label: string; color: string }[] = [
  { key: 'feature',      label: 'Feature',      color: 'var(--primary)' },
  { key: 'bugfix',       label: 'Bugfix',        color: 'var(--danger)' },
  { key: 'refactor',     label: 'Refactor',      color: 'var(--info)' },
  { key: 'test',         label: 'Test',          color: 'var(--success)' },
  { key: 'docs',         label: 'Docs',          color: 'var(--warning)' },
  { key: 'chore',        label: 'Chore',         color: 'var(--muted-2)' },
  { key: 'unclassified', label: 'Unclassified',  color: 'var(--border-strong)' },
];

export function IntentDistributionChart({
  data,
}: {
  data: CommitIntentDistribution | undefined | null;
}) {
  // Guard: data may arrive as undefined during loading or if the API omits it
  if (!data) {
    return (
      <EmptyState
        icon="list"
        title="No commit intent data"
        description="Classified commit messages will appear here."
      />
    );
  }

  const total = ORDER.reduce((s, { key }) => s + (data[key] ?? 0), 0);

  if (total === 0) {
    return (
      <EmptyState
        icon="list"
        title="No commit intent data"
        description="Classified commit messages will appear here."
      />
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {ORDER.map(({ key, label, color }) => {
        const value = data[key] ?? 0;
        const pct   = total > 0 ? Math.round((value / total) * 100) : 0;
        return (
          <div key={key} className="flex items-center gap-3">
            <span className="w-20 shrink-0 text-xs text-muted">{label}</span>
            <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-surface-2">
              <div
                className="h-full rounded-full transition-all"
                style={{ width: `${pct}%`, background: color }}
              />
            </div>
            <span className="w-12 shrink-0 text-right text-xs font-medium text-text">
              {value}
            </span>
          </div>
        );
      })}
      <p className="mt-1 text-xs text-muted-2">{total.toLocaleString()} classified commits</p>
    </div>
  );
}
