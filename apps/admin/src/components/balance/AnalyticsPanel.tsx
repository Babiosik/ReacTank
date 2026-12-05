'use client';

import { dpsByRange, isTtkOutlier, PLAYABLE_HULLS, shotsToKill, ttkMatrix, weaponStats, type GameConfig } from '@tanks/shared';
import { useMemo } from 'react';
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { num } from '@/lib/format';
import { cn } from '@/lib/utils';

const hex = (c: number) => `#${c.toString(16).padStart(6, '0')}`;

function Delta({ now, before }: { now: number; before: number }) {
  if (!Number.isFinite(now) || !Number.isFinite(before) || Math.abs(now - before) < 0.05) return null;
  const up = now > before;
  return (
    <span className={cn('ml-1.5 text-xs', up ? 'text-success' : 'text-destructive')}>
      {up ? '+' : ''}
      {num(now - before)}
    </span>
  );
}

/**
 * Balance analytics of the edited config, live as you type. All numbers come
 * from the pure functions in @tanks/shared (config/analytics.ts); deltas
 * compare with the active version.
 */
export function AnalyticsPanel({ config, active }: { config: GameConfig; active: GameConfig }) {
  const stats = useMemo(() => weaponStats(config), [config]);
  const before = useMemo(() => new Map(weaponStats(active).map((s) => [s.id, s])), [active]);
  const ttk = useMemo(() => ttkMatrix(config, PLAYABLE_HULLS), [config]);
  const ttkBefore = useMemo(() => ttkMatrix(active, PLAYABLE_HULLS), [active]);
  const curve = useMemo(() => dpsByRange(config, 2), [config]);

  return (
    <div className="grid gap-4">
      <div className="grid gap-4 xl:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <Card>
          <CardHeader>
            <CardTitle>Damage per second</CardTitle>
            <CardDescription>Burst: while able to fire non-stop. Sustained: 60 s average with energy and afterburn.</CardDescription>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Turret</TableHead>
                  <TableHead className="text-right">Burst</TableHead>
                  <TableHead className="text-right">Sustained</TableHead>
                  <TableHead className="text-right">Reach</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {stats.map((s) => {
                  const b = before.get(s.id);
                  return (
                    <TableRow key={s.id}>
                      <TableCell className="font-medium">
                        <span className="mr-2 inline-block size-2.5 rounded-full" style={{ background: hex(config.weapons[s.id]!.color) }} />
                        {s.name}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {num(s.burstDps)}
                        {b && <Delta now={s.burstDps} before={b.burstDps} />}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {num(s.sustainedDps)}
                        {b && <Delta now={s.sustainedDps} before={b.sustainedDps} />}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{num(s.reach)} m</TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Time to kill, seconds</CardTitle>
            <CardDescription>
              From full HP, every hit lands. Red = kills 1.5× faster than the median turret for that hull, amber = 1.5× slower.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Turret \ hull</TableHead>
                  {ttk.hulls.map((h) => (
                    <TableHead key={h} className="text-center">
                      {config.hulls[h]!.name}
                      <div className="text-[10px] font-normal">{config.hulls[h]!.maxHp} HP</div>
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {ttk.weapons.map((wid, i) => (
                  <TableRow key={wid} className="hover:bg-transparent">
                    <TableCell className="font-medium">{config.weapons[wid]!.name}</TableCell>
                    {ttk.hulls.map((hid, j) => {
                      const s = ttk.seconds[i]![j]!;
                      const skew = ttk.skew[i]![j]!;
                      const outlier = isTtkOutlier(skew);
                      const fast = outlier && skew < 1;
                      const shots = shotsToKill(config.weapons[wid]!, config.hulls[hid]!.maxHp);
                      const prev = ttkBefore.seconds[i]?.[j];
                      return (
                        <TableCell
                          key={hid}
                          title={`${num(skew, 2)}× the column median${shots ? ` · ${shots} shots` : ''}`}
                          className={cn(
                            'text-center tabular-nums',
                            outlier && (fast ? 'bg-destructive/20 text-destructive' : 'bg-warning/15 text-warning'),
                          )}
                        >
                          {num(s, 1)}
                          {shots !== null && <span className="ml-1 text-[10px] opacity-60">{shots}×</span>}
                          {prev !== undefined && Math.abs(prev - s) >= 0.05 && Number.isFinite(prev) && (
                            <div className="text-[10px] opacity-70">was {num(prev, 1)}</div>
                          )}
                        </TableCell>
                      );
                    })}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Sustained DPS by distance</CardTitle>
          <CardDescription>Each line drops to zero past the turret reach (range + muzzle).</CardDescription>
        </CardHeader>
        <CardContent className="h-80">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={curve} margin={{ top: 8, right: 16, bottom: 8, left: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
              <XAxis dataKey="distance" type="number" unit=" m" stroke="var(--muted-foreground)" fontSize={12} domain={[0, 'dataMax']} />
              <YAxis stroke="var(--muted-foreground)" fontSize={12} width={40} />
              <Tooltip
                contentStyle={{ background: 'var(--popover)', border: '1px solid var(--border)', borderRadius: 8, fontSize: 12 }}
                labelFormatter={(d) => `${d} m`}
                formatter={(v: unknown, name: unknown) => [num(Number(v)), config.weapons[String(name)]?.name ?? String(name)]}
              />
              <Legend formatter={(id: string) => config.weapons[id]?.name ?? id} wrapperStyle={{ fontSize: 12 }} />
              {stats.map((s) => (
                <Line key={s.id} dataKey={s.id} type="stepAfter" dot={false} strokeWidth={2} stroke={hex(config.weapons[s.id]!.color)} isAnimationActive={false} />
              ))}
            </LineChart>
          </ResponsiveContainer>
        </CardContent>
      </Card>
    </div>
  );
}
