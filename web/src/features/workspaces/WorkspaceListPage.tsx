import { useNavigate } from 'react-router-dom';
import { useWorkspaces } from './workspaces-api';
import { PageHeader } from '@/components/shared/PageHeader';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Avatar } from '@/components/ui/Avatar';
import { RoleBadge } from '@/components/shared/Status';
import { EmptyState } from '@/components/ui/EmptyState';
import { ErrorState } from '@/components/shared/States';
import { Icon } from '@/components/ui/Icon';
import { formatDateTime } from '@/lib/format';

export function WorkspaceListPage() {
  const navigate = useNavigate();
  const { data, isLoading, isError, refetch } = useWorkspaces();
  const items = data?.items ?? [];

  return (
    <div>
      <PageHeader
        title="Workspaces"
        description="The teams you're an active member of."
        actions={
          <Button icon="plus" onClick={() => navigate('/workspaces/new')}>
            New workspace
          </Button>
        }
      />

      {isLoading && (
        <div className="grid gap-4 sm:grid-cols-2">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="card h-36 skeleton" />
          ))}
        </div>
      )}

      {isError && <ErrorState onRetry={() => refetch()} message="We couldn't load your workspaces." />}

      {!isLoading && !isError && items.length === 0 && (
        <Card>
          <EmptyState
            icon="building"
            title="No workspaces yet"
            description="Create your first workspace to start tracking engineering metrics. You'll become its admin automatically."
            action={
              <Button icon="plus" onClick={() => navigate('/workspaces/new')}>
                Create workspace
              </Button>
            }
          />
        </Card>
      )}

      {!isLoading && !isError && items.length > 0 && (
        <div className="grid gap-4 sm:grid-cols-2">
          {items.map((w) => (
            <button
              key={w.id}
              onClick={() => navigate(`/w/${w.id}/dashboard`)}
              className="card group p-5 text-left transition-all hover:-translate-y-0.5 hover:shadow-soft-lg"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex min-w-0 items-center gap-3">
                  <Avatar name={w.name} img={w.logo_url} size={44} />
                  <div className="min-w-0">
                    <h3 className="truncate text-base font-semibold text-text">{w.name}</h3>
                    <p className="truncate text-xs text-muted-2">{w.slug}</p>
                  </div>
                </div>
                <RoleBadge role={w.my_role} />
              </div>
              <div className="mt-4 flex items-center justify-between text-xs text-muted-2">
                <span className="flex items-center gap-1.5">
                  <Icon name="clock" size={13} />
                  {w.timezone}
                </span>
                <span>Created {formatDateTime(w.created_at)}</span>
              </div>
              <div className="mt-3 flex items-center justify-end text-primary opacity-0 transition-opacity group-hover:opacity-100">
                <span className="flex items-center gap-1 text-xs font-medium">
                  Open <Icon name="chevron-right" size={14} />
                </span>
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
