import { canUseLoadout, ownsItem } from '@tanks/shared';
import { getDb } from '@/db/client';
import { env } from '@/lib/env';
import { jsonBody, serverOnly } from '@/lib/game-api';
import { verifyGameToken } from '@/lib/tokens';
import { progressOf } from '@/lib/economy';
import { gameUser, parseGarage, updateProfile } from '@/lib/users';
import { getActive } from '@/lib/versions';

export const dynamic = 'force-dynamic';

/** The player changes their name / garage / settings in the game: { token, name?, garage?, settings? } → account. */
export async function PUT(request: Request): Promise<Response> {
  const denied = serverOnly(request);
  if (denied) return denied;
  const body = await jsonBody(request);
  const id = verifyGameToken(body?.token, env.authSecret, Date.now());
  const db = await getDb();
  // a garage with a hull / turret the player doesn't own is ignored (the battle server enforces it too)
  let garage = parseGarage(body?.garage);
  if (garage && id !== null) {
    const progress = await progressOf(db, id);
    const config = (await getActive(db)).json;
    if (!progress || !canUseLoadout(config, progress, garage.hullId, garage.weaponId)) garage = null;
    else if (garage.paintId && !ownsItem(config, progress, 'paint', garage.paintId)) garage = { hullId: garage.hullId, weaponId: garage.weaponId };
  }
  const u = id === null ? null : await updateProfile(db, id, { name: body?.name, garage, settings: body?.settings });
  if (!u) return Response.json({ error: 'invalid token' }, { status: 401 });
  return Response.json({ user: await gameUser(db, u) });
}
