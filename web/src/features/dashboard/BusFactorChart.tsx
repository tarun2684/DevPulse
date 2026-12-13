import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
} from 'recharts';
import { useThemeColors } from '@/lib/theme';
import type { BusFactorTrendPoint } from '@/types/api';
import { EmptyState } from '@/components/ui/EmptyState';

function shortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function BusFactorChart({ data }: { data: BusFactorTrendPoint[] | undefined | null }) {
  const c = useThemeColors();
  const hasData = (data ?? []).some((d) => d.bus_factor !== null);

  if (!data || !hasData) {
    return <EmptyState icon="activity" title="No bus factor data yet" description="Commit activity in this range will populate the trend." />;
  }

  return (
    <div className="h-64 w-full">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
          <CartesianGrid strokeDasharray="3 3" stroke={c.border} vertical={false} />
          <XAxis
            dataKey="date"
            tickFormatter={shortDate}
            tick={{ fill: c.muted2, fontSize: 11 }}
            stroke={c.border}
            minTickGap={24}
            tickLine={false}
          />
          <YAxis
            tick={{ fill: c.muted2, fontSize: 11 }}
            stroke={c.border}
            allowDecimals={false}
            domain={[0, 'auto']}
            tickLine={false}
            width={32}
          />
          <Tooltip
            contentStyle={{
              background: 'var(--surface)',
              border: '1px solid var(--border)',
              borderRadius: 12,
              color: 'var(--text)',
              fontSize: 12,
              boxShadow: '0 4px 16px rgba(0,0,0,0.08)',
            }}
            labelFormatter={(l) => shortDate(String(l))}
            formatter={(v: number) => [v ?? '—', 'Bus factor']}
          />
          <Line
            type="monotone"
            dataKey="bus_factor"
            stroke={c.primary}
            strokeWidth={2.25}
            dot={false}
            activeDot={{ r: 4, fill: c.primary }}
            connectNulls={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
