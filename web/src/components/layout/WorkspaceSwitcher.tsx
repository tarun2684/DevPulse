import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { cn } from '@/lib/cn';
import { Icon } from '@/components/ui/Icon';
import { Avatar } from '@/components/ui/Avatar';
import { useWorkspace } from '@/auth/WorkspaceContext';
import { useWorkspaces } from '@/features/workspaces/workspaces-api';
import { useClickOutside } from '@/lib/hooks';

export function WorkspaceSwitcher() {
  const ws = useWorkspace();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useClickOutside(ref, () => setOpen(false), open);
  const navigate = useNavigate();
  const { data, isLoading } = useWorkspaces();

  const items = data?.items ?? [];

  return (
    <div className="relative px-3" ref={ref}>
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-2.5 rounded-xl border border-border bg-surface px-2.5 py-2 text-left transition-colors hover:bg-surface-2"
      >
        <Avatar name={ws.name} img={ws.logoUrl} size={26} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium text-text">{ws.name}</span>
          <span className="block text-xxs text-muted-2 capitalize">{ws.role}</span>
        </span>
        <Icon name="chevron-down" size={16} className={cn('text-muted-2 transition-transform', open && 'rotate-180')} />
      </button>

      {open && (
        <div className="absolute left-3 right-3 top-full z-30 mt-1.5 animate-fade-in rounded-xl border border-border bg-surface p-1.5 shadow-soft-lg">
          <p className="px-2.5 py-1.5 text-xxs font-semibold uppercase tracking-wider text-muted-2">
            Your workspaces
          </p>
          <div className="max-h-64 overflow-y-auto">
            {isLoading && <p className="px-2.5 py-2 text-sm text-muted-2">Loading…</p>}
            {items.map((w) => (
              <button
                key={w.id}
                onClick={() => {
                  setOpen(false);
                  const dest = w.my_role === 'developer' ? 'privacy' : 'dashboard';
                  navigate(`/w/${w.id}/${dest}`);
                }}
                className={cn(
                  'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors',
                  w.id === ws.workspaceId ? 'bg-primary-soft' : 'hover:bg-surface-2',
                )}
              >
                <Avatar name={w.name} img={w.logo_url} size={26} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-text">{w.name}</span>
                  <span className="block text-xxs text-muted-2 capitalize">{w.my_role}</span>
                </span>
                {w.id === ws.workspaceId && <Icon name="check" size={15} className="text-primary" />}
              </button>
            ))}
          </div>
          <div className="mt-1 border-t border-border pt-1">
            <button
              onClick={() => {
                setOpen(false);
                navigate('/workspaces/new');
              }}
              className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm font-medium text-primary transition-colors hover:bg-surface-2"
            >
              <Icon name="plus" size={16} />
              Create workspace
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
