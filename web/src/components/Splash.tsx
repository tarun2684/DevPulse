import { Spinner } from '@/components/ui/Spinner';
import { Icon } from '@/components/ui/Icon';

export function Splash() {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-4">
      <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary text-primary-fg shadow-soft-lg">
        <Icon name="activity" size={26} />
      </span>
      <Spinner size={22} className="text-muted-2" />
    </div>
  );
}
