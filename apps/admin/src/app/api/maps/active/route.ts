import { getDb } from '@/db/client';
import { env } from '@/lib/env';
import { activeMapsForServer } from '@/lib/maps';
import { bearerOk } from '@/lib/tokens';

export const dynamic = 'force-dynamic';

/** The game server pulls the published maps here (Bearer ADMIN_TOKEN): { maps: [{ version, map }] }. */
export async function GET(request: Request): Promise<Response> {
  if (!bearerOk(request.headers.get('authorization'), env.token)) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }
  return Response.json(await activeMapsForServer(await getDb()));
}
