import type { Role } from '@/db/schema';

/**
 * Who may open what (pure, shared by the proxy and the pages). Balance,
 * economy, bots and accounts are the admin's; overview, matches, stats and profiles
 * are open to every signed-in account. Server actions and API routes check
 * the role again on their own (lib/authz.ts), never trusting the proxy alone.
 */
export const ADMIN_ONLY = ['/balance', '/economy', '/bots', '/accounts'] as const;

/** Where a signed-in account lands. */
export const HOME = '/';

export function canAccess(pathname: string, role: Role): boolean {
  if (role === 'admin') return true;
  return !ADMIN_ONLY.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}
