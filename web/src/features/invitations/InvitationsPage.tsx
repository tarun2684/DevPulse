import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useWorkspace } from '@/auth/WorkspaceContext';
import { invitationsApi, useInvitations, useInvalidateInvitations } from './invitations-api';
import { PageHeader } from '@/components/shared/PageHeader';
import { Card } from '@/components/ui/Card';
import { Button, IconButton } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { Input, Select } from '@/components/ui/Field';
import { Avatar } from '@/components/ui/Avatar';
import { RoleBadge, InvitationStatusBadge } from '@/components/shared/Status';
import { EmptyState } from '@/components/ui/EmptyState';
import { ErrorState, apiErrorMessage } from '@/components/shared/States';
import { Icon } from '@/components/ui/Icon';
import { formatDateTime } from '@/lib/format';
import { toast } from '@/lib/toast';
import type { BulkInviteResponse, WorkspaceRole } from '@/types/api';

interface InviteRow { email: string; role: WorkspaceRole }

export function InvitationsPage() {
  const ws = useWorkspace();
  const invalidate = useInvalidateInvitations(ws.workspaceId);
  const { data, isLoading, isError, refetch } = useInvitations(ws.workspaceId);

  const [inviteOpen, setInviteOpen] = useState(false);
  const [rows, setRows] = useState<InviteRow[]>([{ email: '', role: 'developer' }]);
  const [results, setResults] = useState<BulkInviteResponse['results'] | null>(null);

  const items = data?.items ?? [];

  const create = useMutation({
    mutationFn: (body: InviteRow[]) => invitationsApi.create(ws.workspaceId, body),
    onSuccess: (res) => {
      const bulk = res as BulkInviteResponse;
      setResults(bulk.results ?? []);
      invalidate();
      const ok = (bulk.results ?? []).filter((r) => r.ok).length;
      toast.success(`${ok} invitation(s) sent`);
    },
    onError: (e) => toast.error(apiErrorMessage(e, 'Could not send the invitations.')),
  });

  const revoke = useMutation({
    mutationFn: (id: string) => invitationsApi.revoke(ws.workspaceId, id),
    onSuccess: () => { invalidate(); toast.success('Invitation revoked'); },
    onError: (e) => toast.error(apiErrorMessage(e, 'Could not revoke the invitation.')),
  });
  const resend = useMutation({
    mutationFn: (id: string) => invitationsApi.resend(ws.workspaceId, id),
    onSuccess: () => { invalidate(); toast.success('Invitation resent'); },
    onError: (e) => toast.error(apiErrorMessage(e, 'Could not resend the invitation.')),
  });

  const submit = () => {
    const valid = rows.filter((r) => r.email.trim());
    if (valid.length === 0) return;
    setResults(null);
    create.mutate(valid.map((r) => ({ email: r.email.trim(), role: r.role })));
  };

  const close = () => { setInviteOpen(false); setRows([{ email: '', role: 'developer' }]); setResults(null); };

  return (
    <div>
      <PageHeader
        title="Invitations"
        description="Invite teammates by email. They set their own consent on acceptance."
        actions={<Button icon="mail" onClick={() => setInviteOpen(true)}>Invite people</Button>}
      />

      {isLoading && <div className="grid gap-2">{Array.from({ length: 3 }).map((_, i) => <div key={i} className="card h-16 skeleton" />)}</div>}
      {isError && <ErrorState onRetry={() => refetch()} />}
      {!isLoading && !isError && items.length === 0 && (
        <Card><EmptyState icon="mail" title="No invitations yet" description="Invite developers and managers to this workspace." action={<Button icon="mail" onClick={() => setInviteOpen(true)}>Invite people</Button>} /></Card>
      )}

      <div className="flex flex-col gap-2">
        {items.map((inv) => (
          <Card key={inv.id} className="flex items-center gap-3 p-3.5">
            <Avatar name={inv.email ?? undefined} size={40} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-text">{inv.email ?? 'Email hidden'}</p>
              <p className="truncate text-xs text-muted-2">Sent {formatDateTime(inv.created_at)} · expires {formatDateTime(inv.expires_at)}</p>
            </div>
            <RoleBadge role={inv.role} />
            <InvitationStatusBadge status={inv.status} />
            {inv.status === 'pending' && (
              <div className="flex items-center gap-1">
                <Button size="sm" variant="ghost" icon="send" onClick={() => resend.mutate(inv.id)} loading={resend.isPending && resend.variables === inv.id} title="Resend">Resend</Button>
                <Button size="sm" variant="ghost" icon="trash" onClick={() => revoke.mutate(inv.id)} loading={revoke.isPending && revoke.variables === inv.id} title="Revoke">Revoke</Button>
              </div>
            )}
          </Card>
        ))}
      </div>

      <Modal
        open={inviteOpen}
        onClose={close}
        title="Invite people"
        description="Add one or more teammates. Each sets their own consent on acceptance."
        size="lg"
        footer={
          <>
            <Button variant="secondary" onClick={close}>Close</Button>
            <Button icon="send" onClick={submit} loading={create.isPending} disabled={!rows.some((r) => r.email.trim())}>
              Send {rows.filter((r) => r.email.trim()).length || ''}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          {rows.map((row, i) => (
            <div key={i} className="flex items-center gap-2">
              <Input
                type="email"
                value={row.email}
                onChange={(e) => setRows((rs) => rs.map((r, idx) => (idx === i ? { ...r, email: e.target.value } : r)))}
                placeholder="teammate@company.com"
                className="flex-1"
              />
              <Select value={row.role} onChange={(e) => setRows((rs) => rs.map((r, idx) => (idx === i ? { ...r, role: e.target.value as WorkspaceRole } : r)))} className="w-36">
                <option value="developer">Developer</option>
                <option value="manager">Manager</option>
                <option value="admin">Admin</option>
              </Select>
              {rows.length > 1 && (
                <IconButton icon="x" label="Remove row" variant="ghost" onClick={() => setRows((rs) => rs.filter((_, idx) => idx !== i))} />
              )}
            </div>
          ))}
          {rows.length < 100 && (
            <Button variant="subtle" size="sm" icon="plus" onClick={() => setRows((rs) => [...rs, { email: '', role: 'developer' }])} className="self-start">
              Add another
            </Button>
          )}

          {results && (
            <div className="mt-2 rounded-xl border border-border bg-surface-2 p-3">
              <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-2">Results</p>
              <ul className="flex flex-col gap-1.5">
                {results.map((r, i) => (
                  <li key={i} className="flex items-center gap-2 text-sm">
                    <Icon name={r.ok ? 'check' : 'x'} size={15} className={r.ok ? 'text-success' : 'text-danger'} />
                    <span className="truncate">{r.email ?? '—'}</span>
                    {!r.ok && r.message && <span className="truncate text-xs text-muted-2">— {r.message}</span>}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </Modal>
    </div>
  );
}
