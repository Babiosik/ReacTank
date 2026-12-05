'use client';

import type { VersionPoint } from '@tanks/shared';
import { useMemo, useState } from 'react';
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { num } from '@/lib/format';
import { cn } from '@/lib/utils';
import { Select } from './Select';

const METRICS = {
  damagePerMin: { label: 'Damage / min', fmt: (v: number) => num(v, 0) },
  kd: { label: 'K/D', fmt: (v: number) => num(v, 2) },
  winRate: { label: 'Win rate', fmt: (v: number) => `${num(v * 100, 0)}%` },
  accuracy: { label: 'Accuracy', fmt: (v: number) => `${num(v * 100, 0)}%` },
  healingPerMin: { label: 'Healing / min', fmt: (v: number) => num(v, 0) },
} as const;
type Metric = keyof typeof METRICS;

/**
 * Turret efficiency per balance version: did a rebalance help? One line per
 * turret, x = version. Points with little play time are thin evidence, so
 * the table shows minutes next to each value.
 */
export function VersionTrend({ points, colors }: { points: VersionPoint[]; colors: Record<string, string> }) {
  const [metric, setMetric] = useState<Metric>('damagePerMin');
  const versions = useMemo(() => [...new Set(points.map((p) => p.balanceVersion))].sort((a, b) => a - b), [points]);
  const turrets = useMemo(() => [...new Set(points.map((p) => p.id))].sort(), [points]);
  const at = useMemo(() => new Map(points.map((p) => [`${p.balanceVersion}:${p.id}`, p])), [points]);
  const data = versions.map((v) => {
    const row: Record<string, number | string | null> = { version: v === 0 ? 'built-in' : `v${v}` };
    for (const t of turrets) {
      const value = at.get(`${v}:${t}`)?.[metric];
      row[t] = value === undefined || value === null ? null : value;
    }
    return row;
  });
  const m = METRICS[metric];

  if (!points.length) return <p className="text-sm text-muted-foreground">No matches yet.</p>;
  return (
    <div className="grid gap-4">
      <label className="flex items-center gap-2 text-sm text-muted-foreground">
        Metric
        <Select value={metric} onChange={(e) => setMetric(e.target.value as Metric)}>
          {Object.entries(METRICS).map(([k, v]) => (
            <option key={k} value={k}>
              {v.label}
            </option>
          ))}
        </Select>
      </label>
      <div className="h-72">
        <ResponsiveContainer>
          <LineChart data={data} margin={{ top: 8, right: 16, bottom: 0, left: 0 }}>
            <CartesianGrid stroke="var(--border)" vertical={false} />
            <XAxis dataKey="version" stroke="var(--muted-foreground)" fontSize={12} />
            <YAxis stroke="var(--muted-foreground)" fontSize={12} tickFormatter={(v: number) => m.fmt(v)} width={48} />
            <Tooltip
              contentStyle={{ background: 'var(--popover)', border: '1px solid var(--border)', borderRadius: 8, fontSize: 12 }}
              formatter={(v) => (typeof v === 'number' ? m.fmt(v) : '—')}
            />
            <Legend wrapperStyle={{ fontSize: 12 }} />
            {turrets.map((t) => (
              <Line key={t} type="monotone" dataKey={t} stroke={colors[t] ?? '#888'} strokeWidth={2} dot={{ r: 3 }} connectNulls isAnimationActive={false} />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Turret</TableHead>
            {versions.map((v) => (
              <TableHead key={v} className="text-right">
                {v === 0 ? 'built-in' : `v${v}`}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {turrets.map((t) => (
            <TableRow key={t}>
              <TableCell className="font-medium">
                <span className="mr-2 inline-block size-2.5 rounded-full" style={{ background: colors[t] }} />
                {t}
              </TableCell>
              {versions.map((v, i) => {
                const p = at.get(`${v}:${t}`);
                const value = p?.[metric];
                const prev = i > 0 ? at.get(`${versions[i - 1]}:${t}`)?.[metric] : undefined;
                const delta = typeof value === 'number' && typeof prev === 'number' ? value - prev : null;
                return (
                  <TableCell key={v} className="text-right tabular-nums">
                    {typeof value === 'number' ? m.fmt(value) : '—'}
                    {delta !== null && Math.abs(delta) > 1e-9 && (
                      <span className={cn('ml-1 text-xs', delta > 0 ? 'text-success' : 'text-destructive')}>
                        {delta > 0 ? '▲' : '▼'}
                      </span>
                    )}
                    {p && <div className="text-[10px] text-muted-foreground">{num(p.ms / 60_000, 0)} min</div>}
                  </TableCell>
                );
              })}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
