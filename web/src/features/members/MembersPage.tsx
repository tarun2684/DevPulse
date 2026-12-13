import { useMemo, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useWorkspace } from '@/auth/WorkspaceContext';
import { useAuthStore } from '@/auth/auth-store';
import { membersApi, useMembers, useInvalidateMembers } from './members-api';
import { MemberDetailDrawer } from './MemberDetailDrawer';
import { PageHeader } from '@/components/shared/PageHeader';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Field, Select, Input, Checkbox } from '@/components/ui/Field';
import { Avatar } from '@/components/ui/Avatar';
import { RoleBadge, ConsentStateBadge, MembershipStatusBadge } from '@/components/shared/Status';
import { EmptyState } from '@/components/ui/EmptyState';
import { ErrorState, apiErrorMessage } from '@/components/shared/States';
import { Modal } from '@/components/ui/Modal';
import { Icon } from '@/components/ui/Icon';
import { formatRelative } from '@/lib/format';
import { toast } from '@/lib/toast';
import type { ConsentState, MembershipStatus, WorkspaceRole } from '@/types/api';

export function MembersPage() {
  const ws = useWorkspace();
  const refresh = useAuthStore((s) => s.refresh);
  const invalidate = useInvalidateMembers(ws.workspaceId);

  const [role, setRole] = useState<WorkspaceRole | ''>('');
  const [status, setStatus] = useState<MembershipStatus | ''>('');
  const [consent, setConsent] = useState<ConsentState | ''>('');
  const [gitFilter, setGitFilter] = useState<boolean | ''>('');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [transferOpen, setTransferOpen] = useState(false);

  const { data, isLoading, isError, refetch } = useMembers(ws.workspaceId, {
    role: role || undefined,
    status: status || undefined,
    consent_state: consent || undefined,
    hasLinkedIdentities: gitFilter === '' ? undefined : gitFilter,
  });

  const activeMembers = useMembers(ws.workspaceId, { status: 'active' });

  const transfer = useMutation({
    mutationFn: (vars: { toMembershipId: string; newRole: 'manager' | 'developer'; currentPassword: string }) =>
      membersApi.transferAdmin(ws.workspaceId, vars),
    onSuccess: async () => {
      await refresh();
      invalidate();
      setTransferOpen(false);
      toast.success('Admin role transferred');
    },
    onError: (e) => toast.error(apiErrorMessage(e, 'Could not transfer the admin role.')),
  });

  const items = data?.items ?? [];
  const filtered = useMemo(() => {
    if (!search.trim()) return items;
    const q = search.toLowerCase();
    return items.filter((m) => (m.full_name ?? '').toLowerCase().includes(q) || (m.email ?? '').toLowerCase().includes(q));
  }, [items, search]);

  const transferTargets = (activeMembers.data?.items ?? []).filter((m) => m.membership_id !== ws.membershipId);

  return (
    <div>
      <PageHeader
        title="Members"
        description="Manage roles, git identities, leave, and consent visibility."
        actions={<Button icon="transfer" onClick={() => setTransferOpen(true)}>Transfer admin</Button>}
      />

      <Card className="mb-4">
        <div className="flex flex-wrap items-end gap-3 p-4">
          <Field label="Role" htmlFor="f-role" className="w-32">
            <Select id="f-role" value={role} onChange={(e) => setRole(e.target.value as WorkspaceRole | '')}>
              <option value="">All</option>
              <option value="admin">Admin</option>
              <option value="manager">Manager</option>
              <option value="developer">Developer</option>
            </Select>
          </Field>
          <Field label="Status" htmlFor="f-status" className="w-32">
            <Select id="f-status" value={status} onChange={(e) => setStatus(e.target.value as MembershipStatus | '')}>
              <option value="">All</option>
              <option value="active">Active</option>
              <option value="invited">Invited</option>
              <option value="removed">Removed</option>
            </Select>
          </Field>
          <Field label="Consent" htmlFor="f-consent" className="w-40">
            <Select id="f-consent" value={consent} onChange={(e) => setConsent(e.target.value as ConsentState | '')}>
              <option value="">All</option>
              <option value="not_invited">Not invited</option>
              <option value="pending">Pending</option>
              <option value="accepted_no_consent">Accepted, no consent</option>
              <option value="individual_consent">Consent given</option>
              <option value="paused">Paused</option>
            </Select>
          </Field>
          <div className="flex h-10 items-center">
            <Checkbox checked={gitFilter === true} onChange={(v) => setGitFilter(v ? true : '')} label="Has git identities" />
          </div>
          <div className="ml-auto w-full sm:w-56">
            <div className="relative">
              <Icon name="search" size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-2" />
              <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search members" className="pl-9" />
            </div>
          </div>
        </div>
      </Card>

      {isLoading && <div className="grid gap-2">{Array.from({ length: 5 }).map((_, i) => <div key={i} className="card h-16 skeleton" />)}</div>}
      {isError && <ErrorState onRetry={() => refetch()} />}
      {!isLoading && !isError && filtered.length === 0 && (
        <Card><EmptyState icon="users" title="No members match these filters" /></Card>
      )}

      <div className="flex flex-col gap-2">
        {filtered.map((m) => (
          <button
            key={m.membership_id}
            onClick={() => setSelected(m.membership_id)}
            className="card flex items-center gap-3 p-3.5 text-left transition-colors hover:bg-surface-2/50"
          >
            <Avatar name={m.full_name ?? m.email} size={40} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-text">{m.full_name ?? 'Name hidden'}</p>
              <p className="truncate text-xs text-muted-2">{m.email ?? 'Email hidden'}</p>
            </div>
            <div className="hidden items-center gap-2 sm:flex">
              <RoleBadge role={m.role} />
              <MembershipStatusBadge status={m.status} />
              <ConsentStateBadge state={m.consent_state} />
            </div>
            <div className="hidden items-center gap-1 text-xs text-muted-2 lg:flex">
              <Icon name="github" size={13} />
              {m.platform_usernames.length}
            </div>
            <span className="hidden w-24 text-right text-xs text-muted-2 lg:block">
              {m.last_active_at ? formatRelative(m.last_active_at) : '—'}
            </span>
            <Icon name="chevron-right" size={16} className="text-muted-2" />
          </button>
        ))}
      </div>

      <MemberDetailDrawer open={!!selected} onClose={() => setSelected(null)} membershipId={selected} />

      <TransferAdminModal
        open={transferOpen}
        onClose={() => setTransferOpen(false)}
        targets={transferTargets}
        loading={transfer.isPending}
        onTransfer={(toMembershipId, newRole, currentPassword) => transfer.mutate({ toMembershipId, newRole, currentPassword })}
      />
    </div>
  );
}

function TransferAdminModal({
  open,
  onClose,
  targets,
  loading,
  onTransfer,
}: {
  open: boolean;
  onClose: () => void;
  targets: { membership_id: string; full_name: string | null; email: string | null }[];
  loading: boolean;
  onTransfer: (toMembershipId: string, newRole: 'manager' | 'developer', currentPassword: string) => void;
}) {
  const [target, setTarget] = useState('');
  const [newRole, setNewRole] = useState<'manager' | 'developer'>('manager');
  const [pw, setPw] = useState('');

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Transfer admin role"
      description="You'll step down to the chosen role. This is irreversible until the new admin reassigns you."
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button variant="danger" disabled={!target || !pw} loading={loading} onClick={() => onTransfer(target, newRole, pw)}>
            Transfer admin
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {targets.length === 0 && <p className="text-sm text-muted-2">There are no other active members to transfer to.</p>}
        {targets.length > 0 && (
          <>
            <Field label="New admin" htmlFor="ta-target">
              <Select id="ta-target" value={target} onChange={(e) => setTarget(e.target.value)}>
                <option value="">Select a member…</option>
                {targets.map((t) => (
                  <option key={t.membership_id} value={t.membership_id}>{t.full_name ?? t.email ?? t.membership_id}</option>
                ))}
              </Select>
            </Field>
            <Field label="Your new role" htmlFor="ta-role">
              <Select id="ta-role" value={newRole} onChange={(e) => setNewRole(e.target.value as 'manager' | 'developer')}>
                <option value="manager">Manager</option>
                <option value="developer">Developer</option>
              </Select>
            </Field>
            <Field label="Your current password" htmlFor="ta-pw" required hint="Re-enter your password to confirm.">
              <Input id="ta-pw" type="password" value={pw} onChange={(e) => setPw(e.target.value)} placeholder="••••••••" />
            </Field>
          </>
        )}
      </div>
    </Modal>
  );
}
