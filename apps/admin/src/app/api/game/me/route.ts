import { getDb } from '@/db/client';
import { env } from '@/lib/env';
import { jsonBody, serverOnly } from '@/lib/game-api';
import { verifyGameToken } from '@/lib/tokens';
import { gameUser, updateProfile } from '@/lib/users';

export const dynamic = 'force-dynamic';

/** The player changes their name / garage / settings in the game: { token, name?, garage?, settings? } → account. */
export async function PUT(request: Request): Promise<Response> {
  const denied = serverOnly(request);
  if (denied) return denied;
  const body = await jsonBody(request);
  const id = verifyGameToken(body?.token, env.authSecret, Date.now());
  const u = id === null ? null : await updateProfile(await getDb(), id, { name: body?.name, garage: body?.garage, settings: body?.settings });
  if (!u) return Response.json({ error: 'invalid token' }, { status: 401 });
  return Response.json({ user: gameUser(u) });
}
