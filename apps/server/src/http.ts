import { timingSafeEqual } from 'node:crypto';
import { createEndpoint, createRouter } from '@colyseus/core';
import { listMaps, PROTOCOL_VERSION, type ServerStatus } from '@tanks/shared';
import { callAdmin } from './accounts';
import { BattleRoom } from './BattleRoom';
import { type AdminLink, type ConfigStore, fetchActiveConfig, reloadMaps } from './config';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function tokenOk(header: string | null, token: string): boolean {
  if (!token || !header?.startsWith('Bearer ')) return false;
  const a = Buffer.from(header.slice(7));
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

const startedAt = performance.now();

/**
 * HTTP API next to the Colyseus matchmaking routes (same port):
 *   GET  /api/config  public: active balance + version (the lobby garage reads it)
 *   GET  /api/status  admin: battles, config version, tick cost, snapshot size
 *   GET  /api/maps    public: the maps new battles can use, { maps: [{ version, map }] } (lobby "create battle")
 *   POST /api/reload  admin: pull the active config (and the maps) from the panel and apply it;
 *                     `?scope=maps`: only the published maps (running battles keep theirs)
 *   POST /api/account/login   public: { login, password } → { token, user } (forwarded to the panel)
 *   POST /api/account/me      public: { token } → { user } (restore the lobby session)
 *   PUT  /api/account/me      public: { token, name?, garage?, settings? } → { user }
 *   POST /api/account/buy     public: { token, kind: 'hull' | 'weapon' | 'paint', id } → { user } | 409 { error: reason }
 *   POST /api/account/upgrade public: { token, kind, id, level } → { user } | 409 { error: reason } (next modification)
 *   POST /api/account/map-draft public: { token, mapId } → { map } (a map's draft: editor test drive, admin accounts only)
 * The account routes let the game reach the panel through the server it
 * already talks to (the panel may sit on the owner's machine only).
 * Admin routes need `Authorization: Bearer <ADMIN_TOKEN>`; without a token
 * configured they are disabled (403).
 */
export function createApiRouter(store: ConfigStore, admin: AdminLink | null) {
  const guard = (header: string | null): Response | null =>
    !admin?.token ? json({ error: 'admin API disabled (no ADMIN_TOKEN)' }, 403) : tokenOk(header, admin.token) ? null : json({ error: 'unauthorized' }, 401);

  /** Forwards a player's account call to the panel (503 when accounts are off). */
  const forward = async (path: string, method: 'POST' | 'PUT', body: unknown): Promise<Response> => {
    if (!admin?.token) return json({ error: 'accounts are off on this server (no admin panel)' }, 503);
    const r = await callAdmin(admin, path, method, body && typeof body === 'object' ? body : {});
    return json(r.body ?? {}, r.status || 503);
  };

  return createRouter({
    accountLogin: createEndpoint('/api/account/login', { method: 'POST' }, async (ctx) => forward('/api/game/login', 'POST', ctx.body)),
    accountMe: createEndpoint('/api/account/me', { method: 'POST' }, async (ctx) => forward('/api/game/verify', 'POST', ctx.body)),
    accountUpdate: createEndpoint('/api/account/me', { method: 'PUT' }, async (ctx) => forward('/api/game/me', 'PUT', ctx.body)),
    accountBuy: createEndpoint('/api/account/buy', { method: 'POST' }, async (ctx) => forward('/api/game/buy', 'POST', ctx.body)),
    accountUpgrade: createEndpoint('/api/account/upgrade', { method: 'POST' }, async (ctx) => forward('/api/game/upgrade', 'POST', ctx.body)),
    accountMapDraft: createEndpoint('/api/account/map-draft', { method: 'POST' }, async (ctx) => forward('/api/game/map-draft', 'POST', ctx.body)),

    config: createEndpoint('/api/config', { method: 'GET' }, async () => json(store.active)),

    status: createEndpoint('/api/status', { method: 'GET' }, async (ctx) => {
      const denied = guard(ctx.getHeader('authorization'));
      if (denied) return denied;
      const status: ServerStatus = {
        protocol: PROTOCOL_VERSION,
        configVersion: store.active.version,
        uptimeS: Math.round((performance.now() - startedAt) / 1000),
        battles: [...BattleRoom.rooms].map((r) => r.status()),
      };
      return json(status);
    }),

    maps: createEndpoint('/api/maps', { method: 'GET' }, async () => json({ maps: listMaps() })),

    reload: createEndpoint('/api/reload', { method: 'POST' }, async (ctx) => {
      const denied = guard(ctx.getHeader('authorization'));
      if (denied) return denied;
      // `?scope=maps`: a map was published; the balance stays as it is.
      if (ctx.request && new URL(ctx.request.url).searchParams.get('scope') === 'maps') {
        const m = await reloadMaps(admin!, store.active.config.hulls);
        if (!m.ok) return json({ error: m.error }, 502);
        return json({ maps: m.maps.map((e) => ({ id: e.map.id, version: e.version })), errors: m.errors });
      }
      const r = await fetchActiveConfig(admin!);
      if (!r.ok) {
        console.warn(`[config] reload failed: ${r.error}`);
        return json({ error: r.error }, 502);
      }
      store.set(r.active);
      console.log(`[config] balance v${r.active.version} published to ${BattleRoom.rooms.size} battle(s)`);
      // Levels "from a hull" follow the new balance; maps are pulled with it (a failure keeps the old ones).
      await reloadMaps(admin!, r.active.config.hulls);
      return json({ version: r.active.version, battles: BattleRoom.rooms.size });
    }),
  });
}
