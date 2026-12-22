import { describe, expect, it } from 'vitest';
import {
  addTank,
  applyConfig,
  ByteWriter,
  canUpgrade,
  createDefaultConfig,
  createInput,
  createMirrorWorld,
  createSnapshot,
  createWorld,
  decodeSnapshot,
  defaultMatchSettings,
  diffConfigs,
  emptyProgress,
  encodeInputPacket,
  HullConfigSchema,
  MAPS,
  Match,
  modState,
  nextMod,
  ownedModLevel,
  parseGameConfig,
  parseMap,
  loadMap,
  Predictor,
  resolveConfig,
  resolveItem,
  tankHull,
  tankWeapon,
  ttkMatrix,
  WeaponConfigSchema,
  withUpgrade,
  type GameConfig,
  type PlayerProgress,
  type TankInput,
} from '../src';

const config = createDefaultConfig();
const MAX_XP = 1e9;
const damageOf = (w: { onHit: readonly object[] }) => (w.onHit.find((e) => 'damage' in e) as { damage: number }).damage;

describe('modification data', () => {
  it('every built-in turret and playable hull has M1..M3 with growing ranks; key stats rise ~8-12% per level', () => {
    for (const w of Object.values(config.weapons)) {
      expect(w.mods).toHaveLength(3);
      const d = [0, 1, 2, 3].map((l) => damageOf(resolveItem(w, l)));
      for (let l = 1; l <= 3; l++) {
        const step = d[l]! / d[l - 1]! - 1;
        expect(step).toBeGreaterThan(0.04);
        expect(step).toBeLessThan(0.13);
        expect(w.mods[l - 1]!.rankRequired).toBeGreaterThanOrEqual(l === 1 ? w.rankRequired : w.mods[l - 2]!.rankRequired);
      }
      // M3 is not a "kills everything": at most about +35% damage
      expect(d[3]! / d[0]!).toBeLessThan(1.36);
    }
    for (const id of ['vovkulaka', 'kharakternyk', 'velet']) {
      const h = config.hulls[id]!;
      expect(h.mods).toHaveLength(3);
      expect(resolveItem(h, 3).maxHp / h.maxHp).toBeCloseTo(1.3, 1);
    }
    expect(config.hulls.dummy!.mods).toEqual([]);
  });

  it('resolved table: 4 entries per item, every (item, level) passes the Zod schema, levels stack', () => {
    const res = resolveConfig(config);
    for (const [id, row] of Object.entries(res.weapons)) {
      expect(row).toHaveLength(4);
      expect(row[0]).toBe(config.weapons[id]);
      for (const w of row) expect(WeaponConfigSchema.safeParse(w).success).toBe(true);
    }
    for (const [id, row] of Object.entries(res.hulls)) {
      expect(row).toHaveLength(4);
      expect(row[0]).toBe(config.hulls[id]);
      for (const h of row) expect(HullConfigSchema.safeParse(h).success).toBe(true);
    }
    // perun@2 = base + M1.set + M2.set
    const c = createDefaultConfig();
    const p = c.weapons.perun!;
    p.mods[0]!.set = { reloadMs: 1400, range: 85 };
    p.mods[1]!.set = { reloadMs: 1300 };
    const r = resolveConfig(c).weapons.perun!;
    expect([r[1]!.reloadMs, r[1]!.range]).toEqual([1400, 85]);
    expect([r[2]!.reloadMs, r[2]!.range]).toEqual([1300, 85]);
    expect(r[2]!.turretTurnRate).toBe(p.turretTurnRate);
    // memoised per config object (one build per load / publish)
    expect(resolveConfig(c)).toBe(resolveConfig(c));
  });

  it('the schema rejects bad mods: rank going down, a resolved level that breaks the item, unknown fields', () => {
    const bad = (f: (c: GameConfig) => void) => {
      const c = createDefaultConfig();
      f(c);
      const r = parseGameConfig(c);
      return r.ok ? [] : r.errors;
    };
    expect(bad(() => undefined)).toEqual([]);
    expect(bad((c) => (c.weapons.vii!.mods[1]!.rankRequired = 1))[0]).toMatch(/weapons\.vii\.mods\.1\.rankRequired/);
    expect(bad((c) => (c.weapons.blud!.mods[0]!.set = { reloadMs: 10 }))[0]).toMatch(/weapons\.blud\.mods\.0\.set\.reloadMs: M1: discrete weapons need reloadMs >= 50/);
    expect(bad((c) => ((c.hulls.vovkulaka!.mods[0]!.set as Record<string, unknown>).length = 9)).length).toBeGreaterThan(0);
    expect(bad((c) => c.weapons.didky!.mods.push({ ...c.weapons.didky!.mods[2]! })).length).toBeGreaterThan(0);
  });

  it('versions saved before 9b get the built-in mods and bot gear; key order does not count as a change', () => {
    const old = JSON.parse(JSON.stringify(createDefaultConfig())) as Record<string, any>;
    for (const w of Object.values(old.weapons) as Record<string, unknown>[]) delete w.mods;
    for (const h of Object.values(old.hulls) as Record<string, unknown>[]) delete h.mods;
    delete old.progression.botGear;
    const r = parseGameConfig(old);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.config.weapons.perun!.mods).toEqual(config.weapons.perun!.mods);
    expect(r.config.progression.botGear).toEqual(config.progression.botGear);
    expect(diffConfigs(config, r.config)).toEqual([]);
  });

  it('the TTK matrix shows how mods move the balance', () => {
    const base = ttkMatrix(config, ['vovkulaka', 'kharakternyk', 'velet']);
    const turretsUp = ttkMatrix(config, ['vovkulaka', 'kharakternyk', 'velet'], { weaponLevel: 3 });
    const hullsUp = ttkMatrix(config, ['vovkulaka', 'kharakternyk', 'velet'], { hullLevel: 3 });
    const both = ttkMatrix(config, ['vovkulaka', 'kharakternyk', 'velet'], { weaponLevel: 3, hullLevel: 3 });
    for (let i = 0; i < base.weapons.length; i++) {
      for (let j = 0; j < 3; j++) {
        expect(turretsUp.seconds[i]![j]!).toBeLessThan(base.seconds[i]![j]!);
        expect(hullsUp.seconds[i]![j]!).toBeGreaterThan(base.seconds[i]![j]!);
        // M3 vs M3 stays close to M0 vs M0 (both sides grow)
        expect(both.seconds[i]![j]! / base.seconds[i]![j]!).toBeGreaterThan(0.75);
        expect(both.seconds[i]![j]! / base.seconds[i]![j]!).toBeLessThan(1.3);
      }
    }
    expect(turretsUp.base).toEqual(base.seconds);
    expect(hullsUp.hullHp[0]).toBe(resolveItem(config.hulls.vovkulaka!, 3).maxHp);
  });
});

describe('sim uses the resolved table', () => {
  const map = () => loadMap(MAPS.arena!);

  it('a tank keeps its levels; the sim reads the ready entry', () => {
    const world = createWorld(config, map(), 1);
    const t = addTank(world, { team: 0, hullId: 'velet', weaponId: 'perun', hullLevel: 2, weaponLevel: 3, spawn: world.map.zones[0][0]! });
    expect([t.hullLevel, t.weaponLevel]).toEqual([2, 3]);
    expect(tankWeapon(world, t)).toBe(resolveConfig(config).weapons.perun![3]);
    expect(t.maxHp).toBe(resolveItem(config.hulls.velet!, 2).maxHp);
    // levels beyond what an item has are clamped
    const d = addTank(world, { team: 0, hullId: 'dummy', weaponId: 'kotyhoroshko', hullLevel: 3, spawn: world.map.zones[0][0]! });
    expect(d.hullLevel).toBe(0);
  });

  it('hot reload rebuilds the table: new mod numbers apply to tanks at their level', () => {
    const world = createWorld(config, map(), 1);
    const t = addTank(world, { team: 0, hullId: 'kharakternyk', weaponId: 'vii', hullLevel: 1, weaponLevel: 2, spawn: world.map.zones[0][0]! });
    const next = createDefaultConfig();
    next.hulls.kharakternyk!.mods[0]!.set = { ...next.hulls.kharakternyk!.mods[0]!.set, maxHp: 260 };
    next.weapons.vii!.mods[1]!.set = { ...next.weapons.vii!.mods[1]!.set, reloadMs: 2000 };
    const r = parseGameConfig(next);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const before = world.res;
    applyConfig(world, r.config);
    expect(world.res).not.toBe(before);
    expect(t.maxHp).toBe(260);
    expect(tankHull(world, t).maxHp).toBe(260);
    expect(tankWeapon(world, t).reloadMs).toBe(2000);
    // an item that lost levels: the tank drops to the top one left
    const fewer = createDefaultConfig();
    fewer.weapons.vii!.mods.length = 1;
    applyConfig(world, fewer);
    expect(t.weaponLevel).toBe(1);
  });
});

describe('buying modifications', () => {
  const rich = (over: Partial<PlayerProgress> = {}): PlayerProgress => ({ ...emptyProgress(), xp: MAX_XP, crystals: 1e6, mods: {}, ...over });

  it('strictly M1 -> M2 -> M3 on owned items, rank and crystals checked', () => {
    let p = rich();
    expect(canUpgrade(config, p, 'weapon', 'kotyhoroshko', 2)).toEqual({ ok: false, reason: 'order' });
    for (let l = 1; l <= 3; l++) {
      const c = canUpgrade(config, p, 'weapon', 'kotyhoroshko', l);
      expect(c).toEqual({ ok: true, level: l, price: config.weapons.kotyhoroshko!.mods[l - 1]!.price });
      if (c.ok) p = withUpgrade(p, 'weapon', 'kotyhoroshko', c.level, c.price);
    }
    expect(ownedModLevel(config, p, 'weapon', 'kotyhoroshko')).toBe(3);
    expect(canUpgrade(config, p, 'weapon', 'kotyhoroshko', 4)).toEqual({ ok: false, reason: 'max' });
    expect(modState(config, p, 'weapon', 'kotyhoroshko')).toBe('max');
    expect(p.crystals).toBe(1e6 - config.weapons.kotyhoroshko!.mods.reduce((s, m) => s + m.price, 0));

    expect(canUpgrade(config, rich(), 'weapon', 'vii', 1)).toEqual({ ok: false, reason: 'unowned' });
    expect(canUpgrade(config, rich({ xp: 0 }), 'weapon', 'kotyhoroshko', 1)).toEqual({ ok: false, reason: 'rank' });
    expect(canUpgrade(config, rich({ crystals: 1 }), 'weapon', 'kotyhoroshko', 1)).toEqual({ ok: false, reason: 'crystals' });
    expect(canUpgrade(config, rich(), 'hull', 'dummy', 1)).toEqual({ ok: false, reason: 'unknown' });
    expect(modState(config, rich({ xp: 0 }), 'weapon', 'kotyhoroshko')).toBe('locked');
    expect(modState(config, rich(), 'weapon', 'vii')).toBe('unowned');
    expect(nextMod(config, 'weapon', 'kotyhoroshko', 0)?.label).toBe('М1');
  });

  it('owned level: bought items only, clamped to what the item has; guests / sandbox ride M0', () => {
    const p = rich({ weapons: [], mods: { 'weapon:vii': 3, 'weapon:kotyhoroshko': 9 } });
    expect(ownedModLevel(config, p, 'weapon', 'vii')).toBe(0); // not owned
    expect(ownedModLevel(config, p, 'weapon', 'kotyhoroshko')).toBe(3);
    expect(ownedModLevel(config, null, 'weapon', 'kotyhoroshko')).toBe(0);
  });

  it('Match puts the owned levels on the tank (queued like a garage change)', () => {
    const m = new Match({ settings: defaultMatchSettings({ mapId: 'sandbox', killLimit: undefined }), seed: 3 });
    const pr = rich({ hulls: ['velet'], mods: { 'hull:velet': 2, 'weapon:kotyhoroshko': 1 } });
    const pl = m.join('a', { hullId: 'velet', weaponId: 'kotyhoroshko', accountId: 1, progress: pr })!;
    expect([pl.tank.hullId, pl.tank.hullLevel, pl.tank.weaponLevel]).toEqual(['velet', 2, 1]);
    expect(m.scoreboard().find((r) => r.tankId === pl.tank.id)).toMatchObject({ hullLevel: 2, weaponLevel: 1 });
    // a new purchase goes into play on the next respawn
    m.setProgress('a', withUpgrade(pr, 'weapon', 'kotyhoroshko', 2, 0));
    expect([pl.tank.nextWeaponId, pl.tank.nextWeaponLevel]).toEqual(['kotyhoroshko', 2]);
  });
});

describe('prediction with modifications', () => {
  it('the client predicts a modded hull exactly like the server', () => {
    const m = new Match({ settings: defaultMatchSettings({ mapId: 'sandbox', killLimit: undefined, botsPerTeam: 1 }), seed: 11 });
    const pr: PlayerProgress = { ...emptyProgress(), xp: MAX_XP, crystals: 0, mods: { 'hull:kharakternyk': 3, 'weapon:kotyhoroshko': 2 } };
    const p = m.join('a', { hullId: 'kharakternyk', weaponId: 'kotyhoroshko', accountId: 1, progress: pr })!;
    expect(p.tank.hullLevel).toBe(3);
    const mirror = createMirrorWorld(createDefaultConfig(), m.welcome(p));
    const pred = new Predictor(mirror, p.tank.id);
    expect(pred.tank.hullLevel).toBe(3);
    const snap = createSnapshot();
    const w = new ByteWriter();
    const input: TankInput = createInput();
    let exact = 0;
    for (let tick = 0; tick < 300; tick++) {
      input.throttle = tick % 120 < 90 ? 1 : -1;
      input.steer = tick % 80 < 30 ? 0.7 : 0;
      const frame = pred.step(input);
      m.receiveInput('a', encodeInputPacket(w, [frame], 1, m.world.tick).slice());
      m.step();
      expect(decodeSnapshot(m.snapshotFor(p), m.ids, snap)).toBe(true);
      const own = snap.tanks.slice(0, snap.tankCount).find((t) => t.id === p.tank.id)!;
      expect([own.hullLevel, own.weaponLevel]).toEqual([3, 2]);
      pred.reconcile(snap);
      if (pred.lastCorrection === 0) {
        expect([pred.tank.x, pred.tank.y, pred.tank.angle, pred.tank.speed]).toEqual([p.tank.x, p.tank.y, p.tank.angle, p.tank.speed]);
        exact++;
      }
    }
    expect(exact).toBeGreaterThan(250);
    // the modded top speed is really in play (medium M3 is faster than M0)
    expect(tankHull(mirror, pred.tank).maxSpeed).toBeGreaterThan(config.hulls.kharakternyk!.maxSpeed);
  });
});
