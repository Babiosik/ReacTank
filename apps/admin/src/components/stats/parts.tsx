import type { GroupSummary, StatSummary } from '@tanks/shared';
import { createDefaultConfig, kdRatio, NO_VALUE } from '@tanks/shared';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { num } from '@/lib/format';
import { cn } from '@/lib/utils';

export const TEAMS = ['Blue', 'Red'] as const;
export const TEAM_TEXT = ['text-sky-400', 'text-rose-400'] as const;

const COLORS = Object.fromEntries(Object.entries(createDefaultConfig().weapons).map(([id, w]) => [id, `#${w.color.toString(16).padStart(6, '0')}`]));

/** Turret id with its in-game colour. */
export function Turret({ id }: { id: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="inline-block size-2.5 rounded-full" style={{ background: COLORS[id] ?? 'var(--muted-foreground)' }} />
      {id}
    </span>
  );
}

export function turretColor(id: string): string {
  return COLORS[id] ?? '#888888';
}

export function pct(v: number | null | undefined, digits = 0): string {
  return v === null || v === undefined ? '—' : `${num(v * 100, digits)}%`;
}

export function minutes(ms: number): string {
  const m = ms / 60_000;
  return m < 60 ? `${num(m, m < 10 ? 1 : 0)} min` : `${num(m / 60, 1)} h`;
}

export function Kpi({ label, value, hint }: { label: string; value: ReactNode; hint?: ReactNode }) {
  return (
    <Card className="gap-1 py-4">
      <CardHeader className="px-4">
        <CardDescription>{label}</CardDescription>
        <CardTitle className="text-2xl tabular-nums">{value}</CardTitle>
        {hint && <div className="text-xs text-muted-foreground">{hint}</div>}
      </CardHeader>
    </Card>
  );
}

/** The headline numbers of a summary. */
export function SummaryKpis({ s }: { s: StatSummary }) {
  return (
    <div className="grid gap-3 sm:grid-cols-4 xl:grid-cols-7">
      <Kpi label="Matches" value={s.matches} hint={`${s.wins}W · ${s.losses}L · ${s.draws}D`} />
      <Kpi label="Win rate" value={pct(s.winRate)} />
      <Kpi
        label="Score / round"
        value={s.avgScore === null ? NO_VALUE : num(s.avgScore, 0)}
        hint={s.scoredMatches < s.matches ? `over ${s.scoredMatches} scored rounds` : 'average'}
      />
      <Kpi label="K/D" value={num(kdRatio(s.kills, s.deaths), 1)} hint={`${s.kills} kills · ${s.deaths} deaths`} />
      <Kpi label="Damage / min" value={num(s.damagePerMin, 0)} hint={`${num(s.damage, 0)} total`} />
      <Kpi label="Healing / min" value={num(s.healingPerMin, 0)} hint={`${num(s.healing, 0)} total`} />
      <Kpi label="Accuracy" value={pct(s.accuracy)} hint={`${s.hits} / ${s.shots} shots`} />
    </div>
  );
}

/** Per turret / hull table (favourite first). */
export function GroupTable({ rows, kind }: { rows: GroupSummary[]; kind: 'Turret' | 'Hull' }) {
  if (!rows.length) return <p className="text-sm text-muted-foreground">No matches yet.</p>;
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{kind}</TableHead>
          <TableHead className="text-right">Time</TableHead>
          <TableHead className="text-right">Matches</TableHead>
          <TableHead className="text-right">Win rate</TableHead>
          <TableHead className="text-right">K/D</TableHead>
          <TableHead className="text-right">Dmg/min</TableHead>
          <TableHead className="text-right">Heal/min</TableHead>
          <TableHead className="text-right">Accuracy</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((g) => (
          <TableRow key={g.id}>
            <TableCell className="font-medium">{kind === 'Turret' ? <Turret id={g.id} /> : g.id}</TableCell>
            <TableCell className="text-right tabular-nums">
              {minutes(g.ms)} <span className="text-xs text-muted-foreground">{pct(g.share)}</span>
            </TableCell>
            <TableCell className="text-right tabular-nums">{g.matches}</TableCell>
            <TableCell className="text-right tabular-nums">{pct(g.winRate)}</TableCell>
            <TableCell className="text-right tabular-nums">{num(g.kd, 2)}</TableCell>
            <TableCell className="text-right tabular-nums">{num(g.damagePerMin, 0)}</TableCell>
            <TableCell className="text-right tabular-nums">{num(g.healingPerMin, 0)}</TableCell>
            <TableCell className="text-right tabular-nums">{pct(g.accuracy)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

export function PlayerLink({ accountId, name, bot }: { accountId: number | null; name: string; bot?: boolean }) {
  if (accountId === null) return <span className={cn(bot && 'text-muted-foreground')}>{name}{!bot && <span className="ml-1 text-xs text-muted-foreground">guest</span>}</span>;
  return (
    <Link href={`/players/${accountId}`} className="font-medium hover:underline">
      {name}
    </Link>
  );
}

