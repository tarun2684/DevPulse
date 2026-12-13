import { useRef, useState } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { cn } from '@/lib/cn';
import { Icon } from '@/components/ui/Icon';
import { Avatar } from '@/components/ui/Avatar';
import { useAuthStore } from '@/auth/auth-store';
import { useClickOutside } from '@/lib/hooks';
import { toast } from '@/lib/toast';

export function UserMenu() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useClickOutside(ref, () => setOpen(false), open);
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);

  const onLogout = async () => {
    setOpen(false);
    await logout();
    toast.info('Signed out');
    navigate('/login', { replace: true });
  };

  const items = [
    { label: 'Profile', to: '/account/profile', icon: 'user' as const },
    { label: 'Password', to: '/account/password', icon: 'key' as const },
    { label: 'Active sessions', to: '/account/sessions', icon: 'clock' as const },
  ];

  return (
    <div className="relative" ref={ref}>
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex items-center gap-2 rounded-xl border border-border bg-surface py-1.5 pl-1.5 pr-2.5 transition-colors hover:bg-surface-2"
      >
        <Avatar name={user?.full_name} size={28} />
        <Icon name="chevron-down" size={15} className={cn('text-muted-2 transition-transform', open && 'rotate-180')} />
      </button>

      {open && (
        <div className="absolute right-0 top-full z-30 mt-1.5 w-60 animate-fade-in rounded-xl border border-border bg-surface p-1.5 shadow-soft-lg">
          <div className="flex items-center gap-2.5 px-2.5 py-2">
            <Avatar name={user?.full_name} size={34} />
            <div className="min-w-0">
              <p className="truncate text-sm font-medium text-text">{user?.full_name}</p>
              <p className="truncate text-xs text-muted-2">{user?.email}</p>
            </div>
          </div>
          <div className="my-1 border-t border-border" />
          {items.map((it) => (
            <Link
              key={it.to}
              to={it.to}
              onClick={() => setOpen(false)}
              className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm text-text transition-colors hover:bg-surface-2"
            >
              <Icon name={it.icon} size={16} className="text-muted-2" />
              {it.label}
            </Link>
          ))}
          <div className="my-1 border-t border-border" />
          <button
            onClick={onLogout}
            className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm text-danger transition-colors hover:bg-danger-soft"
          >
            <Icon name="logout" size={16} />
            Sign out
          </button>
        </div>
      )}
    </div>
  );
}
