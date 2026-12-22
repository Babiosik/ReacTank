import { describe, expect, it } from 'vitest';
import {
  addTank,
  aimShot,
  createDefaultConfig,
  createInput,
  createShotAim,
  createWorld,
  EventType,
  groundHeight,
  isWallAt,
  parseMap,
  PLATEAU_HEIGHT,
  resolveImpact,
  setInput,
  stepWorld,
  TICK_RATE,
  type GameConfig,
  type TankInput,
  type TankState,
  type World,
} from '../src';

const CELL = 4;
/** Ramp rising east over x 20..32 across the whole map (no side cliffs), plateau beyond. */
const EAST = ['################', ...Array(5).fill('#....RRR^^^^^^^#'), '################'];

function transpose(rows: string[]): string[] {
  return rows[0]!.split('').map((_, x) => rows.map((r) => r[x]!).join(''));
}
/** The same ramp map facing each direction (the ramp char says where it rises). */
const RAMP_MAPS: Record<string, { rows: string[]; up: number }> = {
  east: { rows: EAST, up: 0 },
  west: { rows: EAST.map((r) => r.split('').reverse().join('').replace(/R/g, 'L')), up: Math.PI },
  south: { rows: transpose(EAST).map((r) => r.replace(/R/g, 'D')), up: Math.PI / 2 },
  north: { rows: transpose(EAST).reverse().map((r) => r.replace(/R/g, 'U')), up: -Math.PI / 2 },
};
const RAMP_SLOPE = PLATEAU_HEIGHT / (3 * CELL);

/** Ramp-local coordinate u (0 = floor start of the map, rising along `up`) -> world point. */
function at(dir: string, u: number, v = 14): { x: number; y: number } {
  if (dir === 'east') return { x: u, y: v };
  if (dir === 'west') return { x: 64 - u, y: v };
  if (dir === 'south') return { x: v, y: u };
  return { x: v, y: 64 - u };
}

function world(rows: readonly string[], cfg: GameConfig = createDefaultConfig()): World {
  return createWorld(cfg, parseMap(rows, CELL), 3);
}

function tank(w: World, x: number, y: number, angle: number, hullId = 'vovkulaka', weaponId = 'kotyhoroshko', team = 0): TankState {
  return addTank(w, { team, hullId, weaponId, spawn: { x, y, angle } });
}

function step(w: World, t: TankState, ticks: number, input: Partial<TankInput> = {}, each?: () => void): void {
  for (let i = 0; i < ticks; i++) {
    setInput(t, { ...createInput(), ...input });
    stepWorld(w);
    each?.();
  }
}

/** A weapon config with auto-aim off, so shots go exactly along the barrel. */
function noAutoAim(cfg = createDefaultConfig()): GameConfig {
  for (const w of Object.values(cfg.weapons)) {
    w.autoAimPitch = 0;
    w.autoAimPitchDown = 0;
    w.autoAimYaw = 0;
  }
  return cfg;
}

describe('ground contact on ramps', () => {
  for (const dir of Object.keys(RAMP_MAPS)) {
    const { rows, up } = RAMP_MAPS[dir]!;
    for (const hullId of ['vovkulaka', 'velet']) {
      it(`${dir} ramp, ${hullId}: grounded the whole way up and down, forward and in reverse`, () => {
        const w = world(rows);
        // forward up, then reverse down
        const s = at(dir, 12, 9);
        const t = tank(w, s.x, s.y, up, hullId);
        const check = () => {
          expect(t.grounded).toBe(true);
          expect(t.vz).toBe(0);
          expect(t.z).toBe(groundHeight(w.map, t.x, t.y));
        };
        step(w, t, TICK_RATE * 6, { throttle: 1 }, check);
        expect(t.z).toBe(PLATEAU_HEIGHT);
        step(w, t, TICK_RATE * 8, { throttle: -1 }, check);
        expect(t.z).toBe(0);
        // facing down the ramp: forward down, reverse up
        const t2 = tank(w, at(dir, 44, 20).x, at(dir, 44, 20).y, up + Math.PI, hullId);
        const check2 = () => {
          expect(t2.grounded).toBe(true);
          expect(t2.vz).toBe(0);
        };
        step(w, t2, TICK_RATE * 6, { throttle: 1 }, check2);
        expect(t2.z).toBe(0);
        step(w, t2, TICK_RATE * 8, { throttle: -1 }, check2);
        expect(t2.z).toBe(PLATEAU_HEIGHT);
      });
    }
  }

  it('still falls off a plateau edge (a ledge is not a ramp)', () => {
    const w = world(['############', ...Array(5).fill('#.....^^^^^#'), '############']);
    const t = tank(w, 32, 14, Math.PI);
    let fell = false;
    let minVz = 0;
    step(w, t, TICK_RATE * 2, { throttle: 1 }, () => {
      if (!t.grounded) fell = true;
      minVz = Math.min(minVz, t.vz);
    });
    expect(fell).toBe(true);
    expect(minVz).toBeLessThan(-1);
    expect(t.grounded).toBe(true);
    expect(t.z).toBe(0);
  });

  it('tilts the hull with the ramp in the sim: pitch facing up / down, roll side-on', () => {
    const w = world(EAST);
    const up = tank(w, 26, 10, 0);
    const down = tank(w, 26, 14, Math.PI);
    const side = tank(w, 26, 18, -Math.PI / 2);
    step(w, up, 20);
    const slope = Math.atan(RAMP_SLOPE);
    expect(up.tiltPitch).toBeCloseTo(slope, 3);
    expect(down.tiltPitch).toBeCloseTo(-slope, 3);
    expect(Math.abs(side.tiltRoll)).toBeCloseTo(slope, 3);
    expect(side.tiltPitch).toBeCloseTo(0, 6);
  });
});

describe('shots follow the real barrel', () => {
  it('on a ramp a plain shot leaves along the tilted barrel (front, back, side)', () => {
    const cfg = noAutoAim();
    cfg.weapons.kotyhoroshko!.projectileSpeed = 20; // still in the air after one tick
    const w = world(EAST, cfg);
    const t = tank(w, 26, 14, 0);
    step(w, t, 20);
    const shotSlope = (turret: number): number => {
      t.turretAngle = turret;
      step(w, t, TICK_RATE * 2); // let the last shot's recoil sway die out
      t.reloadMs = 0;
      step(w, t, 1, { fire: true });
      const p = w.projectiles.find((q) => q.active && q.ownerId === t.id)!;
      p.active = false;
      return p.slope;
    };
    expect(shotSlope(0)).toBeCloseTo(RAMP_SLOPE, 2);
    expect(shotSlope(Math.PI)).toBeCloseTo(-RAMP_SLOPE, 2);
    expect(shotSlope(Math.PI / 2)).toBeCloseTo(0, 2);
  });

  it('the vertical auto-aim window is measured from the barrel, not from the horizon', () => {
    const cfg = createDefaultConfig();
    const weapon = cfg.weapons.kotyhoroshko!;
    weapon.autoAimPitch = 2 * (Math.PI / 180);
    weapon.autoAimPitchDown = 2 * (Math.PI / 180);
    weapon.autoAimYaw = 0;
    const w = world(['##################', ...Array(5).fill('#................#'), '##################'], cfg);
    const shooter = tank(w, 10, 14, 0);
    const target = tank(w, 30, 14, 0, 'kharakternyk', 'kotyhoroshko', 1);
    const aim = createShotAim();
    const oz = shooter.z + shooter.muzzleHeight;
    aimShot(w, shooter, weapon, shooter.x, shooter.y, oz, 0, 80, aim, 0);
    expect(aim.targetId).toBe(target.id);
    // barrel pitched 10° up: a level target is outside its ±2° window
    aimShot(w, shooter, weapon, shooter.x, shooter.y, oz, 0, 80, aim, 0.17);
    expect(aim.targetId).toBe(-1);
    expect(aim.slope).toBeCloseTo(Math.tan(0.17), 9);
  });

  for (const [name, turret, tx, ty] of [
    ['ahead', Math.PI, 10, 14],
    ['behind', 0, 10, 14],
    ['to the side', Math.PI / 2, 26, 22],
  ] as const) {
    it(`a tank on a ramp hits a target on level ground ${name} (auto-aim within the window)`, () => {
      const cfg = createDefaultConfig();
      cfg.weapons.kotyhoroshko!.autoAimYaw = 0;
      const w = world(EAST, cfg);
      // facing down the ramp (west) for "ahead"; facing up (east) with the turret back for "behind"
      const shooter = tank(w, 26, 14, name === 'ahead' ? 0 : name === 'behind' ? Math.PI : 0);
      const target = tank(w, tx, ty, 0, 'kharakternyk', 'kotyhoroshko', 1);
      step(w, shooter, 20);
      shooter.turretAngle = name === 'ahead' ? Math.PI : turret;
      const hp = target.hp;
      step(w, shooter, 15, { fire: true });
      expect(target.hp).toBeLessThan(hp);
    });
  }

  it('a shot during sway leaves along the swaying barrel; after it settles, level', () => {
    const w = world(['##################', ...Array(5).fill('#................#'), '##################'], noAutoAim());
    const t = tank(w, 10, 14, 0);
    t.swayPitch = 0.1;
    t.reloadMs = 0;
    step(w, t, 1, { fire: true });
    const p = w.projectiles.find((q) => q.active)!;
    expect(p.slope).toBeGreaterThan(Math.tan(0.05));
    p.active = false;
    step(w, t, TICK_RATE * 3);
    t.reloadMs = 0;
    step(w, t, 1, { fire: true });
    const q = w.projectiles.find((x) => x.active)!;
    expect(Math.abs(q.slope)).toBeLessThan(2e-3);
  });

  it('Vii takes the barrel direction when the shot goes off, not when the charge starts', () => {
    const w = world(['##################', ...Array(9).fill('#................#'), '##################']);
    const t = tank(w, 30, 20, 0, 'kharakternyk', 'vii');
    let shot = NaN;
    step(w, t, 1, { fire: true });
    expect(t.chargeMs).toBeGreaterThan(0);
    for (let i = 0; i < TICK_RATE * 2 && shot !== shot; i++) {
      setInput(t, { ...createInput(), aimTurret: true, aimAngle: 0.6 });
      stepWorld(w);
      for (let e = 0; e < w.eventCount; e++) if (w.events[e]!.type === EventType.Pierce) shot = w.events[e]!.value;
    }
    expect(shot).toBeCloseTo(t.angle + t.turretAngle, 9);
    expect(Math.abs(shot)).toBeGreaterThan(0.3);
  });
});

describe('pushes, grip and recoil', () => {
  const FLAT = ['####################', ...Array(9).fill('#..................#'), '####################'];

  it('track grip kills sideways sliding quickly', () => {
    const w = world(FLAT);
    const t = tank(w, 40, 20, 0, 'kharakternyk');
    t.sideSpeed = 5;
    step(w, t, TICK_RATE);
    expect(t.sideSpeed).toBe(0);
    expect(t.y - 20).toBeGreaterThan(0.3);
    expect(t.y - 20).toBeLessThan((5 * 5) / (2 * 16) + 0.2);
    expect(t.x).toBeCloseTo(40, 6);
  });

  it('a hit pushes the target along the shot, light more than heavy; recoil pushes the shooter back', () => {
    const cfg = createDefaultConfig();
    cfg.weapons.vii!.chargeMs = 0;
    cfg.weapons.vii!.chargeSound = undefined;
    const run = (hullId: string) => {
      const w = world(FLAT, cfg);
      const shooter = tank(w, 20, 20, 0, 'kharakternyk', 'vii');
      const target = tank(w, 40, 20, Math.PI / 2, hullId, 'kotyhoroshko', 1);
      step(w, shooter, 1, { fire: true });
      step(w, shooter, TICK_RATE);
      return { dx: target.x - 40, dy: target.y - 20, back: shooter.x - 20 };
    };
    const light = run('vovkulaka');
    const heavy = run('velet');
    expect(light.dx).toBeGreaterThan(0.2);
    expect(heavy.dx).toBeGreaterThan(0.05);
    expect(light.dx).toBeGreaterThan(heavy.dx * 1.5);
    expect(Math.abs(light.dy)).toBeLessThan(0.01);
    expect(light.back).toBeLessThan(-0.05);
  });

  it('an explosion pushes radially and weaker toward its edge', () => {
    const w = world(FLAT);
    const src = tank(w, 10, 10, 0);
    const near = tank(w, 42.5, 20, 0, 'kharakternyk', 'kotyhoroshko', 1);
    const far = tank(w, 34, 20, Math.PI / 2, 'kharakternyk', 'kotyhoroshko', 1);
    resolveImpact(w, 39, 20, 0.5, null, src.id, src.team, w.config.weapons.perun!);
    // near is east of the blast (pushed +x = forward), far is west of it (pushed -x = its left)
    expect(near.speed).toBeGreaterThan(0);
    expect(far.sideSpeed).toBeGreaterThan(0); // right of a tank facing +y is -x
    expect(Math.abs(near.speed)).toBeGreaterThan(Math.abs(far.sideSpeed));
    expect(near.swayPitchVel).toBeLessThan(0); // pushed from behind: the nose dips
  });

  it('never pushes a tank through a wall', () => {
    const w = world(FLAT);
    const t = tank(w, 72, 20, -Math.PI / 2, 'vovkulaka');
    t.sideSpeed = 25; // toward +x (the east wall at x = 76)
    step(w, t, TICK_RATE, {}, () => {
      for (const s of [-1, 1]) {
        // facing north: the box's width runs along x
        expect(isWallAt(w.map, t.x + t.halfWidth * 0.99, t.y + s * t.halfLength * 0.99)).toBe(false);
      }
    });
    expect(t.x).toBeLessThan(76 - t.halfWidth + 0.01);
    expect(t.x).toBeGreaterThan(73);
  });
});

describe('suspension sway', () => {
  const FLAT = ['####################', ...Array(9).fill('#..................#'), '####################'];

  it('accelerating squats (nose up), braking dips; the light hull rocks more than the heavy', () => {
    const peak = (hullId: string) => {
      const w = world(FLAT);
      const t = tank(w, 10, 20, 0, hullId);
      let up = 0;
      step(w, t, 10, { throttle: 1 }, () => (up = Math.max(up, t.swayPitch)));
      let down = 0;
      step(w, t, 15, {}, () => (down = Math.min(down, t.swayPitch)));
      return { up, down };
    };
    const light = peak('vovkulaka');
    const heavy = peak('velet');
    expect(light.up).toBeGreaterThan(0.005);
    expect(light.down).toBeLessThan(-0.005);
    expect(light.up).toBeGreaterThan(heavy.up);
  });

  it('settles back to level and never exceeds the limit', () => {
    const w = world(FLAT);
    const t = tank(w, 40, 20, 0, 'vovkulaka');
    t.swayRollVel = 50;
    step(w, t, 1);
    expect(Math.abs(t.swayRoll)).toBeLessThanOrEqual(0.2);
    step(w, t, TICK_RATE * 3);
    expect(Math.abs(t.swayRoll)).toBeLessThan(1e-3);
    expect(Math.abs(t.swayPitch)).toBeLessThan(1e-3);
  });

  it('turning at speed leans the hull outward', () => {
    const w = world(FLAT);
    const t = tank(w, 30, 20, 0, 'vovkulaka');
    step(w, t, 20, { throttle: 1 });
    step(w, t, 8, { throttle: 1, steer: 1 });
    expect(t.swayRoll).toBeLessThan(-0.003); // right turn: left side dips
  });
});
