'use client';

import { FIRE_KINDS, PAINT_PATTERNS, SOUND_IDS } from '@tanks/shared';
import { useEffect, useId, useState } from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { type FieldDef, fromDisplay, toDisplay } from '@/lib/fields';
import { cn } from '@/lib/utils';

interface Props<T> {
  def: FieldDef<T>;
  value: unknown;
  /** undefined removes an optional field. */
  onChange: (v: unknown) => void;
  error?: string;
  /** Value of the active (published) version, to mark changed fields. */
  baseline?: unknown;
}

/** Number box that keeps what is typed ("1.", "-") and commits only parseable numbers. */
function NumberBox({ id, value, kind, optional, step, invalid, onCommit }: {
  id: string;
  value: number | undefined;
  kind: FieldDef<unknown>['kind'];
  optional?: boolean;
  step?: number;
  invalid: boolean;
  onCommit: (v: number | undefined) => void;
}) {
  const shown = value === undefined ? '' : String(toDisplay(kind, value));
  const [text, setText] = useState(shown);
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (!focused) setText(shown);
  }, [shown, focused]);
  const parsedBad = text.trim() !== '' && !Number.isFinite(Number(text));
  return (
    <Input
      id={id}
      inputMode="decimal"
      value={text}
      placeholder={optional ? 'default' : undefined}
      step={step}
      aria-invalid={invalid || parsedBad}
      className="h-8 text-right tabular-nums"
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      onChange={(e) => {
        const t = e.target.value;
        setText(t);
        if (t.trim() === '') onCommit(optional ? undefined : Number.NaN);
        else if (Number.isFinite(Number(t))) onCommit(fromDisplay(kind, Number(t)));
      }}
    />
  );
}

/** One labeled config field (number / angle / bool / text / color / fire mode / sound / paint pattern). */
export function FieldInput<T>({ def, value, onChange, error, baseline }: Props<T>) {
  const id = useId();
  const changed = baseline !== undefined || value !== undefined ? JSON.stringify(baseline) !== JSON.stringify(value) : false;
  let control: React.ReactNode;
  switch (def.kind) {
    case 'bool':
      control = (
        <div className="flex h-8 items-center">
          <Switch id={id} checked={value === true} onCheckedChange={(on) => onChange(on ? true : def.optional ? undefined : false)} />
        </div>
      );
      break;
    case 'text':
      control = <Input id={id} className="h-8" value={String(value ?? '')} aria-invalid={!!error} onChange={(e) => onChange(e.target.value)} />;
      break;
    case 'color': {
      const hex = `#${(typeof value === 'number' ? value : 0).toString(16).padStart(6, '0')}`;
      control = (
        <div className="flex h-8 items-center gap-2">
          <input id={id} type="color" value={hex} className="h-8 w-10 cursor-pointer rounded border bg-transparent" onChange={(e) => onChange(parseInt(e.target.value.slice(1), 16))} />
          <span className="font-mono text-xs text-muted-foreground">{hex}</span>
        </div>
      );
      break;
    }
    case 'fire':
    case 'sound':
    case 'pattern': {
      const options: readonly string[] = def.kind === 'fire' ? FIRE_KINDS : def.kind === 'pattern' ? PAINT_PATTERNS : SOUND_IDS;
      control = (
        <select
          id={id}
          className="h-8 w-full rounded-md border border-input bg-transparent px-2 text-sm dark:bg-input/30"
          value={value === undefined ? '' : String(value)}
          onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.value)}
        >
          {def.optional && <option value="" className="bg-popover">—</option>}
          {options.map((k) => (
            <option key={k} value={k} className="bg-popover">
              {k}
            </option>
          ))}
        </select>
      );
      break;
    }
    default:
      control = (
        <NumberBox
          id={id}
          value={typeof value === 'number' ? value : undefined}
          kind={def.kind}
          optional={def.optional}
          step={def.step}
          invalid={!!error}
          onCommit={onChange}
        />
      );
  }
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id} className="justify-between text-xs font-normal text-muted-foreground">
        <span className={cn(changed && 'text-primary')}>
          {def.label}
          {changed && ' •'}
        </span>
        {def.unit && <span className="opacity-70">{def.unit}</span>}
      </Label>
      {control}
      {error ? <p className="text-xs text-destructive">{error}</p> : def.hint ? <p className="text-xs text-muted-foreground/70">{def.hint}</p> : null}
    </div>
  );
}
