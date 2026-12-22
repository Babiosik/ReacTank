import { LobbyRoom, Server } from '@colyseus/core';
import { WebSocketTransport } from '@colyseus/ws-transport';
import { DEFAULT_PORT, LOBBY_ROOM, ROOM_NAME } from '@tanks/shared';
import { MatchReporter } from './accounts';
import { BattleRoom } from './BattleRoom';
import { type AdminLink, ConfigStore, fetchActiveConfig, reloadMaps } from './config';
import { createApiRouter } from './http';

/** While the admin panel is unreachable at start-up, ask again this often. */
const ADMIN_RETRY_MS = 10_000;

export interface ServerOptions {
  /** How long an empty battle stays open (default 3 min). */
  emptyCloseMs?: number;
  /** Admin panel to pull the balance from; null = built-in balance, admin API off. */
  admin?: AdminLink | null;
  /** Balance store shared by the rooms (tests pass their own). */
  store?: ConfigStore;
  /** Match history poster (tests pass one with short retry delays); default: one for `admin`. */
  reporter?: MatchReporter | null;
}

/**
 * Starts a Colyseus server: the lobby (realtime battle list), battle rooms
 * and the small HTTP API (http.ts). HOST 0.0.0.0 = reachable from the LAN /
 * Tailscale. The balance comes from the admin panel when it is reachable,
 * the built-in one otherwise (offline-first: the game never needs the panel).
 */
export async function startServer(port: number = DEFAULT_PORT, host = '0.0.0.0', opts: ServerOptions = {}): Promise<Server> {
  if (opts.emptyCloseMs !== undefined) BattleRoom.emptyCloseMs = opts.emptyCloseMs;
  const store = opts.store ?? new ConfigStore();
  BattleRoom.store = store;
  const admin = opts.admin ?? null;
  BattleRoom.admin = admin;
  BattleRoom.reporter = opts.reporter !== undefined ? opts.reporter : admin ? new MatchReporter(admin) : null;

  const server = new Server({
    transport: new WebSocketTransport({ pingInterval: 3000, pingMaxRetries: 3 }),
    greet: false,
  });
  server.router = createApiRouter(store, admin);
  server.define(LOBBY_ROOM, LobbyRoom);
  server.define(ROOM_NAME, BattleRoom).enableRealtimeListing();
  await server.listen(port, host);
  if (admin) void pullInitialConfig(store, admin);
  return server;
}

async function pullInitialConfig(store: ConfigStore, admin: AdminLink): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    // A publish (POST /api/reload) may have landed meanwhile: it wins.
    if (store.active.version > 0) return;
    const r = await fetchActiveConfig(admin);
    if (r.ok) {
      if (store.active.version === 0) store.set(r.active);
      console.log(`[config] balance v${r.active.version} from ${admin.url}`);
      await reloadMaps(admin, store.active.config.hulls);
      return;
    }
    if (attempt === 0) console.warn(`[config] ${r.error}; running on the built-in balance, retrying every ${ADMIN_RETRY_MS / 1000}s`);
    await new Promise((resolve) => setTimeout(resolve, ADMIN_RETRY_MS));
  }
}
