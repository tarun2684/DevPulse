import { cn } from '@/lib/cn';
import { initials } from '@/lib/format';

const TONES = [
  'bg-[#6d5efc] text-white',
  'bg-[#0ea5e9] text-white',
  'bg-[#10b981] text-white',
  'bg-[#f59e0b] text-white',
  'bg-[#ec4899] text-white',
  'bg-[#6366f1] text-white',
  'bg-[#14b8a6] text-white',
  'bg-[#f43f5e] text-white',
];

function toneFor(seed: string): string {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return TONES[h % TONES.length];
}

export function Avatar({
  name,
  size = 36,
  className,
  img,
}: {
  name: string | null | undefined;
  size?: number;
  className?: string;
  img?: string | null;
}) {
  const text = initials(name);
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full font-semibold',
        toneFor(name ?? 'x'),
        className,
      )}
      style={{ width: size, height: size, fontSize: size * 0.38 }}
    >
      {img ? (
        // eslint-disable-next-line jsx-a11y/img-redundant-alt
        <img src={img} alt={name ?? 'avatar'} className="h-full w-full object-cover" />
      ) : (
        text
      )}
    </span>
  );
}
