import { useToastStore, type ToastVariant } from '@/lib/toast';
import { cn } from '@/lib/cn';
import { Icon, type IconName } from './Icon';

const VARIANT: Record<ToastVariant, { icon: IconName; tone: string }> = {
  success: { icon: 'check', tone: 'text-success' },
  error: { icon: 'alert', tone: 'text-danger' },
  warning: { icon: 'alert', tone: 'text-warning' },
  info: { icon: 'info', tone: 'text-info' },
};

export function Toaster() {
  const toasts = useToastStore((s) => s.toasts);
  const dismiss = useToastStore((s) => s.dismiss);

  return (
    <div className="pointer-events-none fixed bottom-4 right-4 z-[60] flex w-full max-w-sm flex-col gap-2.5">
      {toasts.map((t) => {
        const v = VARIANT[t.variant];
        return (
          <div
            key={t.id}
            className="pointer-events-auto flex animate-fade-in items-start gap-3 rounded-xl border border-border bg-surface px-4 py-3 shadow-soft-lg"
          >
            <span className={cn('mt-0.5', v.tone)}>
              <Icon name={v.icon} size={18} />
            </span>
            <div className="min-w-0 flex-1">
              {t.title && <p className="text-sm font-semibold text-text">{t.title}</p>}
              {t.message && <p className="text-sm text-muted">{t.message}</p>}
            </div>
            <button
              onClick={() => dismiss(t.id)}
              className="text-muted-2 transition-colors hover:text-text"
              aria-label="Dismiss"
            >
              <Icon name="x" size={15} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
