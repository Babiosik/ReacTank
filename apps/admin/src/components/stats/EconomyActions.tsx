'use client';

import { useState, useTransition } from 'react';
import { type ActionState, grantCrystalsAction, resetProgressAction } from '@/app/actions';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

/** Admin tools on a player page: give / take crystals, reset progression (with a confirmation). */
export function EconomyActions({ id, name }: { id: number; name: string }) {
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [state, setState] = useState<ActionState | null>(null);
  const [pending, start] = useTransition();
  const run = (fn: () => Promise<ActionState>) => start(async () => setState(await fn()));
  const n = Number(amount);
  const valid = amount.trim() !== '' && Number.isInteger(n) && n !== 0;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Input className="h-8 w-28 text-right tabular-nums" inputMode="numeric" placeholder="±crystals" value={amount} onChange={(e) => setAmount(e.target.value)} />
      <Input className="h-8 w-56" placeholder="note (journal)" maxLength={120} value={note} onChange={(e) => setNote(e.target.value)} />
      <Button size="sm" disabled={pending || !valid} onClick={() => run(() => grantCrystalsAction(id, n, note))}>
        {n < 0 ? 'Take' : 'Give'}
      </Button>
      <Button
        size="sm"
        variant="destructive"
        disabled={pending}
        onClick={() => {
          if (confirm(`Reset the XP, crystals and purchases of ${name} to zero? This cannot be undone (the journal keeps a record).`)) {
            run(() => resetProgressAction(id, note));
          }
        }}
      >
        Reset progress
      </Button>
      {state && (
        <span className={state.ok ? 'text-sm text-success' : 'text-sm text-destructive'}>{state.ok ? state.message : (state.errors?.join('; ') ?? state.message)}</span>
      )}
    </div>
  );
}
