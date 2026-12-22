/**
 * Admin panel settings (root `.env`, see `.env.example`). Read lazily: the
 * root .env is loaded by next.config.ts at start-up.
 */
export const env = {
  /** Login of the first admin account, created on the first start (ADMIN_PASSWORD set, no accounts yet). */
  get adminLogin(): string {
    return process.env.ADMIN_LOGIN || 'admin';
  },
  /** Password of that first admin account (only used to create it). */
  get password(): string {
    return process.env.ADMIN_PASSWORD ?? '';
  },
  /** Key of Auth.js sessions and game tokens (falls back to the old session secret / admin password). */
  get authSecret(): string {
    return process.env.AUTH_SECRET || process.env.ADMIN_SESSION_SECRET || process.env.ADMIN_PASSWORD || '';
  },
  /** Shared secret with the game server (Bearer token both ways). */
  get token(): string {
    return process.env.ADMIN_TOKEN ?? '';
  },
  /** HTTP base URL of the game server (same port as its WebSocket). */
  get gameServerUrl(): string {
    return process.env.GAME_SERVER_URL ?? 'http://localhost:2567';
  },
  /** Game client URL: the map editor's test drive / 3D preview open it. */
  get gameUrl(): string {
    return process.env.GAME_URL ?? 'http://localhost:5173';
  },
};
