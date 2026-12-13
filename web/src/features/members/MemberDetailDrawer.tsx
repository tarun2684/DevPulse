import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useWorkspace } from '@/auth/WorkspaceContext';
import { membersApi, useMember, useGitIdentities, useLeave, useInvalidateMembers } from './members-api';
import { consentApi } from '@/features/consent/consent-api';
import { Drawer } from '@/components/ui/Drawer';
import { Button } from '@/components/ui/Button';
import { Field, Input, Textarea, Select } from '@/components/ui/Field';
import { Avatar } from '@/components/ui/Avatar';
import { RoleBadge, ConsentStateBadge, MembershipStatusBadge } from '@/components/shared/Status';
import { Icon } from '@/components/ui/Icon';
import { Badge } from '@/components/ui/Badge';
import { Spinner } from '@/components/ui/Spinner';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { ConsentAuditDialog } from '@/features/consent/ConsentAuditDialog';
import { toast } from '@/lib/toast';
import { formatDateTime, formatRelative } from '@/lib/format';
import { apiErrorMessage } from '@/components/shared/States';
import type { WorkspaceRole, Platform } from '@/types/api';

export function MemberDetailDrawer({
  open,
  onClose,
  membershipId,
}: {
  open: boolean;
  onClose: () => void;
  membershipId: string | null;
}) {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const invalidate = useInvalidateMembers(ws.workspaceId);
  const { data, isLoading, isError } = useMember(ws.workspaceId, membershipId ?? '');
  const git = useGitIdentities(ws.workspaceId, membershipId ?? '');
  const leave = useLeave(ws.workspaceId, membershipId ?? '');

  const [role, setRole] = useState<WorkspaceRole | ''>('');
  const [notes, setNotes] = useState('');
  const [auditOpen, setAuditOpen] = useState(false);
  const [removeOpen, setRemoveOpen] = useState(false);

  const [gitPlatform, setGitPlatform] = useState<Platform>('github');
  const [gitHandle, setGitHandle] = useState('');
  const [leaveStart, setLeaveStart] = useState('');
  const [leaveEnd, setLeaveEnd] = useState('');
  const [leaveReason, setLeaveReason] = useState('');

  useEffect(() => {
    if (data) { setRole(data.role); setNotes(data.admin_notes ?? ''); }
  }, [data]);

  const patch = useMutation({
    mutationFn: () => membersApi.patch(ws.workspaceId, membershipId!, { role: (role || undefined) as WorkspaceRole | undefined, adminNotes: notes ?? null }),
    onSuccess: () => { invalidate(membershipId ?? undefined); toast.success('Member updated'); },
    onError: (e) => toast.error(apiErrorMessage(e, 'Could not update the member.')),
  });
  const remove = useMutation({
    mutationFn: () => membersApi.remove(ws.workspaceId, membershipId!),
    onSuccess: () => { invalidate(); qc.invalidateQueries({ queryKey: ['workspaces', ws.workspaceId, 'consent-states'] }); setRemoveOpen(false); onClose(); toast.success('Member removed'); },
    onError: (e) => toast.error(apiErrorMessage(e, 'Could not remove the member.')),
  });
  const reinvite = useMutation({
    mutationFn: () => membersApi.reinvite(ws.workspaceId, membershipId!),
    onSuccess: () => { invalidate(membershipId ?? undefined); toast.success('Invitation resent'); },
    onError: (e) => toast.error(apiErrorMessage(e, 'Could not resend the invitation.')),
  });
  const resendConsent = useMutation({
    mutationFn: () => consentApi.resend(ws.workspaceId, membershipId!),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['workspaces', ws.workspaceId, 'consent-states'] }); toast.success('Consent invitation resent'); },
    onError: (e) => toast.error(apiErrorMessage(e, 'Could not resend the consent invitation.')),
  });
  const addGit = useMutation({
    mutationFn: () => membersApi.addGitIdentity(ws.workspaceId, membershipId!, { platform: gitPlatform, handle: gitHandle.trim() }),
    onSuccess: () => { setGitHandle(''); invalidate(membershipId ?? undefined); git.refetch(); toast.success('Git identity linked'); },
    onError: (e) => toast.error(apiErrorMessage(e, 'Could not link the git identity.')),
  });
  const removeGit = useMutation({
    mutationFn: (id: string) => membersApi.removeGitIdentity(ws.workspaceId, id),
    onSuccess: () => { invalidate(membershipId ?? undefined); git.refetch(); toast.success('Git identity removed'); },
    onError: (e) => toast.error(apiErrorMessage(e, 'Could not remove the git identity.')),
  });
  const logLeave = useMutation({
    mutationFn: () => membersApi.logLeave(ws.workspaceId, membershipId!, { startDate: leaveStart, endDate: leaveEnd, reason: leaveReason.trim() || undefined }),
    onSuccess: () => { setLeaveStart(''); setLeaveEnd(''); setLeaveReason(''); leave.refetch(); toast.success('Leave logged'); },
    onError: (e) => toast.error(apiErrorMessage(e, 'Could not log the leave.')),
  });
  const deleteLeave = useMutation({
    mutationFn: (id: string) => membersApi.deleteLeave(ws.workspaceId, id),
    onSuccess: () => { leave.refetch(); toast.success('Leave entry deleted'); },
    onError: (e) => toast.error(apiErrorMessage(e, 'Could not delete the leave entry.')),
  });

  const gitItems = git.data?.items ?? data?.platform_usernames ?? [];
  const leaveItems = leave.data?.items ?? [];

  return (
    <>
      <Drawer
        open={open}
        onClose={onClose}
        width="max-w-lg"
        title={isLoading ? 'Member' : (data?.full_name ?? data?.email ?? 'Member')}
        subtitle={isLoading ? 'Loading…' : `${data?.email ?? 'Email hidden'} · joined ${formatRelative(data?.joined_at)}`}
        footer={
          data && (
            <div className="flex w-full items-center justify-between">
              <div className="flex items-center gap-2">
                <RoleBadge role={data.role} />
                <MembershipStatusBadge status={data.status} />
              </div>
              <div className="flex items-center gap-2">
                {data.status === 'invited' && (
                  <Button variant="secondary" icon="send" onClick={() => reinvite.mutate()} loading={reinvite.isPending}>Reinvite</Button>
                )}
                {data.status === 'active' && (
                  <Button variant="danger" icon="trash" onClick={() => setRemoveOpen(true)}>Remove</Button>
                )}
              </div>
            </div>
          )
        }
      >
        {isLoading && <div className="flex justify-center py-10"><Spinner /></div>}
        {isError && <p className="text-sm text-danger">We couldn't load this member.</p>}

        {data && !isLoading && (
          <div className="flex flex-col gap-5">
            <div className="flex items-center gap-3">
              <Avatar name={data.full_name ?? data.email} size={48} />
              <div className="min-w-0">
                <p className="truncate text-base font-semibold text-text">{data.full_name ?? 'Name hidden'}</p>
                <p className="truncate text-sm text-muted">{data.email ?? 'Email hidden'}</p>
              </div>
            </div>

            {/* Role & notes */}
            <section>
              <h3 className="mb-2 text-sm font-semibold text-text">Role & admin notes</h3>
              <div className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-4">
                <Field label="Role" htmlFor="m-role">
                  <Select id="m-role" value={role} onChange={(e) => setRole(e.target.value as WorkspaceRole)}>
                    <option value="admin">Admin</option>
                    <option value="manager">Manager</option>
                    <option value="developer">Developer</option>
                  </Select>
                </Field>
                <Field label="Admin notes" htmlFor="m-notes" hint="Private to admins. Pass blank to clear.">
                  <Textarea id="m-notes" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Add a private note…" maxLength={2000} />
                </Field>
                <Button onClick={() => patch.mutate()} loading={patch.isPending} className="self-end" size="sm">Save</Button>
              </div>
            </section>

            {/* Consent */}
            <section>
              <div className="mb-2 flex items-center justify-between">
                <h3 className="text-sm font-semibold text-text">Consent</h3>
                <Button size="sm" variant="ghost" icon="clock" onClick={() => setAuditOpen(true)}>View audit</Button>
              </div>
              <div className="flex flex-col gap-2 rounded-xl border border-border bg-surface p-4">
                <div className="flex items-center justify-between">
                  <span className="text-sm text-muted">State</span>
                  <ConsentStateBadge state={data.consent_state} />
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-sm text-muted">Metrics consent</span>
                  <Badge tone={data.metrics_consent ? 'success' : 'neutral'}>{data.metrics_consent ? 'Granted' : 'Not granted'}</Badge>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-sm text-muted">AI narrative consent</span>
                  <Badge tone={data.ai_narrative_consent ? 'success' : 'neutral'}>{data.ai_narrative_consent ? 'Granted' : 'Not granted'}</Badge>
                </div>
                {data.consent_granted_at && (
                  <p className="text-xs text-muted-2">Granted {formatRelative(data.consent_granted_at)}</p>
                )}
                <p className="mt-1 flex items-start gap-1.5 text-xs text-muted-2">
                  <Icon name="info" size={13} className="mt-0.5 shrink-0" />
                  Consent is developer-controlled. Admins can view states and resend invitations, but cannot change a developer's consent.
                </p>
                {(data.consent_state === 'not_invited' || data.consent_state === 'pending') && (
                  <Button size="sm" variant="secondary" icon="send" className="mt-1 self-start" onClick={() => resendConsent.mutate()} loading={resendConsent.isPending}>
                    Resend consent invitation
                  </Button>
                )}
              </div>
            </section>

            {/* Git identities */}
            <section>
              <h3 className="mb-2 text-sm font-semibold text-text">Git identities</h3>
              <div className="rounded-xl border border-border bg-surface p-4">
                {gitItems.length === 0 ? (
                  <p className="text-sm text-muted-2">No git handles linked yet.</p>
                ) : (
                  <ul className="mb-3 flex flex-col divide-y divide-border">
                    {gitItems.map((g) => (
                      <li key={g.id} className="flex items-center gap-2 py-2 first:pt-0 last:pb-0">
                        <Icon name={g.platform === 'github' ? 'github' : 'gitlab'} size={16} className="text-muted" />
                        <span className="flex-1 truncate text-sm text-text">{g.handle}</span>
                        <span className="text-xs text-muted-2">{g.platform}</span>
                        <Button size="sm" variant="ghost" icon="trash" onClick={() => removeGit.mutate(g.id)} loading={removeGit.isPending && removeGit.variables === g.id} />
                      </li>
                    ))}
                  </ul>
                )}
                <div className="flex items-center gap-2 border-t border-border pt-3">
                  <Select value={gitPlatform} onChange={(e) => setGitPlatform(e.target.value as Platform)} className="w-32">
                    <option value="github">GitHub</option>
                    <option value="gitlab">GitLab</option>
                  </Select>
                  <Input value={gitHandle} onChange={(e) => setGitHandle(e.target.value)} placeholder="handle" className="flex-1" />
                  <Button size="sm" icon="plus" disabled={!gitHandle.trim()} loading={addGit.isPending} onClick={() => addGit.mutate()}>Link</Button>
                </div>
              </div>
            </section>

            {/* Leave */}
            <section>
              <h3 className="mb-2 text-sm font-semibold text-text">Leave</h3>
              <div className="rounded-xl border border-border bg-surface p-4">
                {leaveItems.length === 0 ? (
                  <p className="text-sm text-muted-2">No leave recorded.</p>
                ) : (
                  <ul className="mb-3 flex flex-col divide-y divide-border">
                    {leaveItems.map((l) => (
                      <li key={l.id} className="flex items-center gap-2 py-2 first:pt-0 last:pb-0">
                        <Icon name="calendar" size={15} className="text-muted" />
                        <span className="flex-1 text-sm text-text">{l.start_date} → {l.end_date}</span>
                        {l.reason && <span className="truncate text-xs text-muted-2">{l.reason}</span>}
                        <Button size="sm" variant="ghost" icon="trash" onClick={() => deleteLeave.mutate(l.id)} loading={deleteLeave.isPending && deleteLeave.variables === l.id} />
                      </li>
                    ))}
                  </ul>
                )}
                <div className="grid grid-cols-2 gap-2 border-t border-border pt-3">
                  <Field label="Start" htmlFor="ls"><Input id="ls" type="date" value={leaveStart} onChange={(e) => setLeaveStart(e.target.value)} /></Field>
                  <Field label="End" htmlFor="le"><Input id="le" type="date" value={leaveEnd} min={leaveStart} onChange={(e) => setLeaveEnd(e.target.value)} /></Field>
                </div>
                <Field label="Reason (optional)" htmlFor="lr" className="mt-2">
                  <Input id="lr" value={leaveReason} onChange={(e) => setLeaveReason(e.target.value)} placeholder="Annual leave" />
                </Field>
                <Button size="sm" className="mt-2" icon="plus" disabled={!leaveStart || !leaveEnd} loading={logLeave.isPending} onClick={() => logLeave.mutate()}>Log leave</Button>
              </div>
            </section>

            {data.last_active_at && (
              <p className="text-xs text-muted-2">Last active {formatDateTime(data.last_active_at)}</p>
            )}
          </div>
        )}
      </Drawer>

      {membershipId && (
        <ConsentAuditDialog open={auditOpen} onClose={() => setAuditOpen(false)} ws={ws.workspaceId} membershipId={membershipId} />
      )}
      <ConfirmDialog
        open={removeOpen}
        title="Remove member?"
        message="This soft-removes the member. Their historical data and audit trail are retained. They can be re-invited later."
        confirmLabel="Remove member"
        danger
        loading={remove.isPending}
        onConfirm={() => remove.mutate()}
        onClose={() => setRemoveOpen(false)}
      />
    </>
  );
}
