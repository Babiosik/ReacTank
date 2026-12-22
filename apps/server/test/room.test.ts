import { Client, type Room } from '@colyseus/sdk';
import type { Server } from '@colyseus/core';
import {
  ByteWriter,
  createDefaultConfig,
  createSnapshot,
  decodeEvents,
  decodeSnapshot,
  encodeInputPacket,
  NetIds,
  NetMsg,
  PROTOCOL_VERSION,
  ROOM_NAME,
  LOBBY_ROOM,
  defaultMatchSettings,
  type BattleMetadata,
  type MatchSettings,
  type ScoreboardMessage,
  type ScoreRow,
  type NetEvent,
  type Snapshot,
  type WelcomeMessage,
} from '@tanks/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BattleRoom } from '../src/BattleRoom';
import { startServer } from '../src/server';
import { FixedTicker } from '../src/ticker';

const PORT = 30000 + Math.floor(Math.random() * 20000);
const URL = `ws://127.0.0.1:${PORT}`;
const ids = new NetIds(createDefaultConfig());
let server: Server;

beforeAll(async () => {
  server = await startServer(PORT, '127.0.0.1', { emptyCloseMs: 800 });
});
afterAll(async () => {
  await server.gracefullyShutdown(false);
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface TestClient {
  room: Room;
  welcome: WelcomeMessage;
  snap: Snapshot;
  snaps: number;
  events: number;
  board: ScoreRow[];
}

async function connect(join: (c: Client) => Promise<Room>): Promise<TestClient> {
  const room = await join(new Client(URL));
  const tc = { room, snap: createSnapshot(), snaps: 0, events: 0, board: [] } as unknown as TestClient;
  const evs: NetEvent[] = [];
  room.onMessage(NetMsg.Snapshot, (bytes: Uint8Array) => {
    expect(decodeSnapshot(bytes, ids, tc.snap)).toBe(true);
    tc.snaps++;
  });
  room.onMessage(NetMsg.Events, (bytes: Uint8Array) => {
    expect(decodeEvents(bytes, ids, evs)).toBeGreaterThan(0);
    tc.events++;
  });
  room.onMessage(NetMsg.Scoreboard, (m: ScoreboardMessage) => (tc.board = m.rows));
  room.onMessage(NetMsg.RoundEnd, () => {});
  room.onMessage(NetMsg.Pong, () => {});
  await new Promise<void>((resolve) =>
    room.onMessage(NetMsg.Welcome, (w: WelcomeMessage) => {
      tc.welcome = w;
      resolve();
    }),
  );
  return tc;
}

const settings = (o: Partial<MatchSettings> = {}) => defaultMatchSettings({ name: 'Test battle', mapId: 'sandbox', ...o });
const create = (opts: Record<string, unknown>) => (c: Client) => c.create(ROOM_NAME, { protocol: PROTOCOL_VERSION, ...opts });
const joinById = (roomId: string, opts: Record<string, unknown> = {}) => (c: Client) => c.joinById(roomId, { protocol: PROTOCOL_VERSION, ...opts });

/** A lobby connection that keeps the realtime battle list. */
async function lobby(): Promise<{ room: Room; rooms: Map<string, { metadata: BattleMetadata; clients: number }> }> {
  const room = await new Client(URL).joinOrCreate(LOBBY_ROOM);
  const rooms = new Map<string, { metadata: BattleMetadata; clients: number }>();
  room.onMessage('rooms', (list: { roomId: string; metadata: BattleMetadata; clients: number }[]) => {
    rooms.clear();
    for (const r of list) rooms.set(r.roomId, r);
  });
  room.onMessage('+', ([id, r]: [string, { metadata: BattleMetadata; clients: number }]) => rooms.set(id, r));
  room.onMessage('-', (id: string) => rooms.delete(id));
  await wait(150);
  return { room, rooms };
}

describe('battle room over a real socket', () => {
  it('creates a battle from settings, lists it in the lobby, seats a friend in a bot seat and gives it back', async () => {
    const lob = await lobby();
    const a = await connect(create({ settings: settings(), seed: 77, name: '  Alice\u0007 ', weaponId: 'vii' }));
    expect(a.welcome.settings.name).toBe('Test battle');
    expect(a.welcome.mapId).toBe('sandbox');
    expect(a.welcome.seed).toBe(77);
    const tankId = a.welcome.tankId;
    expect(a.welcome.slotCount).toBe(10);

    await wait(300);
    const listed = lob.rooms.get(a.room.roomId);
    expect(listed?.metadata).toMatchObject({ name: 'Test battle', mapId: 'sandbox', mode: 'tdm', humans: 1, seats: 10, protocol: PROTOCOL_VERSION, teams: [{ humans: 1, seats: 5 }, { humans: 0, seats: 5 }] });
    expect(a.board.find((r) => r.tankId === tankId)).toMatchObject({ name: 'Alice', bot: false, team: 0 });

    const start = a.snap.tanks.find((t) => t.id === tankId)!;
    expect(start.weaponId).toBe('kotyhoroshko'); // a guest asking for a locked turret gets the starter kit
    const x0 = start.x;
    const snaps0 = a.snaps;

    // Drive forward for one second, 30 packets/s.
    const w = new ByteWriter();
    const t0 = performance.now();
    for (let seq = 1; seq <= 30; seq++) {
      const f = { seq, throttle: 1, steer: 0, turret: 0, centerTurret: false, fire: seq < 5, aimTurret: false, aimAngle: 0 };
      a.room.sendBytes(NetMsg.Input, encodeInputPacket(w, [f], 1, a.snap.tick).slice());
      await wait(33);
    }
    await wait(300);
    const elapsed = (performance.now() - t0 + 300) / 1000;
    const rate = (a.snaps - snaps0) / elapsed;
    expect(rate).toBeGreaterThan(11);
    expect(rate).toBeLessThan(19);
    expect(a.snap.own.tankId).toBe(tankId);
    expect(a.snap.own.ackSeq).toBe(30);
    expect(a.snap.phase).toBe(0);
    // The sandbox P faces the centre (east): it moved several meters.
    expect(Math.abs(a.snap.own.x - x0)).toBeGreaterThan(3);
    expect(a.snap.players).toBe(1);

    // A friend joins by id: settings from the room, a bot seat on the emptier team.
    const b = await connect(joinById(a.room.roomId, { name: 'Bob', settings: settings({ mapId: 'arena' }) }));
    expect(b.welcome.mapId).toBe('sandbox');
    const bTank = b.welcome.tanks.find((t) => t.id === b.welcome.tankId)!;
    expect(bTank.team).toBe(1);
    await wait(250);
    expect(b.snap.players).toBe(2);
    expect(a.snap.players).toBe(2);
    expect(lob.rooms.get(a.room.roomId)?.metadata.humans).toBe(2);

    // Garage over the network: queued until the next respawn.
    const before = a.snap.tanks.find((t) => t.id === b.welcome.tankId)!;
    const loadout0 = [before.hullId, before.weaponId];
    b.room.send(NetMsg.Loadout, { hullId: 'velet', weaponId: 'karachun' });
    await wait(200);
    const bt = a.snap.tanks.find((t) => t.id === b.welcome.tankId)!;
    expect([bt.hullId, bt.weaponId]).toEqual(loadout0);

    await b.room.leave();
    await wait(250);
    expect(a.snap.players).toBe(1);
    expect(a.board.find((r) => r.tankId === b.welcome.tankId)?.bot).toBe(true);
    expect(a.events).toBeGreaterThan(0);
    await a.room.leave();
    await lob.room.leave();
  });

  it('joins a listed battle on the team picked in the join dialog', async () => {
    const lob = await lobby();
    const a = await connect(create({ settings: settings({ name: 'Pick a team' }), team: 1, name: 'Alice' }));
    expect(a.welcome.tanks.find((t) => t.id === a.welcome.tankId)!.team).toBe(1);
    await wait(250);
    // The lobby lists it: team 1 has the human, so the dialog's suggestion would be team 0; the friend picks team 1 anyway.
    const listed = lob.rooms.get(a.room.roomId)!;
    expect(listed.metadata.teams.map((t) => t.humans)).toEqual([0, 1]);
    const b = await connect(joinById(a.room.roomId, { name: 'Bob', team: 1 }));
    expect(b.welcome.tanks.find((t) => t.id === b.welcome.tankId)!.team).toBe(1);
    await wait(250);
    expect(b.snap.players).toBe(2);
    expect(b.snap.own.tankId).toBe(b.welcome.tankId);
    expect(lob.rooms.get(a.room.roomId)?.metadata.teams.map((t) => t.humans)).toEqual([0, 2]);
    // A third player asks for a team that does not exist: the emptier team.
    const c = await connect(joinById(a.room.roomId, { name: 'Carol', team: 7 }));
    expect(c.welcome.tanks.find((t) => t.id === c.welcome.tankId)!.team).toBe(0);
    await Promise.all([a.room.leave(), b.room.leave(), c.room.leave()]);
    await lob.room.leave();
  });

  it('bot ranks follow the creator account, never a rank (or bot skill rank) the client claims (guest = 1)', async () => {
    const a = await connect(create({ settings: settings({ name: 'Cheater', creatorRank: 30, botSkillRank: 30 }) }));
    await wait(100);
    // the dev switch "bots as at rank N" is for admins only: a guest's request is dropped
    const room = [...BattleRoom.rooms].find((r) => r.roomId === a.room.roomId)!;
    expect(room.status().settings.botSkillRank).toBeUndefined();
    const bots = a.board.filter((r) => r.bot);
    expect(bots.length).toBeGreaterThan(0);
    for (const r of bots) {
      expect(r.rank).toBeLessThanOrEqual(1 + createDefaultConfig().progression.botGear.rankSpread);
      expect(r.name).not.toMatch(/бот/i);
    }
    await a.room.leave();
  });

  it('closes a battle nobody plays in', async () => {
    const lob = await lobby();
    const a = await connect(create({ settings: settings({ name: 'Short-lived' }) }));
    const id = a.room.roomId;
    await wait(200);
    expect(lob.rooms.has(id)).toBe(true);
    await a.room.leave();
    await wait(1300);
    expect(lob.rooms.has(id)).toBe(false);
    await expect(new Client(URL).joinById(id, { protocol: PROTOCOL_VERSION })).rejects.toThrow();
    await lob.room.leave();
  });

  it('rejects invalid battle settings', async () => {
    const c = new Client(URL);
    const bad = [
      settings({ killLimit: undefined, timeLimitMs: undefined }),
      settings({ mapId: 'arena' }),
      settings({ botsPerTeam: 9 }),
      { ...settings(), mode: 'ctf' },
      'nonsense',
    ];
    for (const s of bad) await expect(c.create(ROOM_NAME, { protocol: PROTOCOL_VERSION, settings: s })).rejects.toThrow(/Invalid battle settings/);
  });

  it('rejects a client with another protocol version', async () => {
    const client = new Client(URL);
    await expect(client.create(ROOM_NAME, { protocol: 999, settings: settings() })).rejects.toThrow(/Protocol mismatch/);
  });
});

describe('fixed ticker', () => {
  it('keeps 30 Hz on average without drift', async () => {
    let n = 0;
    const ticker = new FixedTicker(1000 / 30, () => n++);
    ticker.start();
    await wait(1000);
    ticker.stop();
    expect(n).toBeGreaterThanOrEqual(28);
    expect(n).toBeLessThanOrEqual(31);
  });
});
