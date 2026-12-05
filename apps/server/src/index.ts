/**
 * Authoritative game server entry point (Colyseus over WebSocket).
 *
 *   PORT (default 2567) · HOST (default 0.0.0.0)
 *   ADMIN_URL (e.g. http://localhost:3000) · ADMIN_TOKEN (shared with the admin panel)
 */
import path from 'node:path';
import { DEFAULT_PORT, ROOM_NAME } from '@tanks/shared';
import { startServer } from './server';

// One .env at the repo root serves the game server and the admin panel (see .env.example).
try {
  process.loadEnvFile(path.resolve(import.meta.dirname, '../../../.env'));
} catch {
  // no .env: defaults below / the real environment
}

const port = Number(process.env.PORT ?? DEFAULT_PORT);
const host = process.env.HOST ?? '0.0.0.0';
const token = process.env.ADMIN_TOKEN ?? '';
const url = process.env.ADMIN_URL ?? 'http://localhost:3000';
await startServer(port, host, { admin: token ? { url, token } : null });
console.log(`tanks server listening on ws://${host}:${port} (room "${ROOM_NAME}")${token ? `, balance from ${url}` : ', built-in balance (no ADMIN_TOKEN)'}`);
