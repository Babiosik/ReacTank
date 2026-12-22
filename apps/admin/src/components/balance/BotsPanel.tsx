'use client';

import {
  BOT_FEATURES,
  curveShape,
  skillParam,
  skillProgress,
  unlockRanks,
  type BenchPoint,
  type BotFeature,
  type BotSkillConfig,
  type GameConfig,
  type MapData,
} from '@tanks/shared';
import { useEffect, useMemo, useRef, useState } from 'react';
import { CartesianGrid, Legend, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Kpi } from '@/components/stats/parts';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { runBotBench } from '@/lib/botBench';
import { BOT_FEATURE_INFO, BOT_PARAM_DEFS, toDisplay, type FieldDef } from '@/lib/fields';
import { num } from '@/lib/format';
import { FieldInput } from './FieldInput';
import type { Editor } from './useEditor';

const COLORS = { draft: 'oklch(0.72 0.16 150)', active: 'oklch(0.65 0.02 260)', bench: 'oklch(0.65 0.17 250)' };
const tooltip = { background: 'var(--popover)', border: '1px solid var(--border)', borderRadius: 8, fontSize: 12 };
const RANGE_FIELDS = (unit: string, kind: FieldDef<unknown>['kind'], step?: number): FieldDef<{ novice: number; expert: number }>[] => [
  { key: 'novice', label: 'Rank 1', kind, unit, step },
  { key: 'expert', label: 'Top rank', kind, unit, step },
];

export interface BotsExtra {
  /** Published battle maps the benchmark runs on. */
  maps: MapData[];
  /** Game client URL (dev test drive). */
  gameUrl: string;
}

/** Feature names per unlock rank (chart marks). */
function marks(skill: BotSkillConfig, ranks: number): { rank: number; label: string }[] {
  return unlockRanks(skill, ranks).map((rank) => ({
    rank,
    label: BOT_FEATURES.filter((f) => skill.features[f] === rank).map((f) => BOT_FEATURE_INFO[f].label).join(', '),
  }));
}

/**
 * Bot skill by rank (stage 15a): parameters (rank 1 → top rank), feature
 * unlock ranks, the sawtooth reset and the benchmark curve "effective
 * difficulty by rank" (Web Workers, on the draft as it is now).
 */
export function BotsPanel({ ed, active, extra }: { ed: Editor; active: GameConfig; extra?: BotsExtra }) {
  const skill = ed.config.botSkill;
  const base = active.botSkill;
  const n = ed.config.progression.ranks.length;
  const set = ed.setBotSkill;
  const err = (p: string) => ed.errorAt(`botSkill.${p}`);

  const progress = useMemo(
    () =>
      Array.from({ length: n }, (_, i) => ({
        rank: i + 1,
        draft: Math.round(skillProgress(skill, i + 1, n) * 1000) / 10,
        active: Math.round(skillProgress(base, i + 1, active.progression.ranks.length) * 1000) / 10,
      })),
    [skill, base, n, active.progression.ranks.length],
  );
  const same = JSON.stringify(skill) === JSON.stringify(base);
  const unlockMarks = useMemo(() => marks(skill, n), [skill, n]);

  return (
    <div className="grid gap-4">
      <BenchCard config={ed.config} maps={extra?.maps ?? []} marks={unlockMarks} />

      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Parameter progress (sawtooth)</CardTitle>
            <CardDescription>
              0 % = rank 1 values, 100 % = top rank values. On every feature unlock the reset share of what was gained since the previous one is taken back.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            <div className="h-56">
              <ResponsiveContainer>
                <LineChart data={progress} margin={{ top: 8, right: 16, bottom: 0, left: 0 }}>
                  <CartesianGrid stroke="var(--border)" vertical={false} />
                  <XAxis dataKey="rank" stroke="var(--muted-foreground)" fontSize={12} />
                  <YAxis stroke="var(--muted-foreground)" fontSize={12} width={36} unit="%" domain={[0, 100]} />
                  <Tooltip contentStyle={tooltip} labelFormatter={(r) => `Rank ${r}`} />
                  {unlockMarks.map((m) => (
                    <ReferenceLine key={m.rank} x={m.rank} stroke="var(--border)" />
                  ))}
                  <Line type="linear" dataKey="draft" name="Draft" stroke={COLORS.draft} strokeWidth={2} dot={false} isAnimationActive={false} />
                  {!same && <Line type="linear" dataKey="active" name="Active" stroke={COLORS.active} strokeDasharray="5 4" dot={false} isAnimationActive={false} />}
                </LineChart>
              </ResponsiveContainer>
            </div>
            <div className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
              <FieldInput
                def={{ key: 'resetFraction', label: 'Reset on unlock', kind: 'number', unit: '0..1', step: 0.05, hint: 'Share of the gain since the previous feature taken back when a feature opens' }}
                value={skill.resetFraction}
                baseline={base.resetFraction}
                error={err('resetFraction')}
                onChange={(v) => set((s) => ({ ...s, resetFraction: v as number }))}
              />
              <FieldInput
                def={{ key: 'cautious', label: 'Retreat HP, cautious', kind: 'number', unit: '× HP', step: 0.05, hint: 'Aggression 0 (with the retreat feature)' }}
                value={skill.retreatHp.cautious}
                baseline={base.retreatHp.cautious}
                error={err('retreatHp.cautious')}
                onChange={(v) => set((s) => ({ ...s, retreatHp: { ...s.retreatHp, cautious: v as number } }))}
              />
              <FieldInput
                def={{ key: 'reckless', label: 'Retreat HP, reckless', kind: 'number', unit: '× HP', step: 0.05, hint: 'Aggression 1' }}
                value={skill.retreatHp.reckless}
                baseline={base.retreatHp.reckless}
                error={err('retreatHp.reckless')}
                onChange={(v) => set((s) => ({ ...s, retreatHp: { ...s.retreatHp, reckless: v as number } }))}
              />
              <FieldInput
                def={{ key: 'swayToFire', label: 'Wait for sway below', kind: 'angle', unit: '°', step: 0.5, hint: 'With leading: holds a shot while the hull rocks more' }}
                value={skill.swayToFire}
                baseline={base.swayToFire}
                error={err('swayToFire')}
                onChange={(v) => set((s) => ({ ...s, swayToFire: v as number }))}
              />
            </div>
            <p className="text-xs text-muted-foreground">
              Aggression is a trait, not a skill: every bot gets one from cautious to reckless (spread evenly over a team), whatever its rank. It sets how close it fights,
              how long it chases, when it retreats and how soon it comes back.
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Features by rank</CardTitle>
            <CardDescription>Each opens at its rank and stays. Marked ones switch on but do nothing yet (stage 15b).</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-2">
            <div className="flex items-center justify-between gap-3 text-sm">
              <span>
                <b>Base</b> <span className="text-muted-foreground">— wanders, sees, shoots where the target is, gets unstuck</span>
              </span>
              <span className="w-20 text-right tabular-nums text-muted-foreground">1</span>
            </div>
            {BOT_FEATURES.map((f) => (
              <FeatureRow key={f} f={f} value={skill.features[f]} baseline={base.features[f]} error={err(`features.${f}`)} max={n} onChange={(r) => set((s) => ({ ...s, features: { ...s.features, [f]: r } }))} />
            ))}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Parameters</CardTitle>
          <CardDescription>Rank 1 (novice) and top rank (expert) values; ranks in between follow the sawtooth progress.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 lg:grid-cols-2">
          {BOT_PARAM_DEFS.map((p) => (
            <div key={p.key} className="grid gap-2 rounded-md border p-3">
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-sm font-medium">{p.label}</span>
                <span className="text-xs text-muted-foreground tabular-nums">
                  {[8, 16, 24].filter((r) => r <= n).map((r) => `r${r}: ${num(toDisplay(p.kind, skillParam(skill, p.key, skillProgress(skill, r, n))), p.kind === 'int' ? 0 : 2)}`).join(' · ')}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-3">
                {RANGE_FIELDS(p.unit, p.kind, p.step).map((f) => (
                  <FieldInput
                    key={f.key}
                    def={f}
                    value={skill.params[p.key][f.key]}
                    baseline={base.params[p.key][f.key]}
                    error={err(`params.${p.key}.${f.key}`)}
                    onChange={(v) => set((s) => ({ ...s, params: { ...s.params, [p.key]: { ...s.params[p.key], [f.key]: v as number } } }))}
                  />
                ))}
              </div>
              <p className="text-xs text-muted-foreground">{p.hint}</p>
            </div>
          ))}
        </CardContent>
      </Card>

      {extra && <DevTestDrive maps={extra.maps} gameUrl={extra.gameUrl} ranks={n} />}
    </div>
  );
}

function FeatureRow({ f, value, baseline, error, max, onChange }: { f: BotFeature; value: number; baseline: number; error?: string; max: number; onChange: (r: number) => void }) {
  const info = BOT_FEATURE_INFO[f];
  return (
    <div className="flex items-center justify-between gap-3 text-sm">
      <span className="min-w-0">
        <b>{info.label}</b> <span className="text-muted-foreground">— {info.hint}</span>
        {error && <span className="block text-xs text-destructive">{error}</span>}
      </span>
      <Input
        type="number"
        min={1}
        max={max}
        value={value}
        aria-invalid={!!error}
        className={`h-8 w-20 shrink-0 text-right tabular-nums ${value !== baseline ? 'border-primary' : ''}`}
        onChange={(e) => {
          const r = Number(e.target.value);
          if (Number.isInteger(r)) onChange(r);
        }}
      />
    </div>
  );
}

/** "Effective difficulty by rank": benchmark battles of every rank against reference bots, in Web Workers. */
function BenchCard({ config, maps, marks: unlockMarks }: { config: GameConfig; maps: MapData[]; marks: { rank: number; label: string }[] }) {
  const [points, setPoints] = useState<BenchPoint[]>([]);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [usedJson, setUsedJson] = useState<string | null>(null);
  const [battles, setBattles] = useState(8);
  const cancel = useRef<(() => void) | null>(null);
  useEffect(() => () => cancel.current?.(), []);
  const n = config.progression.ranks.length;
  const battleMaps = maps.filter((m) => m.battle);
  const json = JSON.stringify({ skill: config.botSkill, battles });
  const stale = usedJson !== null && usedJson !== json;

  const run = () => {
    cancel.current?.();
    setPoints([]);
    setProgress({ done: 0, total: n });
    setUsedJson(json);
    cancel.current = runBotBench(
      config,
      { battles, battleMs: 90_000, maps: battleMaps.length ? battleMaps : undefined },
      (p, done, total) => {
        setPoints((ps) => [...ps, p].sort((a, b) => a.rank - b.rank));
        setProgress({ done, total });
      },
      () => setProgress(null),
    );
  };
  const shape = points.length === n ? curveShape(points) : null;
  const data = points.map((p) => ({ rank: p.rank, score: Math.round(p.score * 10) / 10, kd: Math.round(p.kd * 100) / 100 }));

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          Effective difficulty by rank
          {stale && <Badge variant="secondary">parameters changed — recalculate</Badge>}
        </CardTitle>
        <CardDescription>
          Bots of each rank against reference bots of rank {Math.ceil(n / 2)} with the same gear, on {battleMaps.length ? battleMaps.map((m) => m.name).join(', ') : 'the built-in maps'}, both sides,{' '}
          {battles} battles × 90 s per rank. 50 = as strong as the reference (mean of kill share and damage share). Same numbers as <code>pnpm bench:bots</code>.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <div className="flex flex-wrap items-end gap-3">
          <div className="grid gap-1.5">
            <Label htmlFor="bench-battles">Battles per rank</Label>
            <Input id="bench-battles" type="number" min={2} max={40} value={battles} className="h-8 w-24 text-right" onChange={(e) => setBattles(Math.max(2, Math.min(40, Number(e.target.value) || 2)))} />
          </div>
          <Button onClick={run} disabled={progress !== null}>
            {progress ? `Running… ${progress.done}/${progress.total}` : points.length ? 'Recalculate' : 'Calculate'}
          </Button>
          {progress && (
            <Button variant="outline" onClick={() => (cancel.current?.(), setProgress(null))}>
              Stop
            </Button>
          )}
          {shape && (
            <div className="flex gap-3">
              <Kpi label="Rank 1" value={num(points[0]!.score, 1)} />
              <Kpi label={`Rank ${n}`} value={num(points[n - 1]!.score, 1)} />
              <Kpi label="Worst drop" value={num(shape.maxDrop, 1)} hint="Below the best of any lower rank; ~1–2 is benchmark noise" />
              <Kpi label="Biggest step" value={num(shape.maxJump, 1)} />
            </div>
          )}
        </div>
        <div className="h-80">
          {points.length === 0 ? (
            <p className="pt-10 text-center text-sm text-muted-foreground">Press Calculate to run the benchmark on the draft (about half a minute).</p>
          ) : (
            <ResponsiveContainer>
              <LineChart data={data} margin={{ top: 8, right: 16, bottom: 0, left: 0 }}>
                <CartesianGrid stroke="var(--border)" vertical={false} />
                <XAxis dataKey="rank" type="number" domain={[1, n]} stroke="var(--muted-foreground)" fontSize={12} allowDecimals={false} />
                <YAxis stroke="var(--muted-foreground)" fontSize={12} width={36} domain={['dataMin - 2', 'dataMax + 2']} tickFormatter={(v: number) => num(v, 0)} />
                <Tooltip contentStyle={tooltip} labelFormatter={(r) => `Rank ${r}`} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <ReferenceLine y={50} stroke="var(--muted-foreground)" strokeDasharray="2 4" />
                {unlockMarks.map((m) => (
                  <ReferenceLine key={m.rank} x={m.rank} stroke="var(--border)" strokeDasharray="3 3" />
                ))}
                <Line type="linear" dataKey="score" name="Effective difficulty" stroke={COLORS.bench} strokeWidth={2} dot={{ r: 2 }} isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
          )}
        </div>
        <p className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <span>Dashed lines = feature unlocks:</span>
          {unlockMarks.map((m) => (
            <span key={m.rank}>
              <b className="tabular-nums text-foreground">{m.rank}</b> {m.label}
            </span>
          ))}
        </p>
      </CardContent>
    </Card>
  );
}

/** Dev only: opens the game's test drive with every bot playing at one rank's skill (admin accounts). */
function DevTestDrive({ maps, gameUrl, ranks }: { maps: MapData[]; gameUrl: string; ranks: number }) {
  const battle = maps.filter((m) => m.battle);
  const [mapId, setMapId] = useState(battle[0]?.id ?? 'sandbox');
  const [rank, setRank] = useState(1);
  const open = () => {
    const q = new URLSearchParams({ map: `draft:${mapId}`, bots: '1', botRank: String(rank) });
    window.open(`${gameUrl.replace(/\/$/, '')}/?${q}`, '_blank');
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle>Dev: test drive with bots as at rank N</CardTitle>
        <CardDescription>
          Opens the game (signed in as an admin) offline on the map with every bot playing at that rank&apos;s skill; names, ranks and gear stay as usual. The offline game uses its
          built-in balance, not this draft. Online, an admin&apos;s battle may carry <code>botSkillRank</code> too; the server drops it for everyone else.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap items-end gap-3">
        <div className="grid gap-1.5">
          <Label htmlFor="td-map">Map</Label>
          <select id="td-map" className="h-8 rounded-md border border-input bg-transparent px-2 text-sm dark:bg-input/30" value={mapId} onChange={(e) => setMapId(e.target.value)}>
            {(battle.length ? battle : [{ id: 'sandbox', name: 'sandbox' } as MapData]).map((m) => (
              <option key={m.id} value={m.id} className="bg-popover">
                {m.name}
              </option>
            ))}
          </select>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="td-rank">Bots as at rank</Label>
          <Input id="td-rank" type="number" min={1} max={ranks} value={rank} className="h-8 w-24 text-right" onChange={(e) => setRank(Math.max(1, Math.min(ranks, Math.round(Number(e.target.value)) || 1)))} />
        </div>
        <Button variant="outline" onClick={open}>
          Open test drive
        </Button>
      </CardContent>
    </Card>
  );
}
