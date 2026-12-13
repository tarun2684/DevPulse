import { IconButton } from '@/components/ui/Button';
import { useTheme } from '@/lib/theme';
import { UserMenu } from './UserMenu';

export function Topbar({ onToggleSidebar }: { onToggleSidebar: () => void }) {
  const [theme, toggle] = useTheme();

  return (
    <header className="sticky top-0 z-20 flex h-16 items-center justify-between gap-3 border-b border-border bg-bg/80 px-4 backdrop-blur-md sm:px-6">
      <div className="flex items-center gap-2">
        <IconButton icon="menu" label="Menu" className="lg:hidden" onClick={onToggleSidebar} />
        <span className="hidden text-sm text-muted-2 sm:inline">
          Engineering analytics, with developer consent built in.
        </span>
      </div>
      <div className="flex items-center gap-2">
        <IconButton
          icon={theme === 'dark' ? 'sun' : 'moon'}
          label="Toggle theme"
          onClick={toggle}
        />
        <UserMenu />
      </div>
    </header>
  );
}
