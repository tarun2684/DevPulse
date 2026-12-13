/** Display formatting helpers. All are null/undefined safe. */

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatRelative(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const diff = Date.now() - d.getTime();
  const abs = Math.abs(diff);
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;
  const week = 7 * day;
  const fmt = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`;
  if (abs < minute) return diff >= 0 ? 'just now' : 'in a moment';
  if (abs < hour) {
    const n = Math.round(abs / minute);
    return diff >= 0 ? `${fmt(n, 'minute')} ago` : `in ${fmt(n, 'minute')}`;
  }
  if (abs < day) {
    const n = Math.round(abs / hour);
    return diff >= 0 ? `${fmt(n, 'hour')} ago` : `in ${fmt(n, 'hour')}`;
  }
  if (abs < week) {
    const n = Math.round(abs / day);
    return diff >= 0 ? `${fmt(n, 'day')} ago` : `in ${fmt(n, 'day')}`;
  }
  return formatDate(iso);
}

export function formatNumber(n: number | null | undefined): string {
  if (n === null || n === undefined || Number.isNaN(n)) return '—';
  return n.toLocaleString(undefined, { maximumFractionDigits: 1 });
}

export function formatCompact(n: number | null | undefined): string {
  if (n === null || n === undefined || Number.isNaN(n)) return '—';
  if (Math.abs(n) < 1000) return String(Math.round(n));
  return n.toLocaleString(undefined, { notation: 'compact', maximumFractionDigits: 1 });
}

export function formatPercent(value: number | null | undefined, digits = 1): string {
  if (value === null || value === undefined || Number.isNaN(value)) return '—';
  return `${(value * (value <= 1 ? 100 : 1)).toFixed(digits)}%`;
}

/** Converts a seconds value into a compact human duration (e.g. "2d 4h", "12m"). */
export function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || Number.isNaN(seconds)) return '—';
  if (seconds < 60) return `${Math.round(seconds)}s`;
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  if (days > 0) return `${days}d ${hours % 24}h`;
  if (hours > 0) return `${hours}h ${minutes % 60}m`;
  return `${minutes}m`;
}

export function formatLines(n: number | null | undefined): string {
  if (n === null || n === undefined || Number.isNaN(n)) return '—';
  if (Math.abs(n) < 1000) return String(n);
  return n.toLocaleString(undefined, { notation: 'compact', maximumFractionDigits: 1 });
}

export function initials(name: string | null | undefined): string {
  if (!name) return '?';
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function todayISODate(): string {
  return new Date().toISOString().slice(0, 10);
}

export function isoDateDaysAgo(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return d.toISOString().slice(0, 10);
}

const WEEKDAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
/** working_days are ISO weekday numbers 1=Mon..7=Sun. */
export function weekdayLabel(n: number): string {
  return WEEKDAY_LABELS[(n - 1 + 7) % 7] ?? String(n);
}
export function weekdayLabels(days: number[]): string[] {
  return [...days].sort((a, b) => a - b).map(weekdayLabel);
}
