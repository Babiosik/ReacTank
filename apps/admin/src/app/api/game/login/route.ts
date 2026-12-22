import { getDb } from '@/db/client';
import { env } from '@/lib/env';
import { jsonBody, serverOnly } from '@/lib/game-api';
import { createGameToken } from '@/lib/tokens';
import { checkCredentials, gameUser } from '@/lib/users';

export const dynamic = 'force-dynamic';

const WINDOW_MS = 5 * 60_000;
const MAX_FAILS = 8;
const fails = new Map<string, { n: number; since: number }>();

/** Game login (forwarded by the game server): login + password → game token + account. Throttled per login. */
export async function POST(request: Request): Promise<Response> {
  const denied = serverOnly(request);
  if (denied) return denied;
  if (!env.authSecret) return Response.json({ error: 'accounts are not configured (AUTH_SECRET)' }, { status: 503 });
  const body = await jsonBody(request);
  const login = typeof body?.login === 'string' ? body.login.trim().toLowerCase().slice(0, 32) : '';
  const now = Date.now();
  const f = fails.get(login);
  if (f && now - f.since < WINDOW_MS && f.n >= MAX_FAILS) return Response.json({ error: 'too many attempts, wait a few minutes' }, { status: 429 });
  const user = await checkCredentials(await getDb(), login, body?.password);
  if (!user) {
    fails.set(login, f && now - f.since < WINDOW_MS ? { n: f.n + 1, since: f.since } : { n: 1, since: now });
    return Response.json({ error: 'wrong login or password' }, { status: 401 });
  }
  fails.delete(login);
  return Response.json({ token: createGameToken(env.authSecret, user.id, now), user: await gameUser(await getDb(), user) });
}
