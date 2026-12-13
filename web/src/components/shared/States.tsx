import type { ReactNode } from 'react';
import { Icon, type IconName } from '@/components/ui/Icon';
import { Button } from '@/components/ui/Button';
import { ApiRequestError } from '@/lib/api-client';

export function ErrorState({
  title = 'Something went wrong',
  message,
  onRetry,
  retryLabel = 'Try again',
}: {
  title?: string;
  message?: ReactNode;
  onRetry?: () => void;
  retryLabel?: string;
}) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
      <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-danger-soft text-danger">
        <Icon name="alert" size={22} />
      </div>
      <h3 className="text-sm font-semibold text-text">{title}</h3>
      {message && <p className="mt-1.5 max-w-sm text-sm text-muted">{message}</p>}
      {onRetry && (
        <Button variant="secondary" className="mt-5" icon="refresh" onClick={onRetry}>
          {retryLabel}
        </Button>
      )}
    </div>
  );
}

export function ForbiddenState({ message }: { message?: string }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
      <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-warning-soft text-warning">
        <Icon name="lock" size={22} />
      </div>
      <h3 className="text-sm font-semibold text-text">Access restricted</h3>
      <p className="mt-1.5 max-w-sm text-sm text-muted">
        {message ?? 'Your role does not permit this view. Ask a workspace admin if you need access.'}
      </p>
    </div>
  );
}

export function NotImplementedState({ title, icon = 'info' }: { title: string; icon?: IconName }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
      <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-surface-2 text-muted-2">
        <Icon name={icon} size={22} />
      </div>
      <h3 className="text-sm font-semibold text-text">{title}</h3>
      <p className="mt-1.5 max-w-sm text-sm text-muted">
        This capability is part of the DevPulse contract but is not enabled in the current runtime.
      </p>
    </div>
  );
}

/** Friendly message from a thrown ApiRequestError, with a sensible default. */
export function apiErrorMessage(err: unknown, fallback = 'Something went wrong.'): string {
  return err instanceof ApiRequestError ? err.message : fallback;
}
