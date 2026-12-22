import { createDefaultConfig, type GameConfig, MAPS, parseGameConfig, parseMapList, setMaps, type VersionedMap } from '@tanks/shared';

/** The balance the server runs with, plus its admin version (0 = built-in). */
export interface ActiveConfig {
  version: number;
  config: GameConfig;
}

/** Response of the admin panel's `GET /api/config/active`. */
interface AdminConfigResponse {
  version: number;
  config: unknown;
}

const FETCH_TIMEOUT_MS = 3000;

/**
 * Process-wide balance. The admin panel owns the database; the game server
 * keeps none: it pulls the active config over HTTP at start-up and whenever
 * the panel says "published" (POST /api/reload). Battle rooms subscribe and
 * apply a new config on their next tick boundary.
 */
export class ConfigStore {
  private current: ActiveConfig = { version: 0, config: createDefaultConfig() };
  private readonly listeners = new Set<(c: ActiveConfig) => void>();

  get active(): ActiveConfig {
    return this.current;
  }

  /** Installs an already validated config and notifies every room. */
  set(next: ActiveConfig): void {
    this.current = next;
    for (const l of this.listeners) l(next);
  }

  subscribe(listener: (c: ActiveConfig) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

export interface AdminLink {
  /** Base URL of the admin panel, e.g. http://localhost:3000. */
  url: string;
  /** Shared secret (ADMIN_TOKEN), sent as a Bearer token both ways. */
  token: string;
}

export type FetchResult = { ok: true; active: ActiveConfig } | { ok: false; error: string };

/** Pulls the active config from the admin panel and validates it (never throws). */
export async function fetchActiveConfig(link: AdminLink, fetchImpl: typeof fetch = fetch): Promise<FetchResult> {
  let body: AdminConfigResponse;
  try {
    const res = await fetchImpl(new URL('/api/config/active', link.url), {
      headers: { authorization: `Bearer ${link.token}` },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) return { ok: false, error: `admin answered ${res.status}` };
    body = (await res.json()) as AdminConfigResponse;
  } catch (err) {
    return { ok: false, error: `admin unreachable: ${err instanceof Error ? err.message : String(err)}` };
  }
  if (!body || typeof body.version !== 'number' || !Number.isInteger(body.version) || body.version < 0) {
    return { ok: false, error: 'admin sent no version' };
  }
  const parsed = parseGameConfig(body.config);
  if (!parsed.ok) return { ok: false, error: `invalid config v${body.version}: ${parsed.errors.slice(0, 3).join('; ')}` };
  return { ok: true, active: { version: body.version, config: parsed.config } };
}

export type MapsFetchResult = { ok: true; maps: VersionedMap[]; errors: string[] } | { ok: false; error: string };

/**
 * Pulls the published maps (`GET /api/maps/active`), validated against the
 * active hulls (levels "from a hull"); a broken map is skipped, the rest load.
 */
export async function fetchActiveMaps(link: AdminLink, hulls: GameConfig['hulls'], fetchImpl: typeof fetch = fetch): Promise<MapsFetchResult> {
  let body: unknown;
  try {
    const res = await fetchImpl(new URL('/api/maps/active', link.url), {
      headers: { authorization: `Bearer ${link.token}` },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) return { ok: false, error: `admin answered ${res.status}` };
    body = await res.json();
  } catch (err) {
    return { ok: false, error: `admin unreachable: ${err instanceof Error ? err.message : String(err)}` };
  }
  const r = parseMapList(body, hulls);
  if (!r.maps.length) return { ok: false, error: `no valid maps (${r.errors.slice(0, 3).join('; ')})` };
  return { ok: true, maps: r.maps, errors: r.errors };
}

/** Pulls and installs the published maps (new battles use them; running ones keep theirs). Never throws. */
export async function reloadMaps(link: AdminLink, hulls: GameConfig['hulls'], fetchImpl: typeof fetch = fetch): Promise<MapsFetchResult> {
  const r = await fetchActiveMaps(link, hulls, fetchImpl);
  if (!r.ok) {
    console.warn(`[maps] ${r.error}; keeping ${Object.keys(MAPS).length} map(s)`);
    return r;
  }
  for (const e of r.errors) console.warn(`[maps] skipped ${e}`);
  setMaps(r.maps);
  console.log(`[maps] ${r.maps.map((m) => `${m.map.id} v${m.version}`).join(', ')}`);
  return r;
}
