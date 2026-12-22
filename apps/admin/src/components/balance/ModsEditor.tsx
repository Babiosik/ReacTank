'use client';

import { HULL_MOD_FIELDS, MAX_MOD, resolveItem, WEAPON_MOD_FIELDS, type HullConfig, type OnHitEffect, type WeaponConfig } from '@tanks/shared';
import { Minus, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { type FieldDef, type FieldGroup, fromDisplay, HULL_GROUPS, toDisplay, WEAPON_GROUPS } from '@/lib/fields';
import { num } from '@/lib/format';
import { cn } from '@/lib/utils';

type ModLevel = { rankRequired: number; price: number; set: Record<string, unknown> };
type Item = { rankRequired: number; price: number; mods: ModLevel[] } & Record<string, unknown>;

function defsOf(groups: FieldGroup<never>[]): Map<string, FieldDef<never>> {
  const m = new Map<string, FieldDef<never>>();
  for (const g of groups) for (const f of g.fields) m.set(f.key, f);
  return m;
}

const WEAPON_DEFS = defsOf(WEAPON_GROUPS as FieldGroup<never>[]);
const HULL_DEFS = defsOf(HULL_GROUPS as FieldGroup<never>[]);

/** One table cell: the level's own value, or the inherited one as a placeholder (empty = inherit). */
function Cell({ own, inherited, kind, invalid, onCommit }: {
  own: number | undefined;
  inherited: number;
  kind: FieldDef<never>['kind'];
  invalid?: boolean;
  onCommit: (v: number | undefined) => void;
}) {
  return (
    <Input
      // uncontrolled: remount when the stored value changes elsewhere
      key={String(own)}
      defaultValue={own === undefined ? '' : String(toDisplay(kind, own))}
      placeholder={num(toDisplay(kind, inherited), 2)}
      aria-invalid={invalid || undefined}
      className={cn('h-7 w-24 text-right tabular-nums', own !== undefined && 'border-warning')}
      onBlur={(e) => {
        const t = e.target.value.trim();
        if (t === '') return onCommit(undefined);
        const n = Number(t);
        if (Number.isFinite(n)) onCommit(fromDisplay(kind, n));
      }}
    />
  );
}

const ONHIT_KEYS = ['damage', 'heal', 'slow', 'ms', 'burn', 'max', 'decay'] as const;

/**
 * Modifications M1..M3 of a turret / hull: unlock rank + price per level and
 * the new ABSOLUTE values of the moddable fields (empty = same as the level
 * before). M0 is the base item. Levels stack; the shared schema validates
 * every resolved level (errors under `<item>.mods.<i>`).
 */
export function ModsEditor({ kind, item, pathPrefix, errorAt, onChange }: {
  kind: 'weapon' | 'hull';
  item: WeaponConfig | HullConfig;
  pathPrefix: string;
  errorAt: (path: string) => string | undefined;
  onChange: (mods: ModLevel[]) => void;
}) {
  const it = item as unknown as Item;
  const mods = it.mods;
  const defs = kind === 'weapon' ? WEAPON_DEFS : HULL_DEFS;
  const keys = (kind === 'weapon' ? WEAPON_MOD_FIELDS : HULL_MOD_FIELDS).filter((k) => k !== 'onHit');
  // only fields the item has (or some level sets)
  const shown = keys.filter((k) => typeof it[k] === 'number' || mods.some((m) => m.set[k] !== undefined));
  const levels = Array.from({ length: mods.length + 1 }, (_, l) => resolveItem(it, l));
  const setLevel = (i: number, m: ModLevel) => onChange(mods.map((x, j) => (j === i ? m : x)));
  const setField = (i: number, key: string, v: unknown) => {
    const set = { ...mods[i]!.set };
    if (v === undefined) delete set[key];
    else set[key] = v;
    setLevel(i, { ...mods[i]!, set });
  };
  const onHit = kind === 'weapon' ? ((it.onHit as OnHitEffect[] | undefined) ?? []) : [];
  const setOnHit = (i: number, e: number, key: string, v: number | undefined) => {
    const prev = levels[i]!.onHit as OnHitEffect[];
    if (v === undefined) return setField(i, 'onHit', undefined);
    const next = prev.map((x, j) => (j === e ? { ...x, [key]: v } : { ...x }));
    setField(i, 'onHit', next);
  };
  const add = () => {
    const last = mods[mods.length - 1];
    onChange([...mods, { rankRequired: last?.rankRequired ?? it.rankRequired, price: last?.price ?? Math.max(100, it.price), set: {} }]);
  };
  const levelError = (i: number) => {
    for (const k of ['rankRequired', 'price']) {
      const e = errorAt(`${pathPrefix}.mods.${i}.${k}`);
      if (e) return e;
    }
    return undefined;
  };

  return (
    <div className="grid gap-2">
      <div className="text-xs text-muted-foreground">
        Absolute values per level; empty = same as the level before. Players buy M1 → M2 → M3 in order.
      </div>
      <div className="overflow-x-auto">
        <table className="text-sm">
          <thead>
            <tr className="text-left text-xs text-muted-foreground">
              <th className="pr-3 font-normal">Field</th>
              <th className="px-2 text-right font-normal">M0</th>
              {mods.map((_, i) => (
                <th key={i} className="px-2 text-right font-normal">
                  M{i + 1}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr>
              <td className="pr-3">Rank required</td>
              <td className="px-2 text-right tabular-nums">{it.rankRequired}</td>
              {mods.map((m, i) => (
                <td key={i} className="px-2 py-0.5">
                  <Cell own={m.rankRequired} inherited={m.rankRequired} kind="int" invalid={!!errorAt(`${pathPrefix}.mods.${i}.rankRequired`)} onCommit={(v) => v !== undefined && setLevel(i, { ...m, rankRequired: Math.round(v) })} />
                </td>
              ))}
            </tr>
            <tr>
              <td className="pr-3">Price, crystals</td>
              <td className="px-2 text-right tabular-nums">{it.price}</td>
              {mods.map((m, i) => (
                <td key={i} className="px-2 py-0.5">
                  <Cell own={m.price} inherited={m.price} kind="int" invalid={!!errorAt(`${pathPrefix}.mods.${i}.price`)} onCommit={(v) => v !== undefined && setLevel(i, { ...m, price: Math.round(v) })} />
                </td>
              ))}
            </tr>
            {shown.map((k) => {
              const def = defs.get(k);
              const fk = def?.kind ?? 'number';
              return (
                <tr key={k}>
                  <td className="pr-3">
                    {def?.label ?? k}
                    {def?.unit && <span className="ml-1 text-xs text-muted-foreground">{def.unit}</span>}
                  </td>
                  <td className="px-2 text-right tabular-nums">{typeof it[k] === 'number' ? num(toDisplay(fk, it[k] as number), 2) : '—'}</td>
                  {mods.map((m, i) => (
                    <td key={i} className="px-2 py-0.5">
                      <Cell
                        own={m.set[k] as number | undefined}
                        inherited={(levels[i]![k] as number | undefined) ?? 0}
                        kind={fk}
                        invalid={!!errorAt(`${pathPrefix}.mods.${i}.set.${k}`)}
                        onCommit={(v) => setField(i, k, v)}
                      />
                    </td>
                  ))}
                </tr>
              );
            })}
            {onHit.flatMap((e, ei) =>
              ONHIT_KEYS.filter((k) => k in e).map((k) => (
                <tr key={`onhit-${ei}-${k}`}>
                  <td className="pr-3">
                    On hit: {k}
                    <span className="ml-1 text-xs text-muted-foreground">#{ei + 1}</span>
                  </td>
                  <td className="px-2 text-right tabular-nums">{num((e as Record<string, number>)[k]!, 2)}</td>
                  {mods.map((m, i) => {
                    const ownList = m.set.onHit as Record<string, number>[] | undefined;
                    return (
                      <td key={i} className="px-2 py-0.5">
                        <Cell
                          own={ownList?.[ei]?.[k]}
                          inherited={(levels[i]!.onHit as Record<string, number>[])[ei]?.[k] ?? 0}
                          kind="number"
                          invalid={!!errorAt(`${pathPrefix}.mods.${i}.set.onHit`)}
                          onCommit={(v) => setOnHit(i, ei, k, v)}
                        />
                      </td>
                    );
                  })}
                </tr>
              )),
            )}
          </tbody>
        </table>
      </div>
      {mods.map((_, i) => {
        const e = levelError(i) ?? errorAt(`${pathPrefix}.mods.${i}`);
        return e ? (
          <div key={i} className="text-xs text-destructive">
            M{i + 1}: {e}
          </div>
        ) : null;
      })}
      <div className="flex gap-2">
        <Button type="button" size="sm" variant="outline" disabled={mods.length >= MAX_MOD} onClick={add}>
          <Plus /> Add M{mods.length + 1}
        </Button>
        <Button type="button" size="sm" variant="outline" disabled={!mods.length} onClick={() => onChange(mods.slice(0, -1))}>
          <Minus /> Remove M{mods.length}
        </Button>
      </div>
    </div>
  );
}
