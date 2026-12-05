import { createServer, type IncomingMessage, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@colyseus/sdk';
import type { Server } from '@colyseus/core';
import { defaultMatchSettings, type MatchRecord, PROTOCOL_VERSION, ROOM_NAME } from '@tanks/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MatchReporter } from '../src/accounts';
import { BattleRoom } from '../src/BattleRoom';
import { startServer } from '../src/server';

const PORT = 30000 + Math.floor(Math.random() * 20000);
const HTTP = `http://127.0.0.1:${PORT}`;
const TOKEN = 'test-token';
const USER = { id: 5, name: 'Акаунт', role: 'player', garage: { hullId: 'heavy', weaponId: 'vii' } };

let admin: HttpServer;
let server: Server;
const seen: string[] = [];

function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    let s = '';
    req.on('data', (c) => (s += c));
    req.on('end', () => resolve(s ? (JSON.parse(s) as Record<string, unknown>) : {}));
  });
}

beforeAll(async () => {
  // Stand-in for the admin panel's machine API.
  admin = createServer(async (req, res) => {
    const b = await body(req);
    seen.push(`${req.method} ${req.url}`);
    const send = (status: number, v: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(v));
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { error: 'unauthorized' });
    if (req.url === '/api/game/verify') return b.token === 'good' ? send(200, { user: USER }) : send(401, { error: 'invalid token' });
    if (req.url === '/api/game/login') return b.password === 'pw' ? send(200, { token: 'good', user: USER }) : send(401, { error: 'wrong' });
    if (req.url === '/api/config/active') return send(503, {});
    send(404, {});
  });
  await new Promise<void>((r) => admin.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(admin.address() as AddressInfo).port}`;
  server = await startServer(PORT, '127.0.0.1', { emptyCloseMs: 500, admin: { url, token: TOKEN }, reporter: null });
});
afterAll(async () => {
  await server.gracefullyShutdown(false);
  admin.close();
});

async function join(token?: string) {
  const room = await new Client(`ws://127.0.0.1:${PORT}`).create(ROOM_NAME, {
    protocol: PROTOCOL_VERSION,
    settings: defaultMatchSettings({ mapId: 'sandbox' }),
    name: 'Typed name',
    token,
  });
  const live = [...BattleRoom.rooms].find((r) => r.roomId === room.roomId)!;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const stats = (live as any).match.players.get(room.sessionId).stats as { accountId: number | null; name: string };
  return { room, stats };
}

describe('accounts in battles', () => {
  it('a valid game token joins as the account (its name, its id)', async () => {
    const { room, stats } = await join('good');
    expect(stats).toMatchObject({ accountId: 5, name: 'Акаунт' });
    await room.leave();
  });

  it('no token or a bad one joins as a guest', async () => {
    for (const token of [undefined, 'forged']) {
      const { room, stats } = await join(token);
      expect(stats).toMatchObject({ accountId: null, name: 'Typed name' });
      await room.leave();
    }
  });

  it('forwards the game login to the panel', async () => {
    const ok = await fetch(`${HTTP}/api/account/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ login: 'f', password: 'pw' }) });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ token: 'good', user: USER });
    const bad = await fetch(`${HTTP}/api/account/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ login: 'f', password: 'x' }) });
    expect(bad.status).toBe(401);
    const me = await fetch(`${HTTP}/api/account/me`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: 'good' }) });
    expect(((await me.json()) as { user: unknown }).user).toEqual(USER);
  });
});

describe('match reporter', () => {
  const record = { key: 'k', roomId: 'r', endedAt: 1 } as unknown as MatchRecord;
  const link = { url: 'http://admin.invalid', token: TOKEN };

  function fakeFetch(statuses: number[]) {
    let calls = 0;
    const impl = (async () => {
      const s = statuses[Math.min(calls++, statuses.length - 1)]!;
      if (s === 0) throw new Error('ECONNREFUSED');
      return new Response('{}', { status: s });
    }) as unknown as typeof fetch;
    return { impl, calls: () => calls };
  }

  it('retries while the admin is down, then succeeds', async () => {
    const f = fakeFetch([0, 503, 201]);
    expect(await new MatchReporter(link, [5, 5, 5], f.impl).report(record)).toBe(true);
    expect(f.calls()).toBe(3);
  });

  it('gives up after the retries with a log line, never throws', async () => {
    const f = fakeFetch([0]);
    expect(await new MatchReporter(link, [5, 5, 5], f.impl).report(record)).toBe(false);
    expect(f.calls()).toBe(4);
  });

  it('does not retry a rejected record', async () => {
    const f = fakeFetch([400]);
    expect(await new MatchReporter(link, [5, 5], f.impl).report(record)).toBe(false);
    expect(f.calls()).toBe(1);
  });
});
