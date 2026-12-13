import { NavLink, Link } from 'react-router-dom';
import { cn } from '@/lib/cn';
import { Icon, type IconName } from '@/components/ui/Icon';
import { useOptionalWorkspace } from '@/auth/WorkspaceContext';
import { Avatar } from '@/components/ui/Avatar';
import { useAuthStore } from '@/auth/auth-store';
import { WorkspaceSwitcher } from './WorkspaceSwitcher';

export interface NavItem {
  to: string;
  label: string;
  icon: IconName;
}

function NavRow({ to, label, icon, end }: NavItem & { end?: boolean }) {
  return (
    <NavLink to={to} end={end}>
      {({ isActive }) => (
        <span
          className={cn(
            'group flex items-center gap-3 rounded-xl px-3 py-2 text-sm font-medium transition-colors',
            isActive
              ? 'bg-primary-soft text-primary'
              : 'text-muted hover:bg-surface-2 hover:text-text',
          )}
        >
          <Icon name={icon} size={18} />
          <span className="truncate">{label}</span>
        </span>
      )}
    </NavLink>
  );
}

function SectionLabel({ children }: { children: string }) {
  return (
    <p className="px-3 pb-1.5 pt-4 text-xxs font-semibold uppercase tracking-wider text-muted-2">
      {children}
    </p>
  );
}

export function Sidebar() {
  const ws = useOptionalWorkspace();
  const role = ws?.role;
  const user = useAuthStore((s) => s.user);

  const wsItems: NavItem[] = [];
  if (role === 'admin' || role === 'manager') {
    wsItems.push({ to: 'dashboard', label: 'Dashboard', icon: 'dashboard' });
    wsItems.push({ to: 'projects', label: 'Projects', icon: 'folder' });
    // Settings: managers get a read-only view (server permits GET for both roles)
    wsItems.push({ to: 'settings', label: 'Settings', icon: 'settings' });
  }
  if (role === 'admin') {
    wsItems.push({ to: 'members', label: 'Members', icon: 'users' });
    wsItems.push({ to: 'invitations', label: 'Invitations', icon: 'mail' });
    wsItems.push({ to: 'consent', label: 'Consent overview', icon: 'shield' });
    wsItems.push({ to: 'flags', label: 'Feature flags', icon: 'flag' });
  }
  if (role === 'admin' || role === 'developer') {
    wsItems.push({ to: 'privacy', label: 'My privacy', icon: 'shield' });
  }

  return (
    <nav className="flex h-full flex-col gap-1 px-3 py-4">
      <Link to="/workspaces" className="mb-2 flex items-center gap-2.5 px-3 py-2">
        <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-primary text-primary-fg">
          <Icon name="activity" size={18} />
        </span>
        <span className="text-[15px] font-semibold tracking-tight text-text">DevPulse</span>
      </Link>

      <SectionLabel>General</SectionLabel>
      <NavRow to="/workspaces" label="Workspaces" icon="building" />

      {ws && (
        <>
          <div className="mt-1">
            <WorkspaceSwitcher />
          </div>
          {wsItems.map((item) => (
            <NavRow
              key={item.to}
              to={`/w/${ws.workspaceId}/${item.to}`}
              label={item.label}
              icon={item.icon}
            />
          ))}
        </>
      )}

      <div className="mt-auto">
        <Link
          to="/account/profile"
          className="flex items-center gap-3 rounded-xl px-3 py-2 transition-colors hover:bg-surface-2"
        >
          <Avatar name={user?.full_name} size={28} />
          <span className="flex min-w-0 flex-col">
            <span className="truncate text-sm font-medium text-text">
              {user?.full_name ?? 'Account'}
            </span>
            <span className="truncate text-xs text-muted-2">{user?.email}</span>
          </span>
        </Link>
      </div>
    </nav>
  );
}
