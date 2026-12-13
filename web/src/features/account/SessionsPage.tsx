import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { authApi } from '@/auth/auth-api';
import { useAuthStore } from '@/auth/auth-store';
import { qk } from '@/lib/query-keys';
import { PageHeader } from '@/components/shared/PageHeader';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Avatar } from '@/components/ui/Avatar';
import { FullSpinner } from '@/components/ui/Spinner';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { NotImplementedState } from '@/components/shared/States';
import { useState } from 'react';
import { formatDateTime, formatRelative } from '@/lib/format';
import { toast } from '@/lib/toast';

export function SessionsPage() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const clear = useAuthStore((s) => s.clear);
  const [confirmAll, setConfirmAll] = useState(false);
  const { data, isLoading, isError } = useQuery({
    queryKey: qk.sessions,
    queryFn: ({ signal }) => authApi.listSessions(signal),
  });

  // The session-management endpoints are part of the contract but are not
  // mounted in every backend bootstrap — surface that honestly.
  if (isError) return (
    <div className="mx-auto max-w-2xl">
      <PageHeader title="Active sessions" description="Sign out other devices, or end every session." />
      <Card><NotImplementedState title="Session management unavailable" /></Card>
    </div>
  );
  if (isLoading) return <FullSpinner label="Loading sessions" />;

  const sessions = data?.sessions ?? [];

  const revoke = useMutation({
    mutationFn: (id: string) => authApi.revokeSession(id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: qk.sessions }); toast.success('Session revoked'); },
    onError: () => toast.error('Could not revoke that session.'),
  });
  const revokeOthers = useMutation({
    mutationFn: () => authApi.revokeOtherSessions(),
    onSuccess: () => { qc.invalidateQueries({ queryKey: qk.sessions }); toast.success('Other sessions signed out'); },
    onError: () => toast.error('Could not sign out other sessions.'),
  });
  const revokeAll = useMutation({
    mutationFn: () => authApi.revokeAllSessions(),
    onSuccess: () => { clear(); toast.success('All sessions signed out'); navigate('/login', { replace: true }); },
    onError: () => toast.error('Could not sign out all sessions.'),
  });

  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader
        title="Active sessions"
        description="Devices currently signed in to your account."
        actions={
          sessions.length > 1 ? (
            <Button variant="secondary" icon="logout" onClick={() => revokeOthers.mutate()} loading={revokeOthers.isPending}>
              Sign out others
            </Button>
          ) : undefined
        }
      />
      <Card>
        <div className="flex flex-col divide-y divide-border">
          {sessions.map((s) => (
            <div key={s.id} className="flex items-center gap-3 p-4">
              <Avatar name={(s.parsedPlatform ?? 'web').slice(0, 1)} size={38} />
              <div className="min-w-0 flex-1">
                <p className="flex items-center gap-2 text-sm font-medium text-text">
                  {s.deviceLabel ?? s.parsedPlatform ?? 'Web session'}
                  {s.isCurrent && <Badge tone="success">This device</Badge>}
                </p>
                <p className="truncate text-xs text-muted-2">
                  {s.ip ?? '—'} · {s.parsedLocation ?? 'Unknown location'} · last active {formatRelative(s.lastActive)}
                </p>
                <p className="truncate text-xs text-muted-2" title={s.userAgent ?? undefined}>
                  {s.userAgent ?? 'Unknown browser'}
                </p>
                <p className="mt-0.5 text-xs text-muted-2">Expires {formatDateTime(s.expiresAt)}</p>
              </div>
              {!s.isCurrent && (
                <Button size="sm" variant="ghost" icon="trash" onClick={() => revoke.mutate(s.id)} loading={revoke.isPending && revoke.variables === s.id}>
                  Revoke
                </Button>
              )}
            </div>
          ))}
        </div>
      </Card>

      <div className="mt-4 flex items-center justify-between rounded-2xl border border-border bg-surface p-4">
        <div>
          <p className="text-sm font-medium text-text">Sign out everywhere</p>
          <p className="text-xs text-muted-2">End all sessions including this one. You'll be signed out.</p>
        </div>
        <Button variant="danger" icon="logout" onClick={() => setConfirmAll(true)}>Sign out all</Button>
      </div>

      <ConfirmDialog
        open={confirmAll}
        title="Sign out everywhere?"
        message="This will end every active session, including this device. You'll need to sign in again."
        confirmLabel="Sign out all"
        danger
        loading={revokeAll.isPending}
        onConfirm={() => revokeAll.mutate()}
        onClose={() => setConfirmAll(false)}
      />
    </div>
  );
}
