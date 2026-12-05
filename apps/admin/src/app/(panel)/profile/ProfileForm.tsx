'use client';

import { useActionState } from 'react';
import { updateOwnProfileAction } from '@/app/actions';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

/** Own name (shown in battles) and password. */
export function ProfileForm({ name }: { name: string }) {
  const [state, action, pending] = useActionState(updateOwnProfileAction, null);
  return (
    <form action={action} className="flex flex-wrap items-end gap-3">
      <div className="grid gap-1.5">
        <Label htmlFor="name">In-game name</Label>
        <Input id="name" name="name" defaultValue={name} maxLength={16} className="w-48" />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="password">New password</Label>
        <Input id="password" name="password" type="password" autoComplete="new-password" placeholder="leave empty to keep" className="w-56" />
      </div>
      <Button type="submit" disabled={pending}>
        {pending ? 'Saving…' : 'Save'}
      </Button>
      {state && <span className={state.ok ? 'text-sm text-success' : 'text-sm text-destructive'}>{state.ok ? state.message : (state.errors?.join('; ') ?? state.message)}</span>}
    </form>
  );
}
