import { redirect } from 'next/navigation';
import { auth } from '@/auth';
import { getDb } from '@/db/client';
import { getUser, type PublicUser, toPublic } from '@/lib/users';

/** Thrown by admin-only actions called by a player (the action fails, nothing changes). */
export class ForbiddenError extends Error {
  constructor() {
    super('Forbidden: admin only');
  }
}

/** The signed-in account, re-read from the DB (null: no session, or the account is gone). */
export async function currentUser(): Promise<PublicUser | null> {
  const s = await auth();
  const id = Number(s?.user?.id);
  if (!Number.isInteger(id) || id <= 0) return null;
  const u = await getUser(await getDb(), id);
  return u ? toPublic(u) : null;
}

export async function requireUser(): Promise<PublicUser> {
  const u = await currentUser();
  if (!u) redirect('/login');
  return u;
}

/** Every balance / bots / accounts action starts here, whatever the proxy let through. */
export async function requireAdmin(): Promise<PublicUser> {
  const u = await requireUser();
  if (u.role !== 'admin') throw new ForbiddenError();
  return u;
}
