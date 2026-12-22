import { getDb } from '@/db/client';
import { buyItem } from '@/lib/economy';
import { env } from '@/lib/env';
import { jsonBody, serverOnly } from '@/lib/game-api';
import { verifyGameToken } from '@/lib/tokens';
import { gameUser, getUser, toPublic } from '@/lib/users';

export const dynamic = 'force-dynamic';

/**
 * Garage purchase (forwarded by the game server): { token, kind: 'hull' | 'weapon' | 'paint', id } → { user }.
 * Rank and price come from the active balance version; refusals are
 * 409 { error: 'rank' | 'crystals' | 'owned' | 'unknown' }.
 */
export async function POST(request: Request): Promise<Response> {
  const denied = serverOnly(request);
  if (denied) return denied;
  const body = await jsonBody(request);
  const id = verifyGameToken(body?.token, env.authSecret, Date.now());
  if (id === null) return Response.json({ error: 'invalid token' }, { status: 401 });
  const db = await getDb();
  const r = await buyItem(db, id, body?.kind, body?.id);
  if (!r.ok) return Response.json({ error: r.error }, { status: r.error === 'no-account' ? 401 : 409 });
  const u = await getUser(db, id);
  return Response.json({ user: await gameUser(db, toPublic(u!)) });
}
