'use client';

import { burstDps, directDamage, isContinuous, MAX_QUICK_PHRASES, PLAYABLE_HULLS, shotCycleMs, sustainedDps, type GameConfig } from '@tanks/shared';
import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { CP_GROUPS, CTF_GROUPS, HULL_GROUPS, SCORING_GROUPS, STREAK_GROUPS, WEAPON_GROUPS, type StreakFields } from '@/lib/fields';
import { num } from '@/lib/format';
import { cn } from '@/lib/utils';
import { FieldGrid } from './FieldGrid';
import { FieldInput } from './FieldInput';
import { ModsEditor } from './ModsEditor';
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
          <section>
            <h3 className="mb-3 text-xs font-semibold tracking-wider text-muted-foreground uppercase">Modifications M1–M3</h3>
            <ModsEditor kind="weapon" item={w} pathPrefix={`weapons.${sel}`} errorAt={ed.errorAt} onChange={(v) => ed.setWeapon(sel, 'mods', v)} />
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
          {!h.static && (
            <section className="mt-6">
              <h3 className="mb-3 text-xs font-semibold tracking-wider text-muted-foreground uppercase">Modifications M1–M3</h3>
              <ModsEditor kind="hull" item={h} pathPrefix={`hulls.${sel}`} errorAt={ed.errorAt} onChange={(v) => ed.setHull(sel, 'mods', v)} />
            </section>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export function GeneralPanel({ ed, active }: { ed: Editor; active: GameConfig }) {
  const rule = (key: 'respawnMs' | 'spawnProtectionMs' | 'fallCreditMs', label: string) => {
    const changed = ed.config[key] !== active[key];
    return (
      <>
        <Label htmlFor={key} className={cn('text-xs font-normal text-muted-foreground', changed && 'text-primary')}>
          {label}
          {changed && ' •'}
        </Label>
        <Input
          id={key}
          className="h-8 w-40 text-right tabular-nums"
          inputMode="numeric"
          defaultValue={ed.config[key]}
          aria-invalid={!!ed.errorAt(key)}
          onChange={(e) => ed.setRule(key, e.target.value.trim() === '' ? Number.NaN : Number(e.target.value))}
        />
        {ed.errorAt(key) && <p className="text-xs text-destructive">{ed.errorAt(key)}</p>}
      </>
    );
  };
  return (
    <Card className="max-w-2xl">
      <CardHeader>
        <CardTitle>Rules</CardTitle>
        <CardDescription>Values that apply to every tank.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-1.5">
        {rule('respawnMs', 'Respawn delay (ms)')}
        {rule('spawnProtectionMs', 'Spawn protection (ms): no damage / pushes / statuses, ends on the first shot')}
        {rule('fallCreditMs', 'Fall credit (ms): a fall into a hole / the void counts as a kill by the last enemy that hit or pushed within this window')}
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
        <div className="mt-4">
          <FieldGrid groups={CTF_GROUPS} value={ed.config.ctf} baseline={active.ctf} pathPrefix="ctf" errorAt={ed.errorAt} onChange={ed.setCtf} />
        </div>
        <div className="mt-4">
          <FieldGrid groups={CP_GROUPS} value={ed.config.cp} baseline={active.cp} pathPrefix="cp" errorAt={ed.errorAt} onChange={ed.setCp} />
        </div>
        <div className="mt-4">
          <FieldGrid<StreakFields> groups={STREAK_GROUPS} value={ed.config.streaks} baseline={active.streaks} pathPrefix="streaks" errorAt={ed.errorAt} onChange={ed.setStreaks} />
          <Table className="mt-3">
            <TableHeader>
              <TableRow>
                <TableHead className="w-28">Kills in a row</TableHead>
                <TableHead>Callout</TableHead>
                <TableHead className="w-10" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {ed.config.streaks.tiers.map((t, i) => (
                <TableRow key={i}>
                  <TableCell>
                    <Input
                      className={cn('h-8 text-right tabular-nums', active.streaks.tiers[i]?.kills !== t.kills && 'border-primary')}
                      inputMode="numeric"
                      value={Number.isFinite(t.kills) ? t.kills : ''}
                      aria-invalid={!!ed.errorAt(`streaks.tiers.${i}.kills`)}
                      onChange={(e) => ed.setStreakTier(i, { kills: e.target.value.trim() === '' ? Number.NaN : Number(e.target.value) })}
                    />
                  </TableCell>
                  <TableCell>
                    <Input
                      className={cn('h-8', active.streaks.tiers[i]?.text !== t.text && 'border-primary')}
                      value={t.text}
                      aria-invalid={!!ed.errorAt(`streaks.tiers.${i}.text`)}
                      onChange={(e) => ed.setStreakTier(i, { text: e.target.value })}
                    />
                    {ed.errorAt(`streaks.tiers.${i}`) && <p className="mt-1 text-xs text-destructive">{ed.errorAt(`streaks.tiers.${i}`)}</p>}
                  </TableCell>
                  <TableCell>
                    <button
                      type="button"
                      className="text-xs text-muted-foreground hover:text-destructive disabled:opacity-40"
                      disabled={ed.config.streaks.tiers.length <= 1}
                      onClick={() => ed.setStreakTier(i, null)}
                      aria-label="Remove milestone"
                    >
                      ✕
                    </button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <button type="button" className="mt-2 text-sm underline-offset-2 hover:underline" onClick={() => ed.setStreakTier(ed.config.streaks.tiers.length, {})}>
            + Add milestone
          </button>
          <p className="mt-2 text-xs text-muted-foreground">
            Announced when a tank reaches exactly that many kills without dying: big text for the player, a tag in everyone&apos;s kill feed. Thresholds must grow.
          </p>
        </div>
        <div className="mt-6 grid gap-1.5">
          <Label htmlFor="qc-cooldown">Team quick chat: cooldown per player (ms)</Label>
          <Input
            id="qc-cooldown"
            className={cn('h-8 w-40 tabular-nums', active.quickChat.cooldownMs !== ed.config.quickChat.cooldownMs && 'border-primary')}
            inputMode="numeric"
            value={Number.isFinite(ed.config.quickChat.cooldownMs) ? ed.config.quickChat.cooldownMs : ''}
            aria-invalid={!!ed.errorAt('quickChat.cooldownMs')}
            onChange={(e) => ed.setQuickChatCooldown(e.target.value.trim() === '' ? Number.NaN : Number(e.target.value))}
          />
          <Table className="mt-2">
            <TableHeader>
              <TableRow>
                <TableHead className="w-10">Key</TableHead>
                <TableHead>Phrase</TableHead>
                <TableHead className="w-36">Healer bots come</TableHead>
                <TableHead className="w-10" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {ed.config.quickChat.phrases.map((p, i) => (
                <TableRow key={i}>
                  <TableCell className="tabular-nums">T+{i + 1}</TableCell>
                  <TableCell>
                    <Input
                      className={cn('h-8', active.quickChat.phrases[i]?.text !== p.text && 'border-primary')}
                      value={p.text}
                      aria-invalid={!!ed.errorAt(`quickChat.phrases.${i}`)}
                      onChange={(e) => ed.setPhrase(i, { text: e.target.value })}
                    />
                  </TableCell>
                  <TableCell>
                    <input type="checkbox" checked={p.request === 'heal'} onChange={(e) => ed.setPhrase(i, { request: e.target.checked ? 'heal' : undefined })} aria-label="Heal request" />
                  </TableCell>
                  <TableCell>
                    <button
                      type="button"
                      className="text-xs text-muted-foreground hover:text-destructive disabled:opacity-40"
                      disabled={ed.config.quickChat.phrases.length <= 1}
                      onClick={() => ed.setPhrase(i, null)}
                      aria-label="Remove phrase"
                    >
                      ✕
                    </button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <button
            type="button"
            className="mt-1 w-fit text-sm underline-offset-2 hover:underline disabled:opacity-40"
            disabled={ed.config.quickChat.phrases.length >= MAX_QUICK_PHRASES}
            onClick={() => ed.setPhrase(ed.config.quickChat.phrases.length, {})}
          >
            + Add phrase
          </button>
          <p className="text-xs text-muted-foreground">Keys 1–4 in battle send phrases 1–4. Only the author&apos;s team sees it. Up to {MAX_QUICK_PHRASES} phrases.</p>
        </div>
      </CardContent>
    </Card>
  );
}

