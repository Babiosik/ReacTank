'use client';

import { dpsByRange, hullBalance, isTtkOutlier, MAX_MOD, PLAYABLE_HULLS, resolveConfig, shotsToKill, ttkMatrix, weaponStats, type GameConfig } from '@tanks/shared';
import { useMemo, useState } from 'react';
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

/** M0..M3 picker (TTK matrix levels). */
function LevelPicker({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  return (
    <div className="flex items-center gap-1 text-xs">
      <span className="mr-1 text-muted-foreground">{label}</span>
      {Array.from({ length: MAX_MOD + 1 }, (_, l) => (
        <button
          key={l}
          type="button"
          onClick={() => onChange(l)}
          className={cn('border px-2 py-0.5 tabular-nums', l === value ? 'border-primary bg-primary text-primary-foreground' : 'hover:bg-muted')}
        >
          M{l}
        </button>
      ))}
    </div>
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
  const [wl, setWl] = useState(0);
  const [hl, setHl] = useState(0);
  const modded = wl > 0 || hl > 0;
  const res = useMemo(() => resolveConfig(config), [config]);
  const ttk = useMemo(() => ttkMatrix(config, PLAYABLE_HULLS, { weaponLevel: wl, hullLevel: hl }), [config, wl, hl]);
  const ttkBefore = useMemo(() => ttkMatrix(active, PLAYABLE_HULLS, { weaponLevel: wl, hullLevel: hl }), [active, wl, hl]);
  const hullRows = useMemo(() => hullBalance(config, PLAYABLE_HULLS, { weaponLevel: wl, hullLevel: hl }), [config, wl, hl]);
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
              Pick modification levels to see how M1–M3 move the balance (% = change against M0 vs M0). Last row: hull
              index = median TTK × speed^0.75 × turn^0.25 × side area^-0.25, 1 = median hull; amber outside 0.8–1.25, or when
              another hull beats it in HP, speed and turn rate at once.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="mb-3 flex flex-wrap gap-4">
              <LevelPicker label="Turrets" value={wl} onChange={setWl} />
              <LevelPicker label="Hulls" value={hl} onChange={setHl} />
            </div>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Turret \ hull</TableHead>
                  {ttk.hulls.map((h) => (
                    <TableHead key={h} className="text-center">
                      {config.hulls[h]!.name}
                      <div className="text-[10px] font-normal">{res.hulls[h]![hl]!.maxHp} HP</div>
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
                      const shots = shotsToKill(res.weapons[wid]![wl]!, res.hulls[hid]![hl]!.maxHp);
                      const prev = ttkBefore.seconds[i]?.[j];
                      const base = ttk.base[i]![j]!;
                      const vsBase = modded && Number.isFinite(base) && Number.isFinite(s) && base > 0 ? (s / base - 1) * 100 : null;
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
                          {vsBase !== null && Math.abs(vsBase) >= 0.5 && (
                            <div className={cn('text-[10px]', vsBase < 0 ? 'text-destructive' : 'text-success')}>
                              {vsBase > 0 ? '+' : ''}
                              {num(vsBase, 0)}% vs M0
                            </div>
                          )}
                          {prev !== undefined && Math.abs(prev - s) >= 0.05 && Number.isFinite(prev) && (
                            <div className="text-[10px] opacity-70">was {num(prev, 1)}</div>
                          )}
                        </TableCell>
                      );
                    })}
                  </TableRow>
                ))}
                <TableRow className="hover:bg-transparent" data-testid="hull-index">
                  <TableCell className="font-medium">Hull index</TableCell>
                  {hullRows.map((r) => {
                    const bad = isTtkOutlier(r.index, 1.25) || r.dominatedBy !== null;
                    return (
                      <TableCell
                        key={r.id}
                        title={`median TTK ${num(r.ttk, 1)} s · ${num(r.maxSpeed, 1)} m/s · ${num(r.area, 1)} m²${r.dominatedBy ? ` · beaten by ${config.hulls[r.dominatedBy]!.name}` : ''}`}
                        className={cn('text-center font-medium tabular-nums', bad && 'bg-warning/15 text-warning')}
                      >
                        {num(r.index, 2)}
                      </TableCell>
                    );
                  })}
                </TableRow>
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
