import { env } from '@/lib/env';
import { bearerOk } from '@/lib/tokens';

/** Machine API guard: only the game server (Bearer ADMIN_TOKEN) may call /api/matches and /api/game/*. */
export function serverOnly(request: Request): Response | null {
  return bearerOk(request.headers.get('authorization'), env.token) ? null : Response.json({ error: 'unauthorized' }, { status: 401 });
}

/** JSON body or null (never throws). */
export async function jsonBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const v: unknown = await request.json();
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
