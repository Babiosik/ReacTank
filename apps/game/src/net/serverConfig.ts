import { type GameConfig, parseGameConfig, parseMapList, type VersionedMap } from '@tanks/shared';

/** ws(s)://host:port + path -> http(s)://host:port/path (the HTTP API shares the Colyseus port). */
export function apiUrl(serverUrl: string, path: string): string {
  const u = new URL(serverUrl);
  u.protocol = u.protocol === 'wss:' ? 'https:' : u.protocol === 'ws:' ? 'http:' : u.protocol;
  u.pathname = path;
  u.search = '';
  return u.toString();
}

export function configUrl(serverUrl: string): string {
  return apiUrl(serverUrl, '/api/config');
}

/**
 * The balance the server currently runs (admin hot reload), for the lobby
 * garage stats. null if the server is unreachable or sent something invalid;
 * the caller then keeps the built-in config. Battles never need this: the
 * server's Welcome carries the config the match runs with.
 */
export async function fetchServerConfig(serverUrl: string): Promise<{ version: number; config: GameConfig } | null> {
  try {
    const res = await fetch(configUrl(serverUrl), { signal: AbortSignal.timeout(3000) });
    if (!res.ok) return null;
    const body = (await res.json()) as { version?: unknown; config?: unknown };
    const parsed = parseGameConfig(body.config);
    if (!parsed.ok || typeof body.version !== 'number') return null;
    return { version: body.version, config: parsed.config };
  } catch {
    return null;
  }
}

/**
 * The maps the server offers for new battles (admin-published ones included),
 * for the "create battle" form and the battle list. null if unreachable; the
 * caller keeps the built-in maps. A battle itself gets its map in the Welcome.
 */
export async function fetchServerMaps(serverUrl: string): Promise<VersionedMap[] | null> {
  try {
    const res = await fetch(apiUrl(serverUrl, '/api/maps'), { signal: AbortSignal.timeout(3000) });
    if (!res.ok) return null;
    const { maps } = parseMapList(await res.json());
    return maps.length ? maps : null;
  } catch {
    return null;
  }
}
