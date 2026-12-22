'use client';

import { crystalShares, modLabel, PLAYABLE_HULLS, simulateEconomy, TYPICAL_PLAYER, type EconomyPlayer, type GameConfig } from '@tanks/shared';
import { useMemo, useState } from 'react';
import { CartesianGrid, Legend, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Kpi } from '@/components/stats/parts';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { num } from '@/lib/format';
import { cn } from '@/lib/utils';
import { RankBadge } from './EconomyPanel';

const HOURS = 250;
/** Stage 12a goals (the built-in config is tested against them, see packages/shared/test/economy.test.ts). */
const GOAL = { topMin: 150, topMax: 200, allOpenRank: 25, buyAllMax: 195 };

const COLORS = { draft: 'oklch(0.72 0.16 150)', active: 'oklch(0.65 0.02 260)', cost: 'oklch(0.75 0.15 60)', costActive: 'oklch(0.6 0.08 60)' };

const PLAYER_FIELDS: { key: keyof EconomyPlayer; label: string; unit: string; percent?: boolean; step: number }[] = [
  { key: 'scorePerMinute', label: 'Score per minute', unit: 'pts', step: 1 },
  { key: 'winShare', label: 'Rounds won', unit: '%', percent: true, step: 5 },
  { key: 'roundMinutes', label: 'Round length', unit: 'min', step: 1 },
  { key: 'hoursPerDay', label: 'Play per day', unit: 'h', step: 0.5 },
  { key: 'boxPickupShare', label: 'Drops picked up', unit: '%', percent: true, step: 5 },
];

function hours(h: number | null): string {
  if (h === null) return `> ${HOURS} h`;
  return h < 10 ? `${num(h, 1)} h` : `${num(h, 0)} h`;
}

/** Names of what opens at each rank (items, modifications, paints). */
function unlocksByRank(config: GameConfig): Map<number, string[]> {
  const out = new Map<number, string[]>();
  const add = (rank: number, s: string) => out.set(rank, [...(out.get(rank) ?? []), s]);
  const items = [...Object.values(config.weapons), ...PLAYABLE_HULLS.map((id) => config.hulls[id]!).filter(Boolean)];
  for (const it of items) {
    add(it.rankRequired, `${it.name}${it.price ? ` ${it.price}` : ''}`);
    it.mods.forEach((m, i) => add(m.rankRequired, `${it.name} ${modLabel(i + 1)} ${m.price}`));
  }
  for (const p of Object.values(config.paints)) add(p.rankRequired, `🎨 ${p.name}${p.price ? ` ${p.price}` : ''}`);
  return out;
}

function Goal({ ok }: { ok: boolean }) {
  return <span className={cn('ml-1 text-xs', ok ? 'text-success' : 'text-destructive')}>{ok ? '✓' : '✗'}</span>;
}

/**
 * Economy simulator (stage 12a): how a typical player progresses under the
 * config being edited, next to the active version, before anything is
 * published. Numbers come from the shared simulateEconomy.
 */
export function SimulatorPanel({ config, active }: { config: GameConfig; active: GameConfig }) {
  const [player, setPlayer] = useState<EconomyPlayer>({ ...TYPICAL_PLAYER });
  const run = useMemo(() => simulateEconomy(config, player, HOURS), [config, player]);
  const base = useMemo(() => simulateEconomy(active, player, HOURS), [active, player]);
  const unlocks = useMemo(() => unlocksByRank(config), [config]);
  const same = config === active || JSON.stringify(config) === JSON.stringify(active);

  const data = run.hours.map((h, i) => {
    const b = base.hours[i]!;
    return {
      hour: h.hour,
      rank: h.rank,
      rankActive: b.rank,
      crystals: h.crystals.total,
      crystalsActive: b.crystals.total,
      cost: h.unlockedCost,
      costActive: b.unlockedCost,
    };
  });
  const atBuyAll = run.buyAllHour !== null ? run.hours[run.buyAllHour - 1]! : run.hours.at(-1)!;
  const shares = crystalShares(atBuyAll);
  const allOpenHour = run.rankHours[run.allOpenRank - 1] ?? null;
  const top = run.topRankHour;

  const field = (f: (typeof PLAYER_FIELDS)[number]) => {
    const v = player[f.key];
    return (
      <label key={f.key} className="grid gap-1 text-sm">
        <span className="text-muted-foreground">
          {f.label}, {f.unit}
        </span>
        <Input
          className="h-8 tabular-nums"
          type="number"
          step={f.step}
          value={Number.isFinite(v) ? Math.round((f.percent ? v * 100 : v) * 100) / 100 : ''}
          onChange={(e) => {
            const n = Number(e.target.value);
            setPlayer((p) => ({ ...p, [f.key]: f.percent ? n / 100 : n }));
          }}
        />
      </label>
    );
  };

  const tooltip = { background: 'var(--popover)', border: '1px solid var(--border)', borderRadius: 8, fontSize: 12 };
  return (
    <div className="grid gap-4">
      <Card>
        <CardHeader>
          <CardTitle>Simulated player</CardTitle>
          <CardDescription>
            Expected values, round by round: XP and crystals of a typical round, the first win of the day once per play day, rank rewards on promotion, supply drops from the drop
            config (Economy tab) × the share this player picks up. Nothing is spent. {same ? 'Draft = active version.' : 'Solid lines: the draft; dashed: the active version.'}
          </CardDescription>
        </CardHeader>
        <CardContent className="grid grid-cols-2 gap-3 md:grid-cols-5">{PLAYER_FIELDS.map(field)}</CardContent>
      </Card>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi
          label="Top rank after"
          value={
            <>
              {hours(top)}
              <Goal ok={top !== null && top >= GOAL.topMin && top <= GOAL.topMax} />
            </>
          }
          hint={`goal ${GOAL.topMin}–${GOAL.topMax} h · active ${hours(base.topRankHour)}`}
        />
        <Kpi
          label="Everything open at"
          value={
            <>
              rank {run.allOpenRank}
              <Goal ok={run.allOpenRank <= GOAL.allOpenRank} />
            </>
          }
          hint={`after ${hours(allOpenHour)} · goal ≤ ${GOAL.allOpenRank} · active rank ${base.allOpenRank}`}
        />
        <Kpi
          label="Can buy everything after"
          value={
            <>
              {hours(run.buyAllHour)}
              <Goal ok={run.buyAllHour !== null && top !== null && run.buyAllHour >= top && run.buyAllHour <= GOAL.buyAllMax} />
            </>
          }
          hint={`${num(run.totalCost, 0)} crystals · goal: after the top rank, ≤ ${GOAL.buyAllMax} h · active ${hours(base.buyAllHour)}`}
        />
        <Kpi
          label="Crystals by source"
          value={`${num(shares.rounds * 100, 0)} / ${num(shares.ranks * 100, 0)} / ${num(shares.boxes * 100, 0)}%`}
          hint={`rounds / ranks / boxes at ${hours(atBuyAll.hour)} · goal 70 / 20 / 10`}
        />
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Rank by hours played</CardTitle>
          </CardHeader>
          <CardContent className="h-72">
            <ResponsiveContainer>
              <LineChart data={data} margin={{ top: 8, right: 16, bottom: 0, left: 0 }}>
                <CartesianGrid stroke="var(--border)" vertical={false} />
                <XAxis dataKey="hour" stroke="var(--muted-foreground)" fontSize={12} unit=" h" />
                <YAxis stroke="var(--muted-foreground)" fontSize={12} width={32} domain={[1, config.progression.ranks.length]} allowDecimals={false} />
                <Tooltip contentStyle={tooltip} labelFormatter={(h) => `${h} h`} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <ReferenceLine y={GOAL.allOpenRank} stroke="var(--muted-foreground)" strokeDasharray="2 4" />
                <Line type="stepAfter" dataKey="rank" name="Rank (draft)" stroke={COLORS.draft} strokeWidth={2} dot={false} isAnimationActive={false} />
                {!same && <Line type="stepAfter" dataKey="rankActive" name="Rank (active)" stroke={COLORS.active} strokeDasharray="5 4" dot={false} isAnimationActive={false} />}
              </LineChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Crystals earned vs price of what is open</CardTitle>
          </CardHeader>
          <CardContent className="h-72">
            <ResponsiveContainer>
              <LineChart data={data} margin={{ top: 8, right: 16, bottom: 0, left: 8 }}>
                <CartesianGrid stroke="var(--border)" vertical={false} />
                <XAxis dataKey="hour" stroke="var(--muted-foreground)" fontSize={12} unit=" h" />
                <YAxis stroke="var(--muted-foreground)" fontSize={12} width={56} tickFormatter={(v: number) => num(v, 0)} />
                <Tooltip contentStyle={tooltip} labelFormatter={(h) => `${h} h`} formatter={(v) => (typeof v === 'number' ? num(v, 0) : '—')} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Line type="monotone" dataKey="crystals" name="Earned (draft)" stroke={COLORS.draft} strokeWidth={2} dot={false} isAnimationActive={false} />
                <Line type="stepAfter" dataKey="cost" name="Open, total price (draft)" stroke={COLORS.cost} strokeWidth={2} dot={false} isAnimationActive={false} />
                {!same && <Line type="monotone" dataKey="crystalsActive" name="Earned (active)" stroke={COLORS.active} strokeDasharray="5 4" dot={false} isAnimationActive={false} />}
                {!same && <Line type="stepAfter" dataKey="costActive" name="Open (active)" stroke={COLORS.costActive} strokeDasharray="5 4" dot={false} isAnimationActive={false} />}
              </LineChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Ranks: hours, unlocks, rewards (draft)</CardTitle>
          <CardDescription>Edit thresholds and rewards in the Economy tab, unlock ranks and prices in Turrets / Hulls / Paints.</CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-10">#</TableHead>
                <TableHead>Rank</TableHead>
                <TableHead className="text-right">XP</TableHead>
                <TableHead className="text-right">Reached after</TableHead>
                <TableHead>Opens (price)</TableHead>
                <TableHead className="text-right">Reward</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {config.progression.ranks.map((r, i) => (
                <TableRow key={i}>
                  <TableCell className="tabular-nums">{i + 1}</TableCell>
                  <TableCell className="whitespace-nowrap">
                    <RankBadge icon={r} /> {r.name}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{num(r.xp, 0)}</TableCell>
                  <TableCell className="text-right tabular-nums">{hours(run.rankHours[i] ?? null)}</TableCell>
                  <TableCell className="text-xs text-muted-foreground">{(unlocks.get(i + 1) ?? []).join(' · ') || '—'}</TableCell>
                  <TableCell className="text-right tabular-nums">{r.crystals || '—'}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>By hour (draft)</CardTitle>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="text-right">Hour</TableHead>
                <TableHead className="text-right">Rank</TableHead>
                <TableHead className="text-right">Crystals earned</TableHead>
                <TableHead className="text-right">rounds / ranks / boxes</TableHead>
                <TableHead className="text-right">Price of what is open</TableHead>
                <TableHead className="text-right">Of everything</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {run.hours
                .filter((h) => [1, 2, 5, 10, 15, 20, 30, 40, 50, 60, 75, 90, 100, 125, 150, 175, 185, 200, 225, 250].includes(h.hour) || h.hour === run.buyAllHour)
                .map((h) => (
                  <TableRow key={h.hour} className={cn(h.hour === run.buyAllHour && 'font-medium text-primary')}>
                    <TableCell className="text-right tabular-nums">{h.hour}</TableCell>
                    <TableCell className="text-right tabular-nums">{h.rank}</TableCell>
                    <TableCell className="text-right tabular-nums">{num(h.crystals.total, 0)}</TableCell>
                    <TableCell className="text-right text-xs text-muted-foreground tabular-nums">
                      {num(h.crystals.rounds, 0)} / {num(h.crystals.ranks, 0)} / {num(h.crystals.boxes, 0)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{num(h.unlockedCost, 0)}</TableCell>
                    <TableCell className="text-right tabular-nums">{num((h.crystals.total / (run.totalCost || 1)) * 100, 0)}%</TableCell>
                  </TableRow>
                ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
