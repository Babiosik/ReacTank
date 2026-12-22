import { describe, expect, it } from 'vitest';
import {
  addTank,
  applyConfig,
  burstDps,
  createDefaultConfig,
  createWorld,
  diffConfigs,
  dpsByRange,
  GameConfigSchema,
  hullBalance,
  isTtkOutlier,
  parseGameConfig,
  parseMap,
  PLAYABLE_HULLS,
  shotsToKill,
  STEP_MS,
  sustainedDps,
  timeToKill,
  ttkMatrix,
  type GameConfig,
} from '../src';

function mutate(fn: (c: GameConfig) => void): unknown {
  const c = createDefaultConfig();
  fn(c);
  return JSON.parse(JSON.stringify(c));
}

function errorsOf(input: unknown): string[] {
  const r = parseGameConfig(input);
  return r.ok ? [] : r.errors;
}

describe('config schema', () => {
  it('accepts the built-in config and survives a JSON round trip (DB / wire)', () => {
    const c = createDefaultConfig();
    expect(GameConfigSchema.safeParse(c).success).toBe(true);
    const r = parseGameConfig(JSON.parse(JSON.stringify(c)));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.config).toEqual(c);
  });

  it.each([
    ['negative damage', (c: GameConfig) => (c.weapons.kotyhoroshko!.onHit = [{ damage: -5 }]), 'weapons.kotyhoroshko.onHit'],
    ['too many bounces', (c: GameConfig) => (c.weapons.blud!.bounces = 11), 'weapons.blud.bounces'],
    ['yaw auto-aim beyond 45°', (c: GameConfig) => (c.weapons.vii!.autoAimYaw = 1), 'weapons.vii.autoAimYaw'],
    ['pitch auto-aim beyond 90°', (c: GameConfig) => (c.weapons.vii!.autoAimPitchDown = 2), 'weapons.vii.autoAimPitchDown'],
    ['projectile without speed', (c: GameConfig) => delete c.weapons.kotyhoroshko!.projectileSpeed, 'weapons.kotyhoroshko.projectileSpeed'],
    ['cone without angle', (c: GameConfig) => delete c.weapons.karachun!.coneAngle, 'weapons.karachun.coneAngle'],
    ['cannon with no reload', (c: GameConfig) => (c.weapons.perun!.reloadMs = 0), 'weapons.perun.reloadMs'],
    ['slow factor above 1', (c: GameConfig) => (c.weapons.karachun!.onHit = [{ slow: 1.5, ms: 500 }]), 'weapons.karachun.onHit'],
    ['zero HP hull', (c: GameConfig) => (c.hulls.vovkulaka!.maxHp = 0), 'hulls.vovkulaka.maxHp'],
    ['fractional HP', (c: GameConfig) => (c.hulls.vovkulaka!.maxHp = 10.5), 'hulls.vovkulaka.maxHp'],
    ['bot reaction below zero', (c: GameConfig) => (c.botSkill.params.reactionMs.novice = -1), 'botSkill.params.reactionMs.novice'],
    ['bot reset above 1', (c: GameConfig) => (c.botSkill.resetFraction = 2), 'botSkill.resetFraction'],
    ['bot feature after the last rank', (c: GameConfig) => (c.progression.ranks = c.progression.ranks.slice(0, 20)), 'botSkill.features.grouping'],
    ['unknown field', (c: GameConfig) => ((c.weapons.kotyhoroshko as Record<string, unknown>).armor = 3), 'weapons.kotyhoroshko'],
    ['id differs from its key', (c: GameConfig) => (c.hulls.vovkulaka!.id = 'lite'), 'hulls.vovkulaka.id'],
  ])('rejects %s', (_label, fn, path) => {
    const errors = errorsOf(mutate(fn));
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.some((e) => e.startsWith(path))).toBe(true);
  });

  it('ids are fixed: no new, missing or reordered entries', () => {
    const extra = mutate((c) => (c.weapons.laser = { ...c.weapons.kotyhoroshko!, id: 'laser' }));
    expect(errorsOf(extra)[0]).toMatch(/^weapons: unknown turret ids \[laser\]/);
    const c = createDefaultConfig();
    const [first, ...rest] = Object.keys(c.hulls);
    const reordered = { ...c, hulls: Object.fromEntries([...rest, first!].map((k) => [k, c.hulls[k]!])) };
    expect(errorsOf(reordered)[0]).toMatch(/^hulls:/);
  });
});

describe('applyConfig (hot reload)', () => {
  it('keeps the HP ratio, follows the new hull shape and resets weapon state', () => {
    const map = parseMap(['#######', '#.....#', '#.....#', '#######'], 4);
    const world = createWorld(createDefaultConfig(), map, 1);
    const t = addTank(world, { team: 0, hullId: 'vovkulaka', weaponId: 'karachun', spawn: { x: 10, y: 6, angle: 0 } });
    t.hp = 70; // half of 140
    t.energy = 10;
    t.overheated = true;
    const next = createDefaultConfig();
    next.hulls.vovkulaka!.maxHp = 200;
    next.hulls.vovkulaka!.length = 4;
    applyConfig(world, next);
    expect(world.config).toBe(next);
    expect([t.maxHp, t.hp]).toEqual([200, 100]);
    expect(t.halfLength).toBe(2);
    expect(t.energy).toBe(next.weapons.karachun!.energyMax);
    expect(t.overheated).toBe(false);
  });
});

describe('balance analytics', () => {
  const c = createDefaultConfig();
  const w = c.weapons;

  it('burst DPS of discrete weapons = damage per hit / shot cycle', () => {
    expect(burstDps(w.kotyhoroshko!)).toBeCloseTo(30, 6);
    expect(burstDps(w.didky!)).toBeCloseTo(9 / 0.255, 6);
    // Vii: the charge is part of every cycle.
    expect(burstDps(w.vii!)).toBeCloseTo(80 / (2.667 + 0.855), 6);
  });

  it('continuous weapons: contact DPS plus capped afterburn; energy limits the sustained rate', () => {
    expect(burstDps(w.karachun!)).toBe(30);
    expect(burstDps(w.zmii!)).toBe(22 + 20);
    // Karachun: 4 s on a full tank, then ~1 s bursts every ~2.25 s => well below the burst rate.
    const s = sustainedDps(w.karachun!);
    expect(s).toBeGreaterThan(13);
    expect(s).toBeLessThan(16);
    // A discrete weapon sustains its burst rate (within a fraction of a shot over the window).
    expect(sustainedDps(w.kotyhoroshko!)).toBeCloseTo(30, 0);
  });

  it('time to kill follows the shot timing', () => {
    // Kotyhoroshko vs 200 HP: 7 shots, 1 s apart, the first at 0 s => 6 s (+ one tick of float rounding).
    expect(shotsToKill(w.kotyhoroshko!, 200)).toBe(7);
    const kotyhoroshko = timeToKill(w.kotyhoroshko!, 200);
    expect(kotyhoroshko).toBeGreaterThanOrEqual(6);
    expect(kotyhoroshko).toBeLessThanOrEqual(6 + STEP_MS / 1000 + 1e-9);
    // Vii vs 140 HP: two shots, each after a 855 ms charge, 2667 ms reload between them.
    const vii = timeToKill(w.vii!, 140);
    expect(vii).toBeGreaterThan(0.855 + 2.667 + 0.855 - 0.1);
    expect(vii).toBeLessThan(0.855 + 2.667 + 0.855 + 0.1);
    // A weapon without damage never kills.
    expect(timeToKill({ ...w.mavka!, onHit: [{ heal: 40 }] }, 100)).toBe(Infinity);
  });

  it('TTK matrix: turrets x hulls, skew relative to each hull column', () => {
    const m = ttkMatrix(c, PLAYABLE_HULLS);
    expect(m.weapons).toEqual(Object.keys(c.weapons));
    expect(m.hulls).toEqual([...PLAYABLE_HULLS]);
    expect(m.seconds).toHaveLength(m.weapons.length);
    // columns ordered by HP: every turret needs longer against a tougher hull
    const byHp = m.hullHp.map((hp, j) => [hp, j] as const).sort((a, b) => a[0] - b[0]);
    for (const row of m.seconds) for (let k = 1; k < byHp.length; k++) expect(row[byHp[k]![1]]).toBeGreaterThanOrEqual(row[byHp[k - 1]![1]]!);
    expect(isTtkOutlier(1)).toBe(false);
    expect(isTtkOutlier(1.6)).toBe(true);
    expect(isTtkOutlier(0.6)).toBe(true);
    // Doubling one turret's damage makes it an outlier.
    const buffed = createDefaultConfig();
    buffed.weapons.kotyhoroshko!.onHit = [{ damage: 90 }];
    const b = ttkMatrix(buffed, PLAYABLE_HULLS);
    const i = b.weapons.indexOf('kotyhoroshko');
    expect(b.skew[i]!.every((s) => isTtkOutlier(s))).toBe(true);
  });

  it('hull balance (stage 10b): no hull is an outlier or dominated, at M0 and fully modded', () => {
    for (const hullLevel of [0, 3]) {
      const rows = hullBalance(c, PLAYABLE_HULLS, { weaponLevel: hullLevel, hullLevel });
      expect(rows.map((r) => r.id)).toEqual([...PLAYABLE_HULLS]);
      for (const r of rows) {
        expect(isTtkOutlier(r.index, 1.25), `${r.id} index ${r.index.toFixed(2)}`).toBe(false);
        expect(r.dominatedBy, r.id).toBeNull();
      }
    }
  });

  it('DPS by range drops to zero beyond each weapon reach', () => {
    const pts = dpsByRange(c, 5);
    expect(pts[0]!.karachun).toBeGreaterThan(0);
    const far = pts.find((p) => p.distance > 20)!;
    expect(far.karachun).toBe(0);
    expect(far.vii).toBeGreaterThan(0);
  });
});

describe('diffConfigs', () => {
  it('lists changed, added and removed fields; onHit compares as a whole', () => {
    const a = createDefaultConfig();
    const b = createDefaultConfig();
    expect(diffConfigs(a, b)).toEqual([]);
    b.weapons.kotyhoroshko!.reloadMs = 900;
    b.weapons.kotyhoroshko!.onHit = [{ damage: 35 }];
    delete b.weapons.vii!.autoAimYaw;
    b.hulls.velet!.maxHp = 400;
    expect(diffConfigs(a, b)).toEqual([
      { path: 'hulls.velet.maxHp', before: a.hulls.velet!.maxHp, after: 400 },
      { path: 'weapons.kotyhoroshko.reloadMs', before: 1000, after: 900 },
      { path: 'weapons.kotyhoroshko.onHit', before: [{ damage: 30 }], after: [{ damage: 35 }] },
      { path: 'weapons.vii.autoAimYaw', before: a.weapons.vii!.autoAimYaw, after: undefined },
    ]);
  });
});
