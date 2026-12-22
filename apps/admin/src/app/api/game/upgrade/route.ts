import { getDb } from '@/db/client';
import { upgradeItem } from '@/lib/economy';
import { env } from '@/lib/env';
import { jsonBody, serverOnly } from '@/lib/game-api';
import { verifyGameToken } from '@/lib/tokens';
import { gameUser, getUser, toPublic } from '@/lib/users';

export const dynamic = 'force-dynamic';

/**
 * Modification purchase (forwarded by the game server):
 * { token, kind: 'hull' | 'weapon', id, level } → { user }. Only the next
 * level; rank and price come from the active balance version. Refusals are
 * 409 { error: 'unowned' | 'max' | 'order' | 'rank' | 'crystals' | 'unknown' }.
 */
export async function POST(request: Request): Promise<Response> {
  const denied = serverOnly(request);
  if (denied) return denied;
  const body = await jsonBody(request);
  const id = verifyGameToken(body?.token, env.authSecret, Date.now());
  if (id === null) return Response.json({ error: 'invalid token' }, { status: 401 });
  const db = await getDb();
  const r = await upgradeItem(db, id, body?.kind, body?.id, body?.level);
  if (!r.ok) return Response.json({ error: r.error }, { status: r.error === 'no-account' ? 401 : 409 });
  const u = await getUser(db, id);
  return Response.json({ user: await gameUser(db, toPublic(u!)) });
}
