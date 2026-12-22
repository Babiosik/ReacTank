import { getDb } from '@/db/client';
import { env } from '@/lib/env';
import { jsonBody, serverOnly } from '@/lib/game-api';
import { verifyGameToken } from '@/lib/tokens';
import { gameUser, getUser, toPublic } from '@/lib/users';

export const dynamic = 'force-dynamic';

/** Game token → account (the server calls it when a player joins, the lobby to restore a session). */
export async function POST(request: Request): Promise<Response> {
  const denied = serverOnly(request);
  if (denied) return denied;
  const body = await jsonBody(request);
  const id = verifyGameToken(body?.token, env.authSecret, Date.now());
  const db = await getDb();
  const u = id === null ? null : await getUser(db, id);
  if (!u) return Response.json({ error: 'invalid token' }, { status: 401 });
  return Response.json({ user: await gameUser(db, toPublic(u)) });
}
