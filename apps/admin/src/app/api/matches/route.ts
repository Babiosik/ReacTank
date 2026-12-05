import { getDb } from '@/db/client';
import { jsonBody, serverOnly } from '@/lib/game-api';
import { recordMatch } from '@/lib/matches';

export const dynamic = 'force-dynamic';

/** The game server posts every finished round here (MatchRecord, idempotent by `key`). */
export async function POST(request: Request): Promise<Response> {
  const denied = serverOnly(request);
  if (denied) return denied;
  const r = await recordMatch(await getDb(), await jsonBody(request));
  if (!r.ok) return Response.json({ error: r.error, errors: r.errors }, { status: 400 });
  return Response.json(r.value, { status: r.value.duplicate ? 200 : 201 });
}
