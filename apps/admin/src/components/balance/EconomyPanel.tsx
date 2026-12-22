'use client';

import {
  PLAYABLE_HULLS,
  RANK_ICONS,
  rankHours,
  rankIconSvg,
  TYPICAL_ROUND,
  typicalRoundReward,
  unlockTimeline,
  dropCrystalsPerHour,
  TYPICAL_PLAYER,
  withBuiltInEconomy,
  type GameConfig,
  type RankIconSpec,
} from '@tanks/shared';
import { Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { BOT_GEAR_GROUPS, DROP_TYPE_GROUPS, DROPS_GROUPS, dropTypeFields, type DropsFields, type DropTypeFields, type EconomyFields, PROGRESSION_GROUPS } from '@/lib/fields';
import { num } from '@/lib/format';
import { cn } from '@/lib/utils';
import { FieldGrid } from './FieldGrid';
import type { Editor } from './useEditor';

/** Rank insignia (SVG markup built from the shared path data). */
export function RankBadge({ icon, size = 20 }: { icon: RankIconSpec; size?: number }) {
  return <span className="inline-flex align-middle leading-none" dangerouslySetInnerHTML={{ __html: rankIconSvg(icon, size) }} />;
}

function hours(h: number): string {
  if (!Number.isFinite(h)) return '∞';
  if (h < 1) return `${Math.round(h * 60)} min`;
  return `${num(h, h < 10 ? 1 : 0)} h`;
}

/**
 * Economy tab: round rewards, the rank ladder (name / XP threshold / icon)
 * and the garage unlock timeline estimated from a typical round.
 * Validation is the shared schema (growing thresholds, ranks of items exist,
 * a starter kit is free).
 */
export function EconomyPanel({ ed, active }: { ed: Editor; active: GameConfig }) {
  const p = ed.config.progression;
  const typical = typicalRoundReward(p);
  const hoursAt = rankHours(p);
  const [withMods, setWithMods] = useState(false);
  const timeline = unlockTimeline(ed.config, PLAYABLE_HULLS, TYPICAL_ROUND, withMods);
  const rankName = (n: number) => p.ranks[n - 1]?.name ?? `#${n}`;
  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>Round rewards</CardTitle>
          <CardDescription>
            Typical round (score {TYPICAL_ROUND.score}, half won, {TYPICAL_ROUND.minutes} min): ≈ {num(typical.xp, 0)} XP and {num(typical.crystals, 0)} crystals.
            Guests, bots and offline battles earn nothing.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="mb-4 flex flex-wrap items-center gap-2 rounded-md border p-3 text-xs text-muted-foreground">
            <Button variant="outline" size="sm" onClick={() => ed.apply((c) => withBuiltInEconomy(c))}>
              Apply built-in economy
            </Button>
            Round rates, rank rewards, unlock ranks and prices of turrets, hulls, modifications and paints from the code defaults (stage 12a). Rank names / XP thresholds and stats stay.
            Review in Changes &amp; publish.
          </div>
          <FieldGrid<EconomyFields> groups={PROGRESSION_GROUPS} value={p} baseline={active.progression} pathPrefix="progression" errorAt={ed.errorAt} onChange={ed.setProgression} />
          <div className="mt-6">
            <FieldGrid
              groups={BOT_GEAR_GROUPS}
              value={p.botGear}
              baseline={active.progression.botGear}
              pathPrefix="progression.botGear"
              errorAt={ed.errorAt}
              onChange={ed.setBotGear}
            />
            <p className="mt-2 text-xs text-muted-foreground">
              Each bot gets a rank around the battle creator's and only hulls, turrets, modifications and paints open at it. The same rank decides how well it plays (Bots page).
            </p>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Garage unlocks</CardTitle>
          <CardDescription>Edit rank / price in the Turrets and Hulls tabs. Hours assume every earlier item was bought.</CardDescription>
        </CardHeader>
        <CardContent>
          <label className="mb-2 flex items-center gap-2 text-sm">
            <input type="checkbox" checked={withMods} onChange={(e) => setWithMods(e.target.checked)} /> Include modifications M1–M3
          </label>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Item</TableHead>
                <TableHead>Rank</TableHead>
                <TableHead className="text-right">Price</TableHead>
                <TableHead className="text-right">Rank after</TableHead>
                <TableHead className="text-right">Affordable after</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {timeline.map((r) => (
                <TableRow key={`${r.kind}:${r.id}@${r.level}`} className={cn(r.level > 0 && 'text-muted-foreground')}>
                  <TableCell>
                    {r.name} <span className="text-xs text-muted-foreground">{r.kind === 'hull' ? 'hull' : 'turret'}</span>
                  </TableCell>
                  <TableCell>
                    {r.rankRequired}. {rankName(r.rankRequired)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{r.price === 0 ? 'free' : r.price}</TableCell>
                  <TableCell className="text-right tabular-nums">{hours(r.hoursToRank)}</TableCell>
                  <TableCell className="text-right tabular-nums">{hours(r.hoursToAfford)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <DropsCard ed={ed} active={active} />

      <Card className="xl:col-span-2">
        <CardHeader>
          <CardTitle>Ranks</CardTitle>
          <CardDescription>XP is the total needed; the first rank starts at 0 and thresholds must grow. Reward = crystals paid once on reaching the rank. Items and bot profiles refer to ranks by number.</CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-10">#</TableHead>
                <TableHead className="w-10" />
                <TableHead>Name</TableHead>
                <TableHead className="w-32 text-right">XP</TableHead>
                <TableHead className="w-24 text-right">Reached after</TableHead>
                <TableHead className="w-28 text-right">Reward</TableHead>
                <TableHead className="w-56">Icon · grade (marks)</TableHead>
                <TableHead className="w-10" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {p.ranks.map((r, i) => {
                const base = active.progression.ranks[i];
                const err = ed.errorAt(`progression.ranks.${i}`);
                return (
                  <TableRow key={i}>
                    <TableCell className="tabular-nums">{i + 1}</TableCell>
                    <TableCell>
                      <RankBadge icon={r} />
                    </TableCell>
                    <TableCell>
                      <Input
                        className={cn('h-8', base?.name !== r.name && 'border-primary')}
                        value={r.name}
                        aria-invalid={!!ed.errorAt(`progression.ranks.${i}.name`)}
                        onChange={(e) => ed.setRank(i, 'name', e.target.value)}
                      />
                      {err && <p className="mt-1 text-xs text-destructive">{err}</p>}
                    </TableCell>
                    <TableCell>
                      <Input
                        className={cn('h-8 text-right tabular-nums', base?.xp !== r.xp && 'border-primary')}
                        inputMode="numeric"
                        value={Number.isFinite(r.xp) ? r.xp : ''}
                        disabled={i === 0}
                        aria-invalid={!!ed.errorAt(`progression.ranks.${i}.xp`)}
                        onChange={(e) => ed.setRank(i, 'xp', e.target.value.trim() === '' ? Number.NaN : Number(e.target.value))}
                      />
                    </TableCell>
                    <TableCell className="text-right text-xs text-muted-foreground tabular-nums">{hours(hoursAt[i]!)}</TableCell>
                    <TableCell>
                      <Input
                        className={cn('h-8 text-right tabular-nums', base?.crystals !== r.crystals && 'border-primary')}
                        inputMode="numeric"
                        title="Crystals paid once on reaching this rank"
                        value={Number.isFinite(r.crystals) ? r.crystals : ''}
                        disabled={i === 0}
                        aria-invalid={!!ed.errorAt(`progression.ranks.${i}.crystals`)}
                        onChange={(e) => ed.setRank(i, 'crystals', e.target.value.trim() === '' ? Number.NaN : Number(e.target.value))}
                      />
                    </TableCell>
                    <TableCell>
                      <div className="flex gap-1">
                        <select
                          className="h-8 w-full rounded-md border bg-transparent px-2 text-sm"
                          value={r.icon}
                          onChange={(e) => ed.setRank(i, 'icon', e.target.value)}
                        >
                          {RANK_ICONS.map((ic) => (
                            <option key={ic} value={ic}>
                              {ic}
                            </option>
                          ))}
                        </select>
                        <select
                          className="h-8 w-16 rounded-md border bg-transparent px-2 text-sm"
                          value={r.grade}
                          aria-label="Grade"
                          onChange={(e) => ed.setRank(i, 'grade', Number(e.target.value))}
                        >
                          {[0, 1, 2, 3].map((g) => (
                            <option key={g} value={g}>
                              {g === 0 ? '—' : 'I'.repeat(g)}
                            </option>
                          ))}
                        </select>
                      </div>
                    </TableCell>
                    <TableCell>
                      <Button variant="ghost" size="icon" disabled={p.ranks.length <= 2 || i === 0} onClick={() => ed.removeRank(i)} aria-label="Remove rank">
                        <Trash2 className="size-4" />
                      </Button>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          {ed.errorAt('progression.ranks') && !p.ranks.some((_, i) => ed.errorAt(`progression.ranks.${i}`)) && (
            <p className="mt-2 text-xs text-destructive">{ed.errorAt('progression.ranks')}</p>
          )}
          <Button variant="outline" size="sm" className="mt-3" onClick={ed.addRank}>
            <Plus className="size-4" /> Add rank
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}

/** Supply drops (stage 12b): timers, types (content, timing, look) and the box income they give a typical player. */
function DropsCard({ ed, active }: { ed: Editor; active: GameConfig }) {
  const d = ed.config.drops;
  const perHour = dropCrystalsPerHour(ed.config);
  const mine = perHour.total * TYPICAL_PLAYER.boxPickupShare;
  const { types: _types, ...top } = d;
  const { types: _baseTypes, ...baseTop } = active.drops;
  return (
    <Card className="xl:col-span-2">
      <CardHeader>
        <CardTitle>Supply drops</CardTitle>
        <CardDescription>
          A battle drops ≈ {num(perHour.regular, 0)} + {num(perHour.events, 1)} (events) crystals per hour; a typical player picking up{' '}
          {num(TYPICAL_PLAYER.boxPickupShare * 100, 0)} % gets ≈ {num(mine, 0)} / h. Share of all crystals: Simulator tab (goal ≈ 10 %). Real pickups: Stats → Drops.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-6 lg:grid-cols-3">
        <FieldGrid<DropsFields> groups={DROPS_GROUPS} value={top} baseline={baseTop} pathPrefix="drops" errorAt={ed.errorAt} onChange={ed.setDrops} />
        {Object.entries(d.types).map(([id, t]) => {
          const base = active.drops.types[id];
          return (
            <div key={id}>
              <h3 className="mb-2 font-medium">
                {t.name} <span className="text-xs text-muted-foreground">{id}</span>
              </h3>
              <FieldGrid<DropTypeFields>
                groups={DROP_TYPE_GROUPS}
                value={dropTypeFields(t)}
                baseline={base ? dropTypeFields(base) : undefined}
                pathPrefix={`drops.types.${id}`}
                errorAt={ed.errorAt}
                onChange={(key, v) => ed.setDropType(id, key, v)}
              />
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}
