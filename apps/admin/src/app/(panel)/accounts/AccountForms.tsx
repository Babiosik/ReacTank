'use client';

import { useActionState, useState, useTransition } from 'react';
import { type ActionState, createAccountAction, resetPasswordAction } from '@/app/actions';
import { Select } from '@/components/stats/Select';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

function Message({ state }: { state: ActionState | null }) {
  if (!state) return null;
  return <span className={state.ok ? 'text-sm text-success' : 'text-sm text-destructive'}>{state.ok ? state.message : (state.errors?.join('; ') ?? state.message)}</span>;
}

export function CreateAccountForm() {
  const [state, action, pending] = useActionState(createAccountAction, null);
  return (
    <form action={action} className="flex flex-wrap items-end gap-3">
      <div className="grid gap-1.5">
        <Label htmlFor="login">Login</Label>
        <Input id="login" name="login" required className="w-40" autoComplete="off" />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="name">In-game name</Label>
        <Input id="name" name="name" required maxLength={16} className="w-40" />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="role">Role</Label>
        <Select id="role" name="role" defaultValue="player">
          <option value="player">player</option>
          <option value="admin">admin</option>
        </Select>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="password">Password</Label>
        <Input id="password" name="password" type="password" required minLength={6} className="w-44" autoComplete="new-password" />
      </div>
      <Button type="submit" disabled={pending}>
        {pending ? 'Creating…' : 'Create account'}
      </Button>
      <Message state={state} />
    </form>
  );
}

export function ResetPassword({ id }: { id: number }) {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [state, setState] = useState<ActionState | null>(null);
  const [pending, start] = useTransition();
  if (!open)
    return (
      <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>
        Reset password
      </Button>
    );
  return (
    <form
      className="flex items-center justify-end gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await resetPasswordAction(id, password);
          setState(r);
          if (r.ok) setPassword('');
        });
      }}
    >
      <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="new password" className="h-8 w-40" autoComplete="new-password" />
      <Button size="sm" type="submit" disabled={pending || password.length < 6}>
        Set
      </Button>
      <Message state={state} />
    </form>
  );
}
