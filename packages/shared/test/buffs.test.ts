import { describe, expect, it } from 'vitest';
import {
  addTank,
  applyBuff,
  applyOnHit,
  BuffSlot,
  buffHudItems,
  ByteWriter,
  createDefaultConfig,
  createInput,
  createMirrorWorld,
  createSnapshot,
  createWorld,
  damageTank,
  decodeSnapshot,
  defaultMatchSettings,
  DEFAULT_DROPS,
  DropPhase,
  dropFloatText,
  encodeInputPacket,
  endedBuffs,
  EventType,
  fillConfigDefaults,
  groundHeight,
  impulseHit,
  loadMap,
  MAPS,
  Match,
  MatchPhase,
  MatchRecordSchema,
  parseGameConfig,
  parseMap,
  Predictor,
  respawnTank,
  setInput,
  stepWorld,
  toMatchRecord,
  updateBurn,
  type BuffHudItem,
  type TankInput,
  type TankState,
  type WeaponConfig,
  type World,
} from '../src';

const config = createDefaultConfig();
const HULL = Object.keys(config.hulls).find((id) => !config.hulls[id]!.static)!;
const DT_MS = 1000 / 30;

function openWorld(): World {
  const def = MAPS.sandbox!;
  return createWorld(createDefaultConfig(), loadMap(def), 3);
}

/** Two tanks far apart on open ground (team 0 / 1 unless `sameTeam`). */
function pair(w: World, sameTeam = false): [TankState, TankState] {
  const z0 = w.map.zones[0][0]!;
  const z1 = w.map.zones[1][0]!;
  const a = addTank(w, { team: 0, hullId: HULL, weaponId: 'mavka', spawn: z0 });
  const b = addTank(w, { team: sameTeam ? 0 : 1, hullId: HULL, weaponId: 'zmii', spawn: z1 });
  a.protectMs = b.protectMs = 0;
  return [a, b];
}

const typeIndex = (w: World, id: string) => Object.keys(w.config.drops.types).indexOf(id);
const buffOf = (id: string) => DEFAULT_DROPS.types[id]!.content.buff!;
const weapon = (onHit: WeaponConfig['onHit']): WeaponConfig => ({ ...config.weapons.mavka!, onHit });

function events(w: World, type: number) {
  return w.events.slice(0, w.eventCount).filter((e) => e.type === type);
}

/** Drops on, bot brains off. */
function quiet(seed = 1, timeLimitMs?: number): Match {
  const m = new Match({ settings: defaultMatchSettings({ mapId: 'sandbox', killLimit: undefined, ...(timeLimitMs ? { timeLimitMs } : {}) }), seed, drops: true });
  m.bots.bots.length = 0;
  return m;
}

/** A landed drop of `id` right under tank `t`. */
function placeUnder(w: World, id: string, t: TankState): void {
  const slot = w.drops.pool.find((p) => p.phase === DropPhase.Free)!;
  Object.assign(slot, { phase: DropPhase.Ground, type: typeIndex(w, id), id: 777, x: t.x, y: t.y, z: groundHeight(w.map, t.x, t.y), ms: 10_000 });
}

describe('buff drops: config', () => {
  it('built-in buff / medkit types; a crystal still lands every ~25 s', () => {
    const d = config.drops;
    expect(buffOf('power')).toEqual({ stat: 'damage', multiplier: 1.5, durationMs: 15_000 });
    expect(buffOf('armor')).toEqual({ stat: 'armor', multiplier: 0.5, durationMs: 15_000 });
    expect(buffOf('speed')).toEqual({ stat: 'speed', multiplier: 1.35, durationMs: 15_000 });
    expect(d.types.medkit!.content.heal).toEqual({ fraction: 0.5 });
    const regular = Object.values(d.types).filter((t) => !t.event);
    const sum = regular.reduce((s, t) => s + t.weight, 0);
    const crystalEvery = d.intervalMs / (d.types.crystal!.weight / sum);
    expect(crystalEvery).toBeGreaterThan(24_000);
    expect(crystalEvery).toBeLessThan(26_000);
    // each buff: more often than the treasure, rarer than the crystal
    const buffEvery = d.intervalMs / (d.types.power!.weight / sum);
    expect(buffEvery).toBeGreaterThan(crystalEvery);
    expect(buffEvery).toBeLessThan(d.eventIntervalMs);
  });

  it('a stored 12b config gets the new types appended and the new regular timing', () => {
    const stored = JSON.parse(JSON.stringify(config)) as Record<string, any>;
    stored.drops.intervalMs = 25_000;
    stored.drops.maxActive = 4;
    stored.drops.types = { crystal: { ...stored.drops.types.crystal, weight: 1 }, treasure: stored.drops.types.treasure };
    for (const t of Object.values(stored.drops.types) as Record<string, unknown>[]) delete t.symbol;
    const r = parseGameConfig(fillConfigDefaults(stored));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(Object.keys(r.config.drops.types)).toEqual(Object.keys(config.drops.types));
    expect(r.config.drops.intervalMs).toBe(config.drops.intervalMs);
    expect(r.config.drops.types.crystal!.weight).toBe(config.drops.types.crystal!.weight);
    expect(r.config.drops.types.crystal!.symbol).toBe('none');
    // a tuned 12b config keeps its own numbers
    stored.drops.intervalMs = 30_000;
    const tuned = parseGameConfig(fillConfigDefaults(stored));
    expect(tuned.ok && tuned.config.drops.intervalMs).toBe(30_000);
  });
});

describe('buff drops: effects', () => {
  it('power: outgoing damage and burn ×1.5, healing ×1.5 (Mavka)', () => {
    const w = openWorld();
    const [a, b] = pair(w);
    const hit = weapon([{ damage: 10 }]);
    applyOnHit(w, b, a.id, a.team, hit, 1);
    expect(b.maxHp - b.hp).toBeCloseTo(10, 6);
    applyBuff(a, buffOf('power'), typeIndex(w, 'power'));
    b.hp = b.maxHp;
    applyOnHit(w, b, a.id, a.team, hit, 1);
    expect(b.maxHp - b.hp).toBeCloseTo(15, 6);
    applyOnHit(w, b, a.id, a.team, weapon([{ burn: 10, max: 20, decay: 0 }]), 1);
    expect(b.burnDps).toBeCloseTo(15, 6);

    const w2 = openWorld();
    const [healer, ally] = pair(w2, true);
    const heal = weapon([{ heal: 20 }]);
    ally.hp = 10;
    applyOnHit(w2, ally, healer.id, healer.team, heal, 1);
    expect(ally.hp).toBeCloseTo(30, 6);
    applyBuff(healer, buffOf('power'), 0);
    applyOnHit(w2, ally, healer.id, healer.team, heal, 1);
    expect(ally.hp).toBeCloseTo(60, 6);
  });

  it('armor: any incoming damage ×0.5, burn too; pushes unchanged', () => {
    const w = openWorld();
    const [a, b] = pair(w);
    applyBuff(b, buffOf('armor'), typeIndex(w, 'armor'));
    damageTank(w, b, 20, a.id, 'mavka');
    expect(b.maxHp - b.hp).toBeCloseTo(10, 6);
    const hp = b.hp;
    b.burnDps = 10;
    b.burnDecay = 0;
    b.burnSourceId = a.id;
    updateBurn(w, b, 1);
    expect(hp - b.hp).toBeCloseTo(5, 6);
    const ev = events(w, EventType.Hit).at(-1)!;
    expect(ev.value).toBeCloseTo(10, 6); // the Hit event reports what armor let through

    const push = { ...config.weapons.mavka!, impulse: 300 };
    const plain = pair(openWorld())[1];
    impulseHit(w, plain, -1, 0, push, 1, 0, 1);
    impulseHit(w, b, -1, 0, push, 1, 0, 1);
    expect([b.speed, b.sideSpeed]).toEqual([plain.speed, plain.sideSpeed]);
  });

  it('speed: top speed, acceleration and turning ×1.35', () => {
    const run = (buffed: boolean) => {
      const w = openWorld();
      const [t] = pair(w);
      if (buffed) applyBuff(t, buffOf('speed'), typeIndex(w, 'speed'));
      const input: TankInput = { ...createInput(), throttle: 1 };
      setInput(t, input);
      stepWorld(w);
      const firstTick = t.speed;
      let top = 0;
      for (let i = 0; i < 90; i++) {
        stepWorld(w);
        top = Math.max(top, t.speed); // peak: the tank may reach a wall later
      }
      setInput(t, { ...createInput(), steer: 1 });
      for (let i = 0; i < 30; i++) stepWorld(w);
      return { firstTick, top, turn: Math.abs(t.angVel) };
    };
    const base = run(false);
    const fast = run(true);
    const hull = config.hulls[HULL]!;
    expect(fast.firstTick / base.firstTick).toBeCloseTo(1.35, 3);
    expect(base.top).toBeCloseTo(hull.maxSpeed, 2);
    expect(fast.top).toBeCloseTo(hull.maxSpeed * 1.35, 2);
    expect(fast.turn / base.turn).toBeCloseTo(1.35, 2);
  });
});

describe('buff drops: timers and pickup', () => {
  it('a buff ends on time; the same one again restarts the timer without doubling; different ones run together', () => {
    const m = quiet();
    const w = m.world;
    const p = m.join('a', { name: 'A' })!;
    const t = p.tank;
    placeUnder(w, 'power', t);
    m.step();
    expect(events(w, EventType.DropPickup)[0]).toMatchObject({ tankId: t.id, sourceId: typeIndex(w, 'power') + 1 });
    expect(t.buffMs[BuffSlot.Damage]).toBe(15_000);
    expect(t.buffMul[BuffSlot.Damage]).toBe(1.5);
    for (let i = 0; i < 225; i++) m.step(); // 7.5 s
    expect(t.buffMs[BuffSlot.Damage]).toBeCloseTo(7500, 6);
    placeUnder(w, 'power', t);
    placeUnder(w, 'speed', t);
    m.step();
    expect(t.buffMs[BuffSlot.Damage]).toBe(15_000);
    expect(t.buffMul[BuffSlot.Damage]).toBe(1.5);
    expect(t.buffMs[BuffSlot.Speed]).toBe(15_000);
    expect(t.buffMul[BuffSlot.Speed]).toBe(1.35);
    let ticks = 0;
    while (t.buffMs[BuffSlot.Damage]! > 0 && ticks < 1000) {
      m.step();
      ticks++;
    }
    expect(ticks).toBe(Math.ceil(15_000 / DT_MS));
    expect(t.buffMul[BuffSlot.Damage]).toBe(1);
    expect(t.buffType[BuffSlot.Damage]).toBe(-1);
    expect(t.buffMs[BuffSlot.Speed]).toBe(0); // picked on the same tick: ends together
    expect(p.stats.buffs).toEqual({ power: 2, speed: 1 });
  });

  it('medkit: +50 % of max HP capped at max, statuses and buffs stay, not taken at full HP', () => {
    const m = quiet(2);
    const w = m.world;
    const t = m.join('a', { name: 'A' })!.tank;
    t.protectMs = 0;
    t.hp = t.maxHp * 0.2;
    t.burnDps = 4;
    t.burnDecay = 0;
    t.slowFactor = 0.5;
    t.slowMs = 5000;
    applyBuff(t, buffOf('armor'), typeIndex(w, 'armor'));
    placeUnder(w, 'medkit', t);
    m.step();
    const ev = events(w, EventType.DropPickup)[0]!;
    expect(t.hp).toBeGreaterThan(t.maxHp * 0.69);
    expect(t.hp).toBeLessThan(t.maxHp * 0.7 + 1e-9);
    expect(ev.value).toBeCloseTo(t.maxHp * 0.5, 6);
    expect(dropFloatText(ev, t.id, w.config)).toBe(`+${Math.round(t.maxHp * 0.5)} HP`);
    expect(t.burnDps).toBeGreaterThan(0);
    expect(t.slowMs).toBeGreaterThan(0);
    expect(t.buffMs[BuffSlot.Armor]).toBeGreaterThan(0);

    t.burnDps = 0;
    t.hp = t.maxHp * 0.8;
    placeUnder(w, 'medkit', t);
    m.step();
    expect(t.hp).toBe(t.maxHp);

    placeUnder(w, 'medkit', t);
    m.step();
    expect(events(w, EventType.DropPickup)).toHaveLength(0);
    expect(w.drops.pool.some((p) => p.phase === DropPhase.Ground && p.type === typeIndex(w, 'medkit'))).toBe(true);
  });

  it('death and respawn clear every buff', () => {
    const w = openWorld();
    const [a, b] = pair(w);
    applyBuff(b, buffOf('power'), typeIndex(w, 'power'));
    applyBuff(b, buffOf('speed'), typeIndex(w, 'speed'));
    damageTank(w, b, b.maxHp * 10, a.id, 'mavka');
    expect(b.alive).toBe(false);
    expect(b.buffMs).toEqual([0, 0, 0]);
    expect(b.buffMul).toEqual([1, 1, 1]);
    applyBuff(a, buffOf('armor'), typeIndex(w, 'armor'));
    respawnTank(w, a);
    expect(a.buffMs).toEqual([0, 0, 0]);
  });
});

describe('buff drops: wire, prediction, stats, HUD', () => {
  it('the snapshot carries buffs; prediction matches the server with a speed buff', () => {
    const m = new Match({ settings: defaultMatchSettings({ mapId: 'sandbox', killLimit: undefined, botsPerTeam: 1 }), seed: 13, drops: true });
    const p = m.join('a', { name: 'A' })!;
    const mirror = createMirrorWorld(createDefaultConfig(), m.welcome(p));
    const pred = new Predictor(mirror, p.tank.id);
    const snap = createSnapshot();
    const w = new ByteWriter();
    const input: TankInput = createInput();
    let exactBuffed = 0;
    let fastest = 0;
    for (let tick = 0; tick < 520; tick++) {
      if (tick === 40) applyBuff(p.tank, buffOf('speed'), typeIndex(m.world, 'speed'));
      if (tick === 41) applyBuff(p.tank, buffOf('armor'), typeIndex(m.world, 'armor'));
      input.throttle = tick % 120 < 90 ? 1 : -1;
      input.steer = tick % 80 < 30 ? 0.7 : 0;
      const frame = pred.step(input);
      m.receiveInput('a', encodeInputPacket(w, [frame], 1, m.world.tick).slice());
      m.step();
      expect(decodeSnapshot(m.snapshotFor(p), m.ids, snap)).toBe(true);
      pred.reconcile(snap);
      const own = snap.tanks.slice(0, snap.tankCount).find((t) => t.id === p.tank.id)!;
      if (tick > 45 && tick < 300) {
        expect(own.buffType[BuffSlot.Armor]).toBe(typeIndex(m.world, 'armor'));
        expect(pred.tank.buffMul[BuffSlot.Armor]).toBe(0.5);
        expect(pred.tank.buffMul[BuffSlot.Speed]).toBe(1.35);
      }
      if (pred.lastCorrection === 0 && p.tank.buffMs[BuffSlot.Speed]! > 0) {
        expect([pred.tank.x, pred.tank.y, pred.tank.angle, pred.tank.speed]).toEqual([p.tank.x, p.tank.y, p.tank.angle, p.tank.speed]);
        expect(pred.tank.buffMs[BuffSlot.Speed]).toBe(p.tank.buffMs[BuffSlot.Speed]);
        exactBuffed++;
      }
      fastest = Math.max(fastest, Math.abs(p.tank.speed));
    }
    expect(exactBuffed).toBeGreaterThan(400);
    expect(p.tank.buffMs[BuffSlot.Speed]).toBe(0); // 15 s = 450 ticks from tick 40: ran out
    expect(pred.tank.buffMs[BuffSlot.Speed]).toBe(0);
    expect(fastest).toBeGreaterThan(config.hulls[p.tank.hullId]!.maxSpeed * 1.2);
  });

  it('participant buff counts survive the match record', () => {
    const m = quiet(3, 60_000);
    const p = m.join('a', { name: 'A' })!;
    placeUnder(m.world, 'armor', p.tank);
    m.step();
    p.tank.hp = 1;
    placeUnder(m.world, 'medkit', p.tank);
    m.step();
    placeUnder(m.world, 'crystal', p.tank);
    m.step();
    expect(p.stats.buffs).toEqual({ armor: 1, medkit: 1 });
    expect(p.stats.boxes).toBe(3);
    while (m.state.phase === MatchPhase.Playing) m.step();
    const rec = MatchRecordSchema.safeParse(toMatchRecord('k', 'room', Date.now(), m.result!));
    expect(rec.success).toBe(true);
    if (rec.success) expect(rec.data.result.participants.find((x) => x.name === 'A')!.buffs).toEqual({ armor: 1, medkit: 1 });
  });

  it('HUD items, glow-free when dead, and the «buff over» edge', () => {
    const w = openWorld();
    const [t] = pair(w);
    const items: BuffHudItem[] = [];
    applyBuff(t, buffOf('speed'), typeIndex(w, 'speed'));
    applyBuff(t, buffOf('power'), typeIndex(w, 'power'));
    t.buffMs[BuffSlot.Speed] = 3600;
    expect(buffHudItems(w.config, t, items)).toBe(2);
    expect(items[0]).toMatchObject({ id: 'power', symbol: 'power', sec: 15, frac: 1 });
    expect(items[1]).toMatchObject({ id: 'speed', symbol: 'speed', sec: 4, frac: 0.24 });
    const prev = [0, 0, 0];
    expect(endedBuffs(prev, t)).toBe(0);
    t.buffMs[BuffSlot.Speed] = 0;
    expect(endedBuffs(prev, t)).toBe(1 << BuffSlot.Speed);
    t.alive = false;
    expect(endedBuffs(prev, t)).toBe(0); // dying is silent
    expect(buffHudItems(w.config, t, items)).toBe(0);
  });
});
