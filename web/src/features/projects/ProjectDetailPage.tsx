import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { useWorkspace } from '@/auth/WorkspaceContext';
import {
  projectsApi,
  useProject,
  useProjectMembers,
  useProjectRepos,
  useInvalidateProjects,
} from './projects-api';
import { useMembers } from '@/features/members/members-api';
import { PageHeader } from '@/components/shared/PageHeader';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { Field, Input, Textarea, Select } from '@/components/ui/Field';
import { ProjectStatusBadge } from '@/components/shared/Status';
import { Avatar } from '@/components/ui/Avatar';
import { RoleBadge } from '@/components/shared/Status';
import { EmptyState } from '@/components/ui/EmptyState';
import { ErrorState, apiErrorMessage, ForbiddenState } from '@/components/shared/States';
import { Icon } from '@/components/ui/Icon';
import { FullSpinner } from '@/components/ui/Spinner';
import { toast } from '@/lib/toast';
import { formatDateTime } from '@/lib/format';

export function ProjectDetailPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const ws = useWorkspace();
  const isAdmin = ws.role === 'admin';
  const { invalidate } = useInvalidateProjects(ws.workspaceId);

  const { data: project, isLoading, isError, refetch } = useProject(ws.workspaceId, projectId!);
  const members = useProjectMembers(ws.workspaceId, projectId!);
  const repos = useProjectRepos(ws.workspaceId, projectId!);
  const workspaceMembers = useMembers(ws.workspaceId, { status: 'active' }, isAdmin);

  const [editOpen, setEditOpen] = useState(false);
  const [editName, setEditName] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [memberPick, setMemberPick] = useState('');
  const [repoId, setRepoId] = useState('');

  const update = useMutation({
    mutationFn: () => projectsApi.update(ws.workspaceId, projectId!, { name: editName.trim(), description: editDesc.trim() || null }),
    onSuccess: () => { invalidate({ id: projectId! }); setEditOpen(false); toast.success('Project updated'); },
    onError: (e) => toast.error(apiErrorMessage(e, 'Could not update the project.')),
  });
  const archive = useMutation({
    mutationFn: () => projectsApi.archive(ws.workspaceId, projectId!),
    onSuccess: () => { invalidate({ id: projectId! }); toast.success('Project archived'); },
    onError: (e) => toast.error(apiErrorMessage(e, 'Could not archive the project.')),
  });
  const restore = useMutation({
    mutationFn: () => projectsApi.restore(ws.workspaceId, projectId!),
    onSuccess: () => { invalidate({ id: projectId! }); toast.success('Project restored'); },
    onError: (e) => toast.error(apiErrorMessage(e, 'Could not restore the project.')),
  });
  const addMember = useMutation({
    mutationFn: (id: string) => projectsApi.addMember(ws.workspaceId, projectId!, { membership_id: id }),
    onSuccess: () => { invalidate({ id: projectId! }); setMemberPick(''); toast.success('Member added'); },
    onError: (e) => toast.error(apiErrorMessage(e, 'Could not add the member.')),
  });
  const removeMember = useMutation({
    mutationFn: (id: string) => projectsApi.removeMember(ws.workspaceId, projectId!, id),
    onSuccess: () => { invalidate({ id: projectId! }); toast.success('Member removed'); },
    onError: (e) => toast.error(apiErrorMessage(e, 'Could not remove the member.')),
  });
  const addRepo = useMutation({
    mutationFn: () => projectsApi.addRepo(ws.workspaceId, projectId!, { repository_id: repoId.trim() }),
    onSuccess: () => { invalidate({ id: projectId! }); setRepoId(''); toast.success('Repository added'); },
    onError: (e) => toast.error(apiErrorMessage(e, 'Could not add the repository. Check the ID.')),
  });
  const removeRepo = useMutation({
    mutationFn: (id: string) => projectsApi.removeRepo(ws.workspaceId, projectId!, id),
    onSuccess: () => { invalidate({ id: projectId! }); toast.success('Repository removed'); },
    onError: (e) => toast.error(apiErrorMessage(e, 'Could not remove the repository.')),
  });

  if (isLoading) return <FullSpinner label="Loading project" />;
  if (isError || !project) return <ErrorState onRetry={() => refetch()} message="We couldn't load this project." />;
  if (project.workspace_id !== ws.workspaceId) return <ForbiddenState />;

  const openEdit = () => { setEditName(project.name); setEditDesc(project.description ?? ''); setEditOpen(true); };
  const memberItems = members.data?.items ?? [];
  const wsMemberItems = workspaceMembers.data?.items ?? [];
  const assignable = wsMemberItems.filter((m) => !memberItems.some((pm) => pm.membership_id === m.membership_id));
  const repoItems = repos.data?.items ?? [];

  return (
    <div>
      <PageHeader
        breadcrumb={[{ label: 'Projects', to: `/w/${ws.workspaceId}/projects` }, { label: project.name }]}
        title={project.name}
        description={project.description ?? undefined}
        actions={
          <>
            <ProjectStatusBadge status={project.status} />
            {isAdmin && (
              <>
                <Button variant="secondary" icon="pencil" onClick={openEdit}>Edit</Button>
                {project.status === 'active' ? (
                  <Button variant="secondary" icon="pause" onClick={() => archive.mutate()} loading={archive.isPending}>Archive</Button>
                ) : (
                  <Button variant="secondary" icon="refresh" onClick={() => restore.mutate()} loading={restore.isPending}>Restore</Button>
                )}
              </>
            )}
          </>
        }
      />

      <div className="grid gap-5 lg:grid-cols-2">
        {/* Members */}
        <Card>
          <CardHeader
            title="Members"
            description={`${memberItems.length} assigned`}
            actions={isAdmin && assignable.length > 0 ? (
              <div className="flex items-center gap-2">
                <Select value={memberPick} onChange={(e) => setMemberPick(e.target.value)} className="w-44">
                  <option value="">Add member…</option>
                  {assignable.map((m) => (
                    <option key={m.membership_id} value={m.membership_id}>{m.full_name ?? m.email ?? m.membership_id}</option>
                  ))}
                </Select>
                <Button size="sm" icon="plus" disabled={!memberPick} loading={addMember.isPending} onClick={() => memberPick && addMember.mutate(memberPick)}>Add</Button>
              </div>
            ) : undefined}
          />
          <CardBody>
            {memberItems.length === 0 ? (
              <EmptyState icon="users" title="No members assigned" description={isAdmin ? 'Use the picker above to assign workspace members.' : undefined} />
            ) : (
              <ul className="flex flex-col divide-y divide-border">
                {memberItems.map((m) => (
                  <li key={m.membership_id} className="flex items-center gap-3 py-3 first:pt-0 last:pb-0">
                    <Avatar name={m.full_name ?? m.email} size={36} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-text">{m.full_name ?? m.email ?? 'Member'}</p>
                      <p className="truncate text-xs text-muted-2">Added {formatDateTime(m.added_at)}</p>
                    </div>
                    <RoleBadge role={m.role} />
                    {isAdmin && (
                      <Button size="sm" variant="ghost" icon="trash" onClick={() => removeMember.mutate(m.membership_id)} loading={removeMember.isPending && removeMember.variables === m.membership_id} />
                    )}
                  </li>
                ))}
              </ul>
            )}
          </CardBody>
        </Card>

        {/* Repositories */}
        <Card>
          <CardHeader title="Repositories" description={`${repoItems.length} linked`} />
          <CardBody>
            {repoItems.length === 0 ? (
              <EmptyState icon="github" title="No repositories linked" description="Repositories are connected through the ingestion flow." />
            ) : (
              <ul className="flex flex-col divide-y divide-border">
                {repoItems.map((r) => (
                  <li key={r.repository_id} className="flex items-center gap-3 py-3 first:pt-0 last:pb-0">
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-surface-2 text-text">
                      <Icon name={r.platform === 'github' ? 'github' : 'gitlab'} size={18} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-text">
                        {r.html_url ? (
                          <a href={r.html_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:text-primary">
                            {r.repository_name}
                            <Icon name="external" size={12} />
                          </a>
                        ) : r.repository_name}
                      </p>
                      <p className="truncate text-xs text-muted-2">
                        {r.platform} · {r.is_archived ? 'archived' : 'active'} · {r.monitored ? 'monitored' : 'not monitored'}
                      </p>
                    </div>
                    <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${r.repository_health === 'healthy' ? 'bg-success-soft text-success-fg' : r.repository_health === 'degraded' ? 'bg-warning-soft text-warning-fg' : 'bg-danger-soft text-danger-fg'}`}>
                      {r.repository_health}
                    </span>
                    {isAdmin && (
                      <Button size="sm" variant="ghost" icon="trash" onClick={() => removeRepo.mutate(r.repository_id)} loading={removeRepo.isPending && removeRepo.variables === r.repository_id} />
                    )}
                  </li>
                ))}
              </ul>
            )}
            {isAdmin && (
              <div className="mt-3 flex items-center gap-2 border-t border-border pt-3">
                <Input value={repoId} onChange={(e) => setRepoId(e.target.value)} placeholder="repository UUID" className="font-mono text-xs" />
                <Button size="sm" icon="plus" disabled={!repoId.trim()} loading={addRepo.isPending} onClick={() => addRepo.mutate()}>Add</Button>
              </div>
            )}
          </CardBody>
        </Card>
      </div>

      <Modal
        open={editOpen}
        onClose={() => setEditOpen(false)}
        title="Edit project"
        footer={
          <>
            <Button variant="secondary" onClick={() => setEditOpen(false)}>Cancel</Button>
            <Button onClick={() => update.mutate()} loading={update.isPending} disabled={!editName.trim()}>Save</Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Field label="Name" htmlFor="en" required>
            <Input id="en" value={editName} onChange={(e) => setEditName(e.target.value)} maxLength={100} />
          </Field>
          <Field label="Description" htmlFor="ed" hint="Leave blank to clear.">
            <Textarea id="ed" value={editDesc} onChange={(e) => setEditDesc(e.target.value)} maxLength={500} />
          </Field>
        </div>
      </Modal>
    </div>
  );
}
