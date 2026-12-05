import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@colyseus/sdk';
import type { Server } from '@colyseus/core';
import {
  createDefaultConfig,
  defaultMatchSettings,
  NetMsg,
  PROTOCOL_VERSION,
  ROOM_NAME,
  type ConfigUpdateMessage,
  type GameConfig,
  type ServerStatus,
  type WelcomeMessage,
} from '@tanks/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer } from '../src/server';

const PORT = 30000 + Math.floor(Math.random() * 20000);
const HTTP = `http://127.0.0.1:${PORT}`;
const TOKEN = 'test-token';

/** Stand-in for the admin panel: serves whatever `active` is at /api/config/active. */
let active: { version: number; config: unknown } = { version: 3, config: createDefaultConfig() };
let adminHits = 0;
let admin: HttpServer;
let server: Server;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 3000): Promise<void> {
  for (const end = Date.now() + ms; !cond(); ) {
    if (Date.now() > end) throw new Error('timed out');
    await wait(20);
  }
}
const auth = { authorization: `Bearer ${TOKEN}` };

beforeAll(async () => {
  admin = createServer((req, res) => {
    adminHits++;
    if (req.url !== '/api/config/active' || req.headers.authorization !== `Bearer ${TOKEN}`) {
      res.writeHead(401).end();
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(active));
  });
  await new Promise<void>((r) => admin.listen(0, '127.0.0.1', r));
  const adminUrl = `http://127.0.0.1:${(admin.address() as AddressInfo).port}`;
  server = await startServer(PORT, '127.0.0.1', { emptyCloseMs: 800, admin: { url: adminUrl, token: TOKEN } });
});
afterAll(async () => {
  await server.gracefullyShutdown(false);
  admin.close();
});

describe('admin API and balance hot reload', () => {
  it('pulls the active balance at start-up and serves it publicly at /api/config', async () => {
    await until(() => adminHits > 0);
    await wait(50);
    const res = await fetch(`${HTTP}/api/config`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { version: number; config: GameConfig };
    expect(body.version).toBe(3);
    expect(body.config).toEqual(createDefaultConfig());
  });

  it('guards /api/status and /api/reload with the shared token', async () => {
    expect((await fetch(`${HTTP}/api/status`)).status).toBe(401);
    expect((await fetch(`${HTTP}/api/status`, { headers: { authorization: 'Bearer nope' } })).status).toBe(401);
    expect((await fetch(`${HTTP}/api/reload`, { method: 'POST' })).status).toBe(401);
  });

  it('publish: a running battle applies the new balance and tells its clients the tick', async () => {
    const room = await new Client(`ws://127.0.0.1:${PORT}`).create(ROOM_NAME, {
      protocol: PROTOCOL_VERSION,
      settings: defaultMatchSettings({ name: 'Reload', mapId: 'sandbox', botDifficulty: 'easy' }),
      hullId: 'light',
      weaponId: 'kotyhoroshko',
    });
    const updates: ConfigUpdateMessage[] = [];
    let snaps = 0;
    room.onMessage(NetMsg.Snapshot, () => snaps++);
    room.onMessage(NetMsg.Events, () => {});
    room.onMessage(NetMsg.Scoreboard, () => {});
    room.onMessage(NetMsg.Config, (m: ConfigUpdateMessage) => updates.push(m));
    const welcome = await new Promise<WelcomeMessage>((r) => room.onMessage(NetMsg.Welcome, r));
    expect(welcome.configVersion).toBe(3);
    expect(welcome.config.hulls.light!.maxHp).toBe(140);

    // An invalid publish is refused and changes nothing.
    active = { version: 4, config: { ...createDefaultConfig(), respawnMs: -1 } };
    const bad = await fetch(`${HTTP}/api/reload`, { method: 'POST', headers: auth });
    expect(bad.status).toBe(502);
    expect(((await bad.json()) as { error: string }).error).toMatch(/respawnMs/);

    const next = createDefaultConfig();
    next.hulls.light!.maxHp = 210;
    next.weapons.kotyhoroshko!.onHit = [{ damage: 45 }];
    active = { version: 5, config: next };
    const ok = await fetch(`${HTTP}/api/reload`, { method: 'POST', headers: auth });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ version: 5, battles: 1 });

    await until(() => updates.length > 0);
    expect(updates[0]!.version).toBe(5);
    expect(updates[0]!.tick).toBeGreaterThan(welcome.tick);
    expect(updates[0]!.config.hulls.light!.maxHp).toBe(210);

    await until(() => snaps > 2);
    const status = (await (await fetch(`${HTTP}/api/status`, { headers: auth })).json()) as ServerStatus;
    expect(status.configVersion).toBe(5);
    expect(status.battles).toHaveLength(1);
    const b = status.battles[0]!;
    expect(b.configVersion).toBe(5);
    expect(b.settings.name).toBe('Reload');
    expect(b.players).toEqual([expect.objectContaining({ hullId: 'light', weaponId: 'kotyhoroshko', connected: true })]);
    expect(b.snapshotBytes).toBeGreaterThan(0);
    expect(b.tickMsAvg).toBeGreaterThan(0);

    // New lobby readers see it too.
    expect(((await (await fetch(`${HTTP}/api/config`)).json()) as { version: number }).version).toBe(5);
    await room.leave();
  });
});
