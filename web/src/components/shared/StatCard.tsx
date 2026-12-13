import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { Icon, type IconName } from '@/components/ui/Icon';

export function StatCard({
  label,
  value,
  icon,
  hint,
  tone = 'primary',
}: {
  label: string;
  value: ReactNode;
  icon?: IconName;
  hint?: ReactNode;
  tone?: 'primary' | 'success' | 'info' | 'warning' | 'neutral';
}) {
  const iconTone: Record<string, string> = {
    primary: 'bg-primary-soft text-primary',
    success: 'bg-success-soft text-success-fg',
    info: 'bg-info-soft text-info-fg',
    warning: 'bg-warning-soft text-warning-fg',
    neutral: 'bg-surface-2 text-muted',
  };
  return (
    <div className="card p-4">
      <div className="flex items-center justify-between">
        <p className="text-xs font-medium text-muted">{label}</p>
        {icon && (
          <span className={cn('flex h-8 w-8 items-center justify-center rounded-lg', iconTone[tone])}>
            <Icon name={icon} size={17} />
          </span>
        )}
      </div>
      <p className="mt-2 text-2xl font-semibold tracking-tight text-text">{value}</p>
      {hint && <p className="mt-1 text-xs text-muted-2">{hint}</p>}
    </div>
  );
}
