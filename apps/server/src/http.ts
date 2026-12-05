import { timingSafeEqual } from 'node:crypto';
import { createEndpoint, createRouter } from '@colyseus/core';
import { PROTOCOL_VERSION, type ServerStatus } from '@tanks/shared';
import { callAdmin } from './accounts';
import { BattleRoom } from './BattleRoom';
import { type AdminLink, type ConfigStore, fetchActiveConfig } from './config';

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
 *   POST /api/reload  admin: pull the active config from the panel and apply it
 *   POST /api/account/login   public: { login, password } → { token, user } (forwarded to the panel)
 *   POST /api/account/me      public: { token } → { user } (restore the lobby session)
 *   PUT  /api/account/me      public: { token, name?, garage?, settings? } → { user }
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

    reload: createEndpoint('/api/reload', { method: 'POST' }, async (ctx) => {
      const denied = guard(ctx.getHeader('authorization'));
      if (denied) return denied;
      const r = await fetchActiveConfig(admin!);
      if (!r.ok) {
        console.warn(`[config] reload failed: ${r.error}`);
        return json({ error: r.error }, 502);
      }
      store.set(r.active);
      console.log(`[config] balance v${r.active.version} published to ${BattleRoom.rooms.size} battle(s)`);
      return json({ version: r.active.version, battles: BattleRoom.rooms.size });
    }),
  });
}
