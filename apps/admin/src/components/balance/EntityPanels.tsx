'use client';

import { burstDps, directDamage, isContinuous, PLAYABLE_HULLS, shotCycleMs, sustainedDps, type GameConfig } from '@tanks/shared';
import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { BOT_FIELDS, HULL_GROUPS, SCORING_GROUPS, WEAPON_GROUPS } from '@/lib/fields';
import { num } from '@/lib/format';
import { cn } from '@/lib/utils';
import { FieldGrid } from './FieldGrid';
import { FieldInput } from './FieldInput';
import { OnHitEditor } from './OnHitEditor';
import type { Editor } from './useEditor';

function changedIn(ed: Editor, prefix: string): number {
  return ed.changes.filter((c) => c.path.startsWith(`${prefix}.`)).length;
}

function hasError(ed: Editor, prefix: string): boolean {
  for (const p of ed.errors.keys()) if (p.startsWith(`${prefix}.`)) return true;
  return false;
}

function RowMarks({ ed, prefix }: { ed: Editor; prefix: string }) {
  const n = changedIn(ed, prefix);
  return (
    <span className="ml-2 inline-flex gap-1 align-middle">
      {n > 0 && <Badge variant="default">{n} changed</Badge>}
      {hasError(ed, prefix) && <Badge variant="destructive">invalid</Badge>}
    </span>
  );
}

export function WeaponsPanel({ ed, active }: { ed: Editor; active: GameConfig }) {
  const ids = Object.keys(ed.config.weapons);
  const [sel, setSel] = useState(ids[0]!);
  const w = ed.config.weapons[sel]!;
  return (
    <div className="grid gap-4">
      <Card className="py-2">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="pl-5">Turret</TableHead>
              <TableHead>Fire</TableHead>
              <TableHead className="text-right">Damage</TableHead>
              <TableHead className="text-right">Cycle</TableHead>
              <TableHead className="text-right">Range</TableHead>
              <TableHead className="text-right">Burst DPS</TableHead>
              <TableHead className="pr-5 text-right">Sustained DPS</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {ids.map((id) => {
              const x = ed.config.weapons[id]!;
              const cont = isContinuous(x);
              return (
                <TableRow key={id} data-state={id === sel ? 'selected' : undefined} className="cursor-pointer" onClick={() => setSel(id)}>
                  <TableCell className="pl-5 font-medium">
                    <span className="mr-2 inline-block size-2.5 rounded-full" style={{ background: `#${x.color.toString(16).padStart(6, '0')}` }} />
                    {x.name} <span className="text-xs text-muted-foreground">{id}</span>
                    <RowMarks ed={ed} prefix={`weapons.${id}`} />
                  </TableCell>
                  <TableCell>{x.fire}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {num(directDamage(x))}
                    {cont ? '/s' : ''}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{cont ? '—' : `${num(shotCycleMs(x), 0)} ms`}</TableCell>
                  <TableCell className="text-right tabular-nums">{num(x.range)} m</TableCell>
                  <TableCell className="text-right tabular-nums">{num(burstDps(x))}</TableCell>
                  <TableCell className="pr-5 text-right tabular-nums">{num(sustainedDps(x))}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>{w.name}</CardTitle>
          <CardDescription>
            {sel} · {w.fire}. Changed fields are marked in amber; angles are edited in degrees.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-6">
          <FieldGrid
            groups={WEAPON_GROUPS}
            value={w}
            baseline={active.weapons[sel]}
            pathPrefix={`weapons.${sel}`}
            errorAt={ed.errorAt}
            onChange={(k, v) => ed.setWeapon(sel, k, v)}
          />
          <section>
            <h3 className="mb-3 text-xs font-semibold tracking-wider text-muted-foreground uppercase">On hit</h3>
            <OnHitEditor value={w.onHit} continuous={isContinuous(w)} error={ed.errorAt(`weapons.${sel}.onHit`)} onChange={(v) => ed.setWeapon(sel, 'onHit', v)} />
          </section>
        </CardContent>
      </Card>
    </div>
  );
}

export function HullsPanel({ ed, active }: { ed: Editor; active: GameConfig }) {
  const ids = Object.keys(ed.config.hulls);
  const [sel, setSel] = useState(ids[0]!);
  const h = ed.config.hulls[sel]!;
  return (
    <div className="grid gap-4">
      <Card className="py-2">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="pl-5">Hull</TableHead>
              <TableHead className="text-right">HP</TableHead>
              <TableHead className="text-right">Speed</TableHead>
              <TableHead className="text-right">Accel</TableHead>
              <TableHead className="text-right">Turn</TableHead>
              <TableHead className="pr-5 text-right">Box L×W×H</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {ids.map((id) => {
              const x = ed.config.hulls[id]!;
              const playable = (PLAYABLE_HULLS as readonly string[]).includes(id);
              return (
                <TableRow key={id} data-state={id === sel ? 'selected' : undefined} className="cursor-pointer" onClick={() => setSel(id)}>
                  <TableCell className={cn('pl-5 font-medium', !playable && 'text-muted-foreground')}>
                    {x.name} <span className="text-xs text-muted-foreground">{id}</span>
                    {!playable && (
                      <Badge variant="secondary" className="ml-2">
                        practice
                      </Badge>
                    )}
                    <RowMarks ed={ed} prefix={`hulls.${id}`} />
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{x.maxHp}</TableCell>
                  <TableCell className="text-right tabular-nums">{num(x.maxSpeed)} m/s</TableCell>
                  <TableCell className="text-right tabular-nums">{num(x.accel)}</TableCell>
                  <TableCell className="text-right tabular-nums">{num((x.turnRate * 180) / Math.PI, 0)}°/s</TableCell>
                  <TableCell className="pr-5 text-right tabular-nums">
                    {num(x.length, 2)}×{num(x.width, 2)}×{num(x.height, 2)}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>{h.name}</CardTitle>
          <CardDescription>{sel}. Bigger boxes are resolved by collisions on the next tick after publishing.</CardDescription>
        </CardHeader>
        <CardContent>
          <FieldGrid groups={HULL_GROUPS} value={h} baseline={active.hulls[sel]} pathPrefix={`hulls.${sel}`} errorAt={ed.errorAt} onChange={(k, v) => ed.setHull(sel, k, v)} />
        </CardContent>
      </Card>
    </div>
  );
}

export function GeneralPanel({ ed, active }: { ed: Editor; active: GameConfig }) {
  const changed = ed.config.respawnMs !== active.respawnMs;
  return (
    <Card className="max-w-2xl">
      <CardHeader>
        <CardTitle>Rules</CardTitle>
        <CardDescription>Values that apply to every tank.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-1.5">
        <Label htmlFor="respawn" className={cn('text-xs font-normal text-muted-foreground', changed && 'text-primary')}>
          Respawn delay (ms){changed && ' •'}
        </Label>
        <Input
          id="respawn"
          className="h-8 w-40 text-right tabular-nums"
          inputMode="numeric"
          defaultValue={ed.config.respawnMs}
          aria-invalid={!!ed.errorAt('respawnMs')}
          onChange={(e) => ed.setRespawn(e.target.value.trim() === '' ? Number.NaN : Number(e.target.value))}
        />
        {ed.errorAt('respawnMs') && <p className="text-xs text-destructive">{ed.errorAt('respawnMs')}</p>}
        <div className="mt-4">
          <FieldGrid
            groups={SCORING_GROUPS}
            value={ed.config.scoring}
            baseline={active.scoring}
            pathPrefix="scoring"
            errorAt={ed.errorAt}
            onChange={ed.setScoring}
          />
          <p className="mt-2 text-xs text-muted-foreground">
            Ranks players in the round tables. Self-kills, allies and dummies earn nothing. Applies from the moment of publishing.
          </p>
        </div>
      </CardContent>
    </Card>
  );
}

export function BotsPanel({ ed, active }: { ed: Editor; active: GameConfig }) {
  return (
    <div className="grid gap-4 lg:grid-cols-3">
      {Object.entries(ed.config.botProfiles).map(([id, p]) => (
        <Card key={id}>
          <CardHeader>
            <CardTitle className="flex items-center">
              {p.name}
              <RowMarks ed={ed} prefix={`botProfiles.${id}`} />
            </CardTitle>
            <CardDescription>
              {id} · thinks every {num(1000 / Math.max(0.1, p.thinkHz), 0)} ms
            </CardDescription>
          </CardHeader>
          <CardContent className="grid grid-cols-2 gap-x-4 gap-y-3">
            {BOT_FIELDS.map((f) => (
              <FieldInput
                key={f.key}
                def={f}
                value={p[f.key]}
                baseline={active.botProfiles[id]?.[f.key]}
                error={ed.errorAt(`botProfiles.${id}.${f.key}`)}
                onChange={(v) => ed.setBot(id, f.key, v)}
              />
            ))}
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
