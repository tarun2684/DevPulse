import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { useWorkspace } from '@/auth/WorkspaceContext';
import { projectsApi, useProjects, useInvalidateProjects } from './projects-api';
import { PageHeader } from '@/components/shared/PageHeader';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Tabs } from '@/components/ui/Tabs';
import { Modal } from '@/components/ui/Modal';
import { Field, Input, Textarea } from '@/components/ui/Field';
import { ProjectStatusBadge } from '@/components/shared/Status';
import { EmptyState } from '@/components/ui/EmptyState';
import { ErrorState, apiErrorMessage } from '@/components/shared/States';
import { Icon } from '@/components/ui/Icon';
import { toast } from '@/lib/toast';
import type { ProjectStatus } from '@/types/api';

export function ProjectsPage() {
  const ws = useWorkspace();
  const isAdmin = ws.role === 'admin';
  const navigate = useNavigate();
  const [status, setStatus] = useState<ProjectStatus>('active');
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const { invalidate, toast: notify } = useInvalidateProjects(ws.workspaceId);

  const { data, isLoading, isError, refetch } = useProjects(ws.workspaceId, status);

  const create = useMutation({
    mutationFn: () => projectsApi.create(ws.workspaceId, { name: name.trim(), description: description.trim() || undefined }),
    onSuccess: () => {
      setCreateOpen(false);
      setName('');
      setDescription('');
      invalidate();
      notify({ variant: 'success', message: 'Project created' });
    },
    onError: (e) => notify({ variant: 'error', message: apiErrorMessage(e, 'Could not create the project.') }),
  });
  const archive = useMutation({
    mutationFn: (id: string) => projectsApi.archive(ws.workspaceId, id),
    onSuccess: () => { invalidate(); toast.success('Project archived'); },
    onError: (e) => toast.error(apiErrorMessage(e, 'Could not archive the project.')),
  });
  const restore = useMutation({
    mutationFn: (id: string) => projectsApi.restore(ws.workspaceId, id),
    onSuccess: () => { invalidate(); toast.success('Project restored'); },
    onError: (e) => toast.error(apiErrorMessage(e, 'Could not restore the project.')),
  });

  const items = data?.items ?? [];

  return (
    <div>
      <PageHeader
        title="Projects"
        description="Group repositories and members into deliverable units."
        actions={isAdmin ? <Button icon="plus" onClick={() => setCreateOpen(true)}>New project</Button> : undefined}
      />

      <Tabs<ProjectStatus>
        value={status}
        onChange={setStatus}
        className="mb-4"
        tabs={[
          { id: 'active', label: 'Active' },
          { id: 'archived', label: 'Archived' },
          { id: 'pending_delete', label: 'Pending delete' },
        ]}
      />

      {isLoading && (
        <div className="grid gap-3 sm:grid-cols-2">
          {Array.from({ length: 4 }).map((_, i) => <div key={i} className="card h-32 skeleton" />)}
        </div>
      )}
      {isError && <ErrorState onRetry={() => refetch()} />}
      {!isLoading && !isError && items.length === 0 && (
        <Card>
          <EmptyState
            icon="folder"
            title={status === 'active' ? 'No active projects' : `No ${status.replace('_', ' ')} projects`}
            description={isAdmin && status === 'active' ? 'Create a project to organize repositories and members.' : undefined}
            action={isAdmin && status === 'active' ? <Button icon="plus" onClick={() => setCreateOpen(true)}>New project</Button> : undefined}
          />
        </Card>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        {items.map((p) => (
          <Card key={p.id} className="group">
            <button onClick={() => navigate(`/w/${ws.workspaceId}/projects/${p.id}`)} className="block w-full p-5 text-left transition-colors hover:bg-surface-2/50">
              <div className="flex items-start justify-between gap-3">
                <div className="flex min-w-0 items-center gap-2.5">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary-soft text-primary">
                    <Icon name="folder" size={18} />
                  </span>
                  <div className="min-w-0">
                    <h3 className="truncate font-semibold text-text">{p.name}</h3>
                    <ProjectStatusBadge status={p.status} />
                  </div>
                </div>
                <Icon name="chevron-right" size={16} className="text-muted-2 transition-transform group-hover:translate-x-0.5" />
              </div>
              {p.description && <p className="mt-3 line-clamp-2 text-sm text-muted">{p.description}</p>}
              <div className="mt-3 flex items-center gap-4 text-xs text-muted-2">
                <span className="flex items-center gap-1"><Icon name="users" size={13} />{p.member_count} members</span>
                <span className="flex items-center gap-1"><Icon name="github" size={13} />{p.repo_count} repos</span>
              </div>
            </button>
            {isAdmin && p.status === 'active' && (
              <div className="border-t border-border px-5 py-2 text-right">
                <Button size="sm" variant="ghost" icon="pause" onClick={() => archive.mutate(p.id)} loading={archive.isPending && archive.variables === p.id}>Archive</Button>
              </div>
            )}
            {isAdmin && p.status === 'archived' && (
              <div className="border-t border-border px-5 py-2 text-right">
                <Button size="sm" variant="ghost" icon="refresh" onClick={() => restore.mutate(p.id)} loading={restore.isPending && restore.variables === p.id}>Restore</Button>
              </div>
            )}
          </Card>
        ))}
      </div>

      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="New project"
        description="Group repositories and members into a deliverable."
        footer={
          <>
            <Button variant="secondary" onClick={() => setCreateOpen(false)}>Cancel</Button>
            <Button onClick={() => create.mutate()} loading={create.isPending} disabled={!name.trim()}>Create</Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Field label="Name" htmlFor="pname" required>
            <Input id="pname" value={name} onChange={(e) => setName(e.target.value)} placeholder="Payments API" autoFocus maxLength={100} />
          </Field>
          <Field label="Description (optional)" htmlFor="pdesc" hint="Up to 500 characters.">
            <Textarea id="pdesc" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Handles all payment flows" maxLength={500} />
          </Field>
        </div>
      </Modal>
    </div>
  );
}
