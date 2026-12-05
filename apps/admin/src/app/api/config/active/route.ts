import { getDb } from '@/db/client';
import { env } from '@/lib/env';
import { bearerOk } from '@/lib/tokens';
import { activeForServer } from '@/lib/versions';

export const dynamic = 'force-dynamic';

/** The game server pulls the active balance here (Bearer ADMIN_TOKEN). */
export async function GET(request: Request): Promise<Response> {
  if (!bearerOk(request.headers.get('authorization'), env.token)) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }
  return Response.json(await activeForServer(await getDb()));
}
