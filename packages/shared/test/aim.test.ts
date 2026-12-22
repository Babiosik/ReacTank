import { describe, expect, it } from 'vitest';
import {
  addTank,
  aimShot,
  createAimPoint,
  createRayHit,
  createDefaultConfig,
  createInput,
  createShotAim,
  createWorld,
  EventType,
  parseMap,
  predictAim,
  setInput,
  stepWorld,
  TEAM_DUMMY,
  TEAM_BLUE,
  terrainLineClear,
  TICK_RATE,
  type GameConfig,
  type TankState,
  type World,
} from '../src';

const DEG = Math.PI / 180;

function world(rows: readonly string[], cellSize = 4, cfg: GameConfig = createDefaultConfig()): World {
  return createWorld(cfg, parseMap(rows, cellSize), 1);
}

function shooterAt(w: World, weaponId: string, x: number, y: number, angle: number): TankState {
  return addTank(w, { team: TEAM_BLUE, hullId: 'kharakternyk', weaponId, spawn: { x, y, angle } });
}

function dummyAt(w: World, x: number, y: number, angle = 0, hullId = 'dummy'): TankState {
  return addTank(w, { team: TEAM_DUMMY, hullId, weaponId: 'kotyhoroshko', spawn: { x, y, angle } });
}

/** One trigger pull (a charged weapon is held until it fires), then lets the shot fly. Returns events seen. */
function shoot(w: World, t: TankState, seconds = 3): { type: number; x: number; y: number; z: number }[] {
  const seen: { type: number; x: number; y: number; z: number }[] = [];
  for (let i = 0; i < seconds * TICK_RATE; i++) {
    setInput(t, { ...createInput(), fire: i === 0 });
    stepWorld(w);
    for (let k = 0; k < w.eventCount; k++) {
      const e = w.events[k]!;
      seen.push({ type: e.type, x: e.x, y: e.y, z: e.z });
    }
  }
  return seen;
}

// ------------------------------------------------------------------ blud

// 16x10 cells of 4 m: plateau in columns 1-3 (x 4..16), a low wall in column 7 (x 28..32, y 16..28).
const BLUD = [
  '################',
  '#^^^...........#',
  '#^^^...........#',
  '#^^^...........#',
  '#^^^...#.......#',
  '#^^^...#.......#',
  '#^^^...#.......#',
  '#^^^...........#',
  '#^^^...........#',
  '################',
];

describe('blud: terrain-hugging shells', () => {
  it('from the plateau: hits a lowland target reachable only via a bounce', () => {
    const w = world(BLUD);
    // Fires north-east off the plateau, bounces off the north wall at x ~ 26, comes down onto (40, 18).
    const s = shooterAt(w, 'blud', 10, 20, -Math.PI / 4);
    const d = dummyAt(w, 40, 18);
    const events = shoot(w, s);
    expect(events.some((e) => e.type === EventType.Bounce)).toBe(true);
    expect(d.hp).toBe(d.maxHp - 18);
  });

  it('the same shot with the old fixed-height flight sails over the target', () => {
    const cfg = createDefaultConfig();
    delete cfg.weapons.blud!.groundHug;
    const w = world(BLUD, 4, cfg);
    const s = shooterAt(w, 'blud', 10, 20, -Math.PI / 4);
    const d = dummyAt(w, 40, 18);
    shoot(w, s);
    expect(d.hp).toBe(d.maxHp);
  });

  it('from the lowland: hits a target behind a wall via a bounce', () => {
    const w = world(BLUD);
    const s = shooterAt(w, 'blud', 22, 20, -Math.PI / 4);
    const d = dummyAt(w, 52, 18);
    const events = shoot(w, s);
    expect(events.some((e) => e.type === EventType.Bounce)).toBe(true);
    expect(d.hp).toBe(d.maxHp - 18);
  });

  it('fired off the plateau, does not fly over a low lowland wall: it bounces off it', () => {
    const w = world(BLUD);
    const s = shooterAt(w, 'blud', 10, 20, 0);
    const behind = dummyAt(w, 44, 20);
    const events = shoot(w, s);
    const first = events.find((e) => e.type === EventType.Bounce)!;
    expect(first).toBeDefined();
    expect(first.x).toBeCloseTo(28, 1); // the wall's west face
    expect(first.z).toBeCloseTo(1.2, 5); // hugging height over the lowland
    expect(behind.hp).toBe(behind.maxHp);
  });

  it('climbs a ramp onto the plateau and hits a tank up there', () => {
    // Ramp rising east in columns 4-5 of rows 3-4; plateau from x = 24.
    const STEP = [
      '############',
      '#.....^^^^^#',
      '#.....^^^^^#',
      '#...RR^^^^^#',
      '#...RR^^^^^#',
      '#.....^^^^^#',
      '#.....^^^^^#',
      '############',
    ];
    const w = world(STEP);
    // Facing east up the ramp's middle; auto-aim off, so the shell hugs from the start.
    const s = shooterAt(w, 'blud', 8, 16, 0);
    const d = dummyAt(w, 36, 16);
    w.config.weapons.blud!.autoAimYaw = 0;
    w.config.weapons.blud!.autoAimPitch = 0;
    w.config.weapons.blud!.autoAimPitchDown = 0;
    shoot(w, s);
    expect(d.z).toBeCloseTo(2);
    expect(d.hp).toBe(d.maxHp - 18);
  });
});

// --------------------------------------------------------------- fast shells

/** Open rows of `w` x `h` cells with a border wall; `extra(cx, cy)` may return '#'. */
function rows(wc: number, hc: number, extra?: (cx: number, cy: number) => string | undefined): string[] {
  const out: string[] = [];
  for (let y = 0; y < hc; y++) {
    let r = '';
    for (let x = 0; x < wc; x++) r += x === 0 || y === 0 || x === wc - 1 || y === hc - 1 ? '#' : (extra?.(x, y) ?? '.');
    out.push(r);
  }
  return out;
}

describe('fast shells (Kotyhoroshko 500 m/s, ~17 m per tick)', () => {
  it('hits point-blank', () => {
    const w = world(rows(16, 8));
    const s = shooterAt(w, 'kotyhoroshko', 10, 16, 0);
    const d = dummyAt(w, 14.2, 16); // boxes 0.2 m apart, closer than the muzzle
    shoot(w, s, 1);
    expect(d.hp).toBe(d.maxHp - 30);
  });

  it('hits at max range and not beyond', () => {
    const reach = 90 + 2.5;
    const hitW = world(rows(30, 6));
    const s1 = shooterAt(hitW, 'kotyhoroshko', 6, 12, 0);
    const near = dummyAt(hitW, 6 + reach + 1.5, 12); // front face 0.5 m inside the reach
    shoot(hitW, s1, 1);
    expect(near.hp).toBe(near.maxHp - 30);

    const missW = world(rows(30, 6));
    const s2 = shooterAt(missW, 'kotyhoroshko', 6, 12, 0);
    const far = dummyAt(missW, 6 + reach + 2.5, 12); // front face 0.5 m beyond
    shoot(missW, s2, 1);
    expect(far.hp).toBe(far.maxHp);
  });

  it('does not tunnel through a thin target or a 1 m wall', () => {
    // 1 m cells: a 1 m thick wall at x = 40..41.
    const thin = rows(80, 24, (cx, cy) => (cx === 40 && cy >= 4 && cy <= 19 ? '#' : undefined));
    const w = world(thin, 1);
    const s = shooterAt(w, 'kotyhoroshko', 6, 12, 0);
    const behind = dummyAt(w, 60, 12);
    const events = shoot(w, s, 1);
    expect(behind.hp).toBe(behind.maxHp);
    const boom = events.find((e) => e.type === EventType.Explode)!;
    expect(boom.x).toBeCloseTo(40, 2);

    // A light hull broadside: 2.58 m thick along the shot, far less than a tick's travel.
    const w2 = world(rows(80, 24), 1);
    const s2 = shooterAt(w2, 'kotyhoroshko', 6, 12, 0);
    const light = dummyAt(w2, 47, 12, Math.PI / 2, 'vovkulaka');
    shoot(w2, s2, 1);
    expect(light.hp).toBe(light.maxHp - 30);
  });

  it('bots lead fast shells only by the flight time (no over-leading), and hit a moving tank', () => {
    const cfg = createDefaultConfig();
    cfg.weapons.kotyhoroshko!.autoAimYaw = 0; // judge the lead alone
    const w = world(rows(20, 16), 4, cfg);
    const s = shooterAt(w, 'kotyhoroshko', 8, 30, 0);
    const target = addTank(w, { team: TEAM_DUMMY, hullId: 'vovkulaka', weaponId: 'kotyhoroshko', spawn: { x: 58, y: 10, angle: Math.PI / 2 } });
    // Get the target up to full speed across the line of fire.
    for (let i = 0; i < 2 * TICK_RATE; i++) {
      setInput(target, { ...createInput(), throttle: 1 });
      stepWorld(w);
    }
    const aim = predictAim(s, target, w.config.weapons.kotyhoroshko!, createAimPoint());
    const lead = Math.hypot(aim.x - target.x, aim.y - target.y);
    const flight = 1 / TICK_RATE + (Math.hypot(aim.x - s.x, aim.y - s.y) - 2.5) / 500;
    expect(lead).toBeCloseTo(12 * flight, 1);
    expect(lead).toBeLessThan(2); // vs ~12 m it would take a 44 m/s shell
    s.turretAngle = Math.atan2(aim.y - s.y, aim.x - s.x);
    setInput(s, { ...createInput(), fire: true });
    setInput(target, { ...createInput(), throttle: 1 });
    stepWorld(w);
    for (let i = 0; i < TICK_RATE; i++) {
      setInput(s, createInput());
      setInput(target, { ...createInput(), throttle: 1 });
      stepWorld(w);
    }
    expect(target.hp).toBe(target.maxHp - 30);
  });
});

// ------------------------------------------------------- horizontal auto-aim

describe('horizontal auto-aim (autoAimYaw)', () => {
  const OPEN = rows(16, 8);
  // From (6, 10) facing east, a dummy 40 m away. Its box misses the straight line once it is
  // more than ~1.7 m to the side, i.e. ~2.5 deg: these offsets are pure auto-aim.
  const at = (deg: number) => 10 + 40 * Math.tan(deg * DEG);

  it('pulls a near miss onto the tank (Kotyhoroshko 3 deg)', () => {
    const w = world(OPEN);
    const s = shooterAt(w, 'kotyhoroshko', 6, 10, 0);
    const d = dummyAt(w, 46, at(2.8));
    shoot(w, s, 1);
    expect(d.hp).toBe(d.maxHp - 30);
    expect(s.turretAngle).toBe(0); // the turret did not move
  });

  it('misses outside the angle', () => {
    const w = world(OPEN);
    const s = shooterAt(w, 'kotyhoroshko', 6, 10, 0);
    const d = dummyAt(w, 46, at(3.4));
    shoot(w, s, 1);
    expect(d.hp).toBe(d.maxHp);
  });

  it('without the field the same near miss misses', () => {
    const cfg = createDefaultConfig();
    delete cfg.weapons.kotyhoroshko!.autoAimYaw;
    const w = world(OPEN, 4, cfg);
    const s = shooterAt(w, 'kotyhoroshko', 6, 10, 0);
    const d = dummyAt(w, 46, at(2.8));
    shoot(w, s, 1);
    expect(d.hp).toBe(d.maxHp);
  });

  it('does not lock onto a tank behind a wall', () => {
    // Wall cell (6, 2) = x 24..28, y 8..12 cuts the line to the dummy.
    const w = world(rows(16, 8, (cx, cy) => (cx === 6 && cy === 2 ? '#' : undefined)));
    const s = shooterAt(w, 'kotyhoroshko', 6, 10, 0);
    const d = dummyAt(w, 46, at(2.8));
    const aim = aimShot(w, s, w.config.weapons.kotyhoroshko!, s.x, s.y, s.z + s.muzzleHeight, 0, 92.5, createShotAim());
    expect(aim.yawLock).toBe(false);
    expect(aim.targetId).toBe(-1);
    shoot(w, s, 1);
    expect(d.hp).toBe(d.maxHp);
  });

  it('picks the smallest angular offset, then the nearest', () => {
    const w = world(rows(24, 12));
    const s = shooterAt(w, 'vii', 6, 24, 0);
    const wide = dummyAt(w, 30, 24 + 24 * Math.tan(1.2 * DEG));
    const narrow = dummyAt(w, 80, 24 - 74 * Math.tan(0.5 * DEG));
    const cfg = w.config.weapons.vii!;
    const aim = aimShot(w, s, cfg, s.x, s.y, s.z + s.muzzleHeight, 0, 122.9, createShotAim());
    expect(aim.targetId).toBe(narrow.id);
    // Same angle: the nearer one wins.
    narrow.y = 24 + 74 * Math.tan(1.2 * DEG);
    expect(aimShot(w, s, cfg, s.x, s.y, s.z + s.muzzleHeight, 0, 122.9, createShotAim()).targetId).toBe(wide.id);
  });
});

// --------------------------------------------- vertical auto-aim on the plateau

// 12x8 cells of 4 m: plateau from x = 24; ramp rising east in columns 4-5 of rows 3-4 (y 12..20).
const STEP = [
  '############',
  '#.....^^^^^#',
  '#.....^^^^^#',
  '#...RR^^^^^#',
  '#...RR^^^^^#',
  '#.....^^^^^#',
  '#.....^^^^^#',
  '############',
];

const SHELLS = ['kotyhoroshko', 'perun', 'blud', 'didky', 'vii'];

describe('shooting between the plateau and the lowland', () => {
  for (const weaponId of SHELLS) {
    it(`${weaponId}: from the plateau edge down at tanks 5-20 m away`, () => {
      for (const d of [5, 6, 8, 12, 16, 20]) {
        const w = world(STEP);
        const s = shooterAt(w, weaponId, 26.2, 6, Math.PI); // hull front 0.2 m from the edge
        const t = dummyAt(w, 26.2 - d, 6);
        shoot(w, s, 2);
        expect([d, t.hp < t.maxHp]).toEqual([d, true]);
      }
    });

    it(`${weaponId}: from the lowland up at a tank on the plateau edge, 6-20 m away`, () => {
      for (const d of [6, 8, 12, 16, 20]) {
        const w = world(STEP);
        const t = dummyAt(w, 27, 6);
        const s = shooterAt(w, weaponId, 27 - d, 6, 0);
        shoot(w, s, 2);
        expect([d, t.hp < t.maxHp]).toEqual([d, true]);
      }
    });

    it(`${weaponId}: from the plateau at tanks on the ramp and at its foot`, () => {
      for (const x of [20, 14, 10]) {
        const w = world(STEP);
        const s = shooterAt(w, weaponId, 28, 16, Math.PI);
        const t = dummyAt(w, x, 16);
        shoot(w, s, 2);
        expect([x, t.hp < t.maxHp]).toEqual([x, true]);
      }
    });
  }

  it('the plateau edge does not eat a shot at a half-hidden tank: aims at the part that shows', () => {
    const w = world(STEP);
    // Low tank close under the cliff: its center is hidden by the edge from this far back, its top is not.
    const s = shooterAt(w, 'kotyhoroshko', 32, 6, Math.PI);
    const t = dummyAt(w, 21.5, 6);
    const oz = s.z + s.muzzleHeight;
    expect(terrainLineClear(w.map, s.x, s.y, oz, t.x, t.y, t.z + t.bodyHeight / 2, createRayHit())).toBe(false);
    const aim = aimShot(w, s, w.config.weapons.kotyhoroshko!, s.x, s.y, oz, Math.PI, 92.5, createShotAim());
    expect(aim.targetId).toBe(t.id);
    shoot(w, s, 1);
    expect(t.hp).toBe(t.maxHp - 30);
  });
});
