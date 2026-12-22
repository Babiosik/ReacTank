import 'server-only';
import type { ServerStatus } from '@tanks/shared';
import { env } from './env';

/** Client of the game server's HTTP API (apps/server/src/http.ts). */

export type Reply<T> = { ok: true; value: T } | { ok: false; error: string };

async function call<T>(path: string, init: RequestInit = {}): Promise<Reply<T>> {
  if (!env.token) return { ok: false, error: 'ADMIN_TOKEN is not set' };
  try {
    const res = await fetch(new URL(path, env.gameServerUrl), {
      ...init,
      headers: { authorization: `Bearer ${env.token}` },
      cache: 'no-store',
      signal: AbortSignal.timeout(4000),
    });
    const body = (await res.json().catch(() => ({}))) as T & { error?: string };
    if (!res.ok) return { ok: false, error: body.error ?? `game server answered ${res.status}` };
    return { ok: true, value: body };
  } catch (err) {
    const cause = err instanceof Error ? ((err.cause as Error | undefined)?.message ?? err.message) : String(err);
    return { ok: false, error: `game server unreachable at ${env.gameServerUrl} (${cause})` };
  }
}

export function fetchServerStatus(): Promise<Reply<ServerStatus>> {
  return call<ServerStatus>('/api/status');
}

/** "Published": the server pulls the active config from us and applies it on its next tick. */
export function notifyReload(): Promise<Reply<{ version: number; battles: number }>> {
  return call('/api/reload', { method: 'POST' });
}

/** A map was published / rolled back / archived: the server pulls the maps (balance untouched). */
export function notifyMapsReload(): Promise<Reply<{ maps: { id: string; version: number }[]; errors: string[] }>> {
  return call('/api/reload?scope=maps', { method: 'POST' });
}
