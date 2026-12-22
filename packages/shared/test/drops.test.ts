import { describe, expect, it } from 'vitest';
import {
  buildDropSpots,
  createNavGrid,
  createSnapshot,
  decodeSnapshot,
  defaultMatchSettings,
  dropAnnounceText,
  dropFloatText,
  dropPickupText,
  DropPhase,
  EventType,
  findPath,
  isWallAt,
  Match,
  MatchPhase,
  MatchRecordSchema,
  loadMap,
  MAPS,
  NetIds,
  obstacleDistance,
  groundHeight,
  parseMap,
  roundRewards,
  spawnDrop,
  summarizeDrops,
  toMatchRecord,
  type MatchSettings,
  type TankState,
  type World,
} from '../src';

const PROGRESS = { xp: 0, crystals: 0, hulls: [], weapons: [] };

/** Drops on, bot brains off: nothing moves unless the test moves it. */
function quiet(seed = 1, s: Partial<MatchSettings> = {}): Match {
  const m = new Match({ settings: defaultMatchSettings({ mapId: 'sandbox', killLimit: undefined, ...s }), seed, drops: true });
  m.bots.bots.length = 0;
  return m;
}

const typeIndex = (w: World, id: string) => Object.keys(w.config.drops.types).indexOf(id);

/** Puts a landed drop of `id` at (x, y) into a free slot. */
function place(w: World, id: string, x: number, y: number): void {
  const slot = w.drops.pool.find((p) => p.phase === DropPhase.Free)!;
  Object.assign(slot, { phase: DropPhase.Ground, type: typeIndex(w, id), id: 999, x, y, z: groundHeight(w.map, x, y), ms: 10_000 });
}

function moveTo(t: TankState, x: number, y: number): void {
  t.x = t.prevX = x;
  t.y = t.prevY = y;
  t.speed = t.sideSpeed = 0;
}

function events(w: World, type: number) {
  return w.events.slice(0, w.eventCount).filter((e) => e.type === type);
}

describe('supply drops: landing spots', () => {
  for (const id of Object.keys(MAPS)) {
    it(`${id}: every spot is clear, outside the spawn zones and reachable from both`, () => {
      const def = MAPS[id]!;
      const map = loadMap(def);
      const clearance = 2;
      const spots = buildDropSpots(map, clearance);
      expect(spots.length / 2).toBeGreaterThan(20);
      const nav = createNavGrid(map);
      const path = new Float32Array(512);
      const zoneCells = new Set(map.zones.flat().map((s) => `${Math.floor(s.x / map.cellSize)},${Math.floor(s.y / map.cellSize)}`));
      const n = spots.length / 2;
      for (let k = 0; k < n; k += Math.max(1, Math.floor(n / 60))) {
        const x = spots[k * 2]!;
        const y = spots[k * 2 + 1]!;
        expect(isWallAt(map, x, y)).toBe(false);
        expect(obstacleDistance(map, x, y, groundHeight(map, x, y), clearance)).toBeGreaterThanOrEqual(clearance);
        const cx = Math.floor(x / map.cellSize);
        const cy = Math.floor(y / map.cellSize);
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) expect(zoneCells.has(`${cx + dx},${cy + dy}`)).toBe(false);
        for (const zone of map.zones) {
          const s = zone[0]!;
          expect(findPath(nav, s.x, s.y, x, y, 1.5, path)).toBeGreaterThan(0);
        }
      }
    });
  }

  it('drops land only on table spots, away from tanks, and the same seed gives the same drops', () => {
    const run = (seed: number) => {
      const m = new Match({ settings: defaultMatchSettings({ mapId: 'sandbox', killLimit: undefined, timeLimitMs: undefined }), seed, drops: true });
      const w = m.world;
      const spots = buildDropSpots(w.map, w.config.drops.clearance);
      const seen: string[] = [];
      for (let i = 0; i < 30 * 600; i++) {
        m.step();
        for (const e of events(w, EventType.DropLand)) seen.push(`${e.x.toFixed(2)},${e.y.toFixed(2)}`);
        for (const p of w.drops.pool) {
          if (p.phase !== DropPhase.Warn || p.ms < (w.config.drops.types[Object.keys(w.config.drops.types)[p.type]!]!.announceMs - 40)) continue;
          // just spawned this tick: on a table spot, no tank on it
          let onTable = false;
          for (let k = 0; k < spots.length; k += 2) if (spots[k] === Math.fround(p.x) && spots[k + 1] === Math.fround(p.y)) onTable = true;
          expect(onTable).toBe(true);
          for (const t of w.tanks) if (t.alive) expect(Math.hypot(t.x - p.x, t.y - p.y)).toBeGreaterThan(t.radius);
        }
      }
      return seen;
    };
    const a = run(11);
    expect(a.length).toBeGreaterThan(10); // ~24 regular drops in 10 minutes
    expect(run(11)).toEqual(a);
    expect(run(12)).not.toEqual(a);
  }, 30_000); // 3 x 10 min of 5v5 bots on the 1 m sandbox grid

  it('no drops without the option (offline play), none after the round', () => {
    const off = new Match({ settings: defaultMatchSettings({ mapId: 'sandbox' }), seed: 3 });
    for (let i = 0; i < 30 * 120; i++) off.step();
    expect(off.world.drops.pool.every((p) => p.phase === DropPhase.Free)).toBe(true);
    expect(off.world.drops.on).toBe(false);

    const m = quiet(3, { timeLimitMs: 60_000 });
    let had = false;
    while (m.state.phase === MatchPhase.Playing) {
      m.step();
      had ||= m.world.drops.pool.some((p) => p.phase !== DropPhase.Free);
    }
    expect(had).toBe(true);
    expect(m.world.drops.pool.every((p) => p.phase === DropPhase.Free)).toBe(true);
    expect(m.result!.drops).toBeDefined();
  });
});

describe('supply drops: pickup', () => {
  it('a signed-in human gets the crystals; a guest and a bot just make the box disappear', () => {
    const m = quiet();
    const w = m.world;
    const acc = m.join('acc', { name: 'Owner', accountId: 7, progress: PROGRESS })!;
    const guest = m.join('guest', { name: 'Guest' })!;
    const bot = m.slots.find((t) => t !== acc.tank && t !== guest.tank)!;

    for (const [t, want] of [[acc.tank, 1], [guest.tank, 0], [bot, 0]] as const) {
      place(w, 'crystal', t.x, t.y);
      m.step();
      const ev = events(w, EventType.DropPickup);
      expect(ev).toHaveLength(1);
      expect(ev[0]).toMatchObject({ tankId: t.id, value: want, sourceId: typeIndex(w, 'crystal') + 1 });
      expect(w.drops.pool.every((p) => p.phase === DropPhase.Free)).toBe(true);
    }
    expect(acc.stats).toMatchObject({ boxes: 1, boxCrystals: 1 });
    expect(guest.stats).toMatchObject({ boxes: 1, boxCrystals: 0 });
    expect(dropFloatText(events(w, EventType.DropPickup)[0] ?? { type: 0, tankId: -1, value: 0 }, acc.tank.id)).toBe('');
  });

  it('treasure: announcement -> fall -> landing -> one of two tanks arriving together takes it', () => {
    const m = quiet(6);
    const w = m.world;
    const a = m.join('a', { name: 'A', accountId: 1, progress: PROGRESS })!;
    const b = m.join('b', { name: 'B', accountId: 2, progress: PROGRESS })!;
    const t = w.config.drops.types.treasure!;
    w.eventCount = 0;
    expect(spawnDrop(w, typeIndex(w, 'treasure'))).toBe(true);
    const ann = events(w, EventType.DropAnnounce);
    expect(ann).toHaveLength(1);
    expect(dropAnnounceText(w.config, ann[0]!)).toBe('Скоро впаде скарб!');
    const d = w.drops.pool.find((p) => p.phase !== DropPhase.Free)!;
    expect(d.phase).toBe(DropPhase.Warn);

    let landed = 0;
    let ticks = 0;
    while (d.phase !== DropPhase.Ground && ticks++ < 3000) {
      m.step();
      landed += events(w, EventType.DropLand).length;
    }
    expect(landed).toBe(1);
    expect(ticks * (1000 / 30)).toBeGreaterThanOrEqual(t.announceMs + t.fallMs - 50);

    // both arrive in the same tick, one on each side
    const off = a.tank.radius + 0.4;
    moveTo(a.tank, d.x - off, d.y);
    moveTo(b.tank, d.x + off, d.y);
    m.step();
    const ev = events(w, EventType.DropPickup);
    expect(ev).toHaveLength(1);
    const first = w.tanks.indexOf(a.tank) < w.tanks.indexOf(b.tank) ? a : b;
    expect(ev[0]).toMatchObject({ tankId: first.tank.id, value: 100 });
    expect(dropPickupText(w.config, ev[0]!)).toBe('підібрав скарб (+100)');
    expect(first.stats.boxCrystals + (first === a ? b : a).stats.boxCrystals).toBe(100);
  });

  it('a box nobody takes expires; the round result counts picked / bots / expired', () => {
    const m = quiet(9, { timeLimitMs: 60_000 });
    const w = m.world;
    const bot = m.slots[0]!;
    place(w, 'crystal', bot.x, bot.y);
    m.step();
    expect(spawnDrop(w, typeIndex(w, 'crystal'))).toBe(true);
    const d = w.drops.pool.find((p) => p.phase !== DropPhase.Free)!;
    d.phase = DropPhase.Ground;
    d.ms = 100;
    for (let i = 0; i < 5; i++) m.step();
    expect(d.phase).toBe(DropPhase.Free);
    while (m.state.phase === MatchPhase.Playing) m.step();
    const c = m.result!.drops!.crystal!;
    expect(c.picked).toBeGreaterThanOrEqual(1);
    expect(c.bots).toBe(c.picked); // nobody else is on the map
    expect(c.expired).toBeGreaterThanOrEqual(1);
  });
});

describe('supply drops: rewards, wire, stats', () => {
  it('drop crystals are paid even below the AFK guard, never to guests / bots', () => {
    const m = quiet(2, { timeLimitMs: 60_000 });
    const acc = m.join('acc', { name: 'Owner', accountId: 7, progress: PROGRESS })!;
    place(m.world, 'treasure', acc.tank.x, acc.tank.y);
    m.step();
    while (m.state.phase === MatchPhase.Playing) m.step();
    const r = m.result!;
    const rewards = roundRewards(m.world.config.progression, r);
    expect(rewards).toEqual([{ accountId: 7, xp: 0, crystals: 0, boxCrystals: 100 }]);
    const rec = MatchRecordSchema.parse(toMatchRecord('k', 'room', Date.now(), r, rewards));
    expect(rec.rewards![0]!.boxCrystals).toBe(100);
    expect(rec.result.participants.find((p) => p.accountId === 7)!.boxCrystals).toBe(100);
    // older records without the fields still parse
    const old = JSON.parse(JSON.stringify(rec));
    for (const p of old.result.participants) delete p.boxes, delete p.boxCrystals;
    delete old.result.drops;
    expect(MatchRecordSchema.parse(old).result.participants[0]!.boxes).toBe(0);
  });

  it('the snapshot carries every live drop', () => {
    const m = quiet(4);
    const w = m.world;
    spawnDrop(w, typeIndex(w, 'crystal'));
    spawnDrop(w, typeIndex(w, 'treasure'));
    const ids = new NetIds(w.config);
    const snap = createSnapshot();
    expect(decodeSnapshot(m.snapshotFor(m.join('x')!), ids, snap)).toBe(true);
    const live = w.drops.pool.filter((p) => p.phase !== DropPhase.Free);
    expect(snap.dropCount).toBe(live.length);
    for (let i = 0; i < live.length; i++) {
      const n = snap.drops.find((x) => x.id === live[i]!.id)!;
      expect(n.type).toBe(live[i]!.type);
      expect(n.phase).toBe(live[i]!.phase);
      expect(n.x).toBeCloseTo(live[i]!.x, 2);
      expect(n.y).toBeCloseTo(live[i]!.y, 2);
    }
  });

  it('summarizeDrops: humans vs bots and crystals per account hour', () => {
    const s = summarizeDrops([
      { durationMs: 1_800_000, accountMs: 3_600_000, boxCrystals: 40, drops: { crystal: { picked: 60, bots: 20, expired: 10 } } },
      { durationMs: 1_800_000, accountMs: 3_600_000, boxCrystals: 140, drops: { crystal: { picked: 40, bots: 20, expired: 0 }, treasure: { picked: 1, bots: 0, expired: 0 } } },
    ]);
    expect(s.hours).toBe(1);
    expect(s.crystalsPerAccountHour).toBe(90);
    expect(s.byType.find((t) => t.id === 'crystal')).toMatchObject({ picked: 100, bots: 40, humans: 60, humanShare: 0.6, expired: 10 });
    expect(s.byType.find((t) => t.id === 'treasure')!.humanShare).toBe(1);
  });
});
