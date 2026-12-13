import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

export function Tabs<T extends string>({
  tabs,
  value,
  onChange,
  className,
}: {
  tabs: { id: T; label: ReactNode; count?: number }[];
  value: T;
  onChange: (id: T) => void;
  className?: string;
}) {
  return (
    <div className={cn('flex items-center gap-1 overflow-x-auto no-scrollbar', className)}>
      {tabs.map((t) => (
        <button
          key={t.id}
          onClick={() => onChange(t.id)}
          className={cn(
            'flex shrink-0 items-center gap-2 whitespace-nowrap rounded-lg px-3.5 py-2 text-sm font-medium transition-colors',
            'focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[var(--ring-soft)]',
            value === t.id
              ? 'bg-primary-soft text-primary'
              : 'text-muted hover:bg-surface-2 hover:text-text',
          )}
        >
          {t.label}
          {t.count !== undefined && (
            <span
              className={cn(
                'rounded-full px-1.5 py-0.5 text-xxs font-semibold',
                value === t.id ? 'bg-primary/15 text-primary' : 'bg-surface-2 text-muted-2',
              )}
            >
              {t.count}
            </span>
          )}
        </button>
      ))}
    </div>
  );
}
