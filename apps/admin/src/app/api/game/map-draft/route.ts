import { getDb } from '@/db/client';
import { env } from '@/lib/env';
import { jsonBody, serverOnly } from '@/lib/game-api';
import { mapForTestDrive } from '@/lib/maps';

export const dynamic = 'force-dynamic';

/** { token, mapId } → { map }: a map's draft for the editor's test drive / 3D preview (admin accounts only). */
export async function POST(request: Request): Promise<Response> {
  const denied = serverOnly(request);
  if (denied) return denied;
  const body = await jsonBody(request);
  const r = await mapForTestDrive(await getDb(), body?.token, body?.mapId, env.authSecret, Date.now());
  return r.ok ? Response.json({ map: r.map }) : Response.json({ error: r.error }, { status: r.status });
}
