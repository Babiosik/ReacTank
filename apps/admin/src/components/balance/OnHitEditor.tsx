'use client';

import type { OnHitEffect } from '@tanks/shared';
import { Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

const KINDS = {
  damage: { label: 'Damage', make: (): OnHitEffect => ({ damage: 10 }), fields: [['damage', 'amount']] },
  heal: { label: 'Heal allies', make: (): OnHitEffect => ({ heal: 10 }), fields: [['heal', 'amount']] },
  slow: { label: 'Slow', make: (): OnHitEffect => ({ slow: 0.5, ms: 800 }), fields: [['slow', 'factor ×'], ['ms', 'ms']] },
  burn: { label: 'Burn', make: (): OnHitEffect => ({ burn: 10, max: 10, decay: 5 }), fields: [['burn', 'DPS add'], ['max', 'max DPS'], ['decay', 'decay /s']] },
} as const;
type Kind = keyof typeof KINDS;

function kindOf(e: OnHitEffect): Kind {
  return 'damage' in e ? 'damage' : 'heal' in e ? 'heal' : 'slow' in e ? 'slow' : 'burn';
}

/**
 * The onHit list: per hit for discrete weapons, per second of contact for
 * cone / beam (the label says which).
 */
export function OnHitEditor({ value, continuous, error, onChange }: { value: OnHitEffect[]; continuous: boolean; error?: string; onChange: (v: OnHitEffect[]) => void }) {
  const set = (i: number, e: OnHitEffect) => onChange(value.map((x, j) => (j === i ? e : x)));
  return (
    <div className="grid gap-2">
      <div className="text-xs text-muted-foreground">Amounts are {continuous ? 'per second of contact' : 'per hit'}.</div>
      {value.map((effect, i) => {
        const kind = kindOf(effect);
        return (
          // Inputs are uncontrolled (free typing); the key remounts them when the list shape changes.
          <div key={`${i}-${kind}-${value.length}`} className="flex flex-wrap items-center gap-2 rounded-md border bg-background/40 p-2">
            <select
              aria-label="Effect type"
              className="h-8 rounded-md border border-input bg-transparent px-2 text-sm dark:bg-input/30"
              value={kind}
              onChange={(e) => set(i, KINDS[e.target.value as Kind].make())}
            >
              {Object.entries(KINDS).map(([k, d]) => (
                <option key={k} value={k} className="bg-popover">
                  {d.label}
                </option>
              ))}
            </select>
            {KINDS[kind].fields.map(([key, label]) => (
              <label key={key} className="flex items-center gap-1.5 text-xs text-muted-foreground">
                {label}
                <Input
                  className="h-8 w-20 text-right tabular-nums"
                  inputMode="decimal"
                  defaultValue={String((effect as Record<string, number>)[key])}
                  onChange={(e) => {
                    const n = Number(e.target.value);
                    set(i, { ...effect, [key]: e.target.value.trim() === '' ? Number.NaN : n } as OnHitEffect);
                  }}
                />
              </label>
            ))}
            <Button variant="ghost" size="icon" className="ml-auto size-8" aria-label="Remove effect" onClick={() => onChange(value.filter((_, j) => j !== i))}>
              <Trash2 />
            </Button>
          </div>
        );
      })}
      <div className="flex items-center gap-3">
        <Button variant="outline" size="sm" onClick={() => onChange([...value, KINDS.damage.make()])}>
          <Plus /> Add effect
        </Button>
        {error && <span className="text-xs text-destructive">{error}</span>}
      </div>
    </div>
  );
}
