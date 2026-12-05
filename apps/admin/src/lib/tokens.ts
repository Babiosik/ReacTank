import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Signed game tokens: `<accountId>.<expiresAtMs>.<HMAC-SHA256>`. The game
 * client gets one at login (through the game server) and sends it when it
 * joins a battle; the server asks the admin to verify it (/api/game/verify).
 * Stateless: changing the secret signs everyone out of the game.
 */

export const GAME_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function sign(secret: string, data: string): string {
  return createHmac('sha256', `game-token:${secret}`).update(data).digest('base64url');
}

/** Constant-time string comparison. */
export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** True if `header` is `Bearer <token>` with the expected token (an empty expected token never matches). */
export function bearerOk(header: string | null, token: string): boolean {
  return !!token && !!header?.startsWith('Bearer ') && safeEqual(header.slice(7), token);
}

export function createGameToken(secret: string, accountId: number, nowMs: number, ttlMs = GAME_TOKEN_TTL_MS): string {
  const data = `${accountId}.${nowMs + ttlMs}`;
  return `${data}.${sign(secret, data)}`;
}

/** Account id of a valid, unexpired token, else null. */
export function verifyGameToken(token: unknown, secret: string, nowMs: number): number | null {
  if (typeof token !== 'string' || !secret || token.length > 256) return null;
  const m = /^(\d{1,12})\.(\d{1,16})\.([\w-]+)$/.exec(token);
  if (!m) return null;
  if (Number(m[2]) < nowMs) return null;
  if (!safeEqual(m[3]!, sign(secret, `${m[1]}.${m[2]}`))) return null;
  const id = Number(m[1]);
  return id > 0 ? id : null;
}
