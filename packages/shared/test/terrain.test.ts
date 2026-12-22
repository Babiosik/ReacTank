import { describe, expect, it } from 'vitest';
import {
  addBot,
  addTank,
  CLIMB_HEIGHT,
  createNavGrid,
  findPath,
  HULLS,
  isWallCell,
  obstacleDistance,
  createBotSystem,
  createDefaultConfig,
  createInput,
  createWorld,
  groundHeight,
  loadMap,
  MAPS,
  parseMap,
  PLATEAU_HEIGHT,
  levelHeight,
  PLAYABLE_HULLS,
  pickSpawn,
  rngPick,
  setInput,
  stepWorld,
  TEAM_RED,
  TEAM_DUMMY,
  TEAM_BLUE,
  TICK_RATE,
  updateBots,
  type BotSystem,
  type TankState,
  type World,
} from '../src';
import { botProfile } from './bot-helpers';

/** Sandbox plateau (level 1, from Отаман's hull) and its steepest ramp (2.25 m over 9 m cells). */
const SANDBOX_PLATEAU_HEIGHT = levelHeight(MAPS.sandbox!.levels[1]!.height, HULLS);
const SANDBOX_RAMP_SLOPE = 0.25;

// 12x8 cells of 4 m: plateau on the right half (x >= 24), a ramp rising east at cells 4-5 of rows 3-4.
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

function world(rows: readonly string[], cfg = createDefaultConfig()): World {
  return createWorld(cfg, parseMap(rows, 4), 3);
}

function drive(w: World, t: TankState, ticks: number, throttle = 1, steer = 0): void {
  for (let i = 0; i < ticks; i++) {
    setInput(t, { ...createInput(), throttle, steer });
    stepWorld(w);
  }
}

describe('height field', () => {
  it('parses plateau and blends ramps between floor and plateau', () => {
    const map = parseMap(STEP, 4);
    expect(groundHeight(map, 10, 10)).toBe(0);
    expect(groundHeight(map, 30, 10)).toBe(PLATEAU_HEIGHT);
    // Ramp spans x 16..24 on rows 3-4 (y 12..20).
    expect(groundHeight(map, 16.01, 14)).toBeCloseTo(0, 1);
    expect(groundHeight(map, 20, 14)).toBeCloseTo(PLATEAU_HEIGHT / 2, 5);
    expect(groundHeight(map, 23.99, 14)).toBeCloseTo(PLATEAU_HEIGHT, 1);
  });

  it('a cliff blocks driving up, but a tank can climb the ramp', () => {
    const w = world(STEP);
    const blocked = addTank(w, { team: 0, hullId: 'kharakternyk', weaponId: 'kotyhoroshko', spawn: { x: 10, y: 6, angle: 0 } });
    const climber = addTank(w, { team: 0, hullId: 'kharakternyk', weaponId: 'kotyhoroshko', spawn: { x: 8, y: 16, angle: 0 } });
    for (let i = 0; i < 4 * TICK_RATE; i++) {
      setInput(blocked, { ...createInput(), throttle: 1 });
      setInput(climber, { ...createInput(), throttle: 1 });
      stepWorld(w);
    }
    expect(blocked.z).toBe(0);
    expect(blocked.x).toBeLessThanOrEqual(24 - blocked.halfLength + 1e-6);
    expect(climber.z).toBeCloseTo(PLATEAU_HEIGHT);
    expect(climber.x).toBeGreaterThan(26);
  });

  it('drives off a ledge and falls', () => {
    const w = world(STEP);
    const t = addTank(w, { team: 0, hullId: 'kharakternyk', weaponId: 'kotyhoroshko', spawn: { x: 30, y: 6, angle: Math.PI } });
    expect(t.z).toBe(PLATEAU_HEIGHT);
    let airborne = false;
    for (let i = 0; i < 3 * TICK_RATE; i++) {
      setInput(t, { ...createInput(), throttle: 1 });
      stepWorld(w);
      if (t.z > 0.05 && t.z < PLATEAU_HEIGHT - 0.05) airborne = true;
    }
    expect(airborne).toBe(true);
    expect(t.z).toBe(0);
    expect(t.x).toBeLessThan(22);
  });
});

describe('box colliders', () => {
  it('keeps the box (not a circle) out of walls: sideways = half width', () => {
    const rows = ['########', '#......#', '#......#', '#......#', '########'];
    const w = world(rows);
    // Facing +x, pushed down into the bottom wall (y = 16) by steering into it.
    const t = addTank(w, { team: 0, hullId: 'kharakternyk', weaponId: 'kotyhoroshko', spawn: { x: 12, y: 13, angle: 0 } });
    t.y = 15; // overlapping the wall
    stepWorld(w);
    expect(t.y).toBeCloseTo(16 - t.halfWidth, 5);
  });

  it('hits the long end of a hull that a circle would miss', () => {
    const rows = ['############', '#..........#', '#..........#', '#..........#', '#..........#', '############'];
    const w = world(rows);
    const shooter = addTank(w, { team: TEAM_BLUE, hullId: 'kharakternyk', weaponId: 'kotyhoroshko', spawn: { x: 6, y: 9.95, angle: 0 } });
    // Dummy turned along y; its box reaches 2 m along y, beyond its 1.75 m radius.
    const dummy = addTank(w, { team: TEAM_DUMMY, hullId: 'dummy', weaponId: 'kotyhoroshko', spawn: { x: 30, y: 12, angle: Math.PI / 2 } });
    setInput(shooter, { ...createInput(), fire: true });
    stepWorld(w);
    setInput(shooter, createInput());
    for (let i = 0; i < TICK_RATE; i++) stepWorld(w);
    expect(dummy.hp).toBeLessThan(dummy.maxHp);
  });

  it('tanks on different levels do not push each other', () => {
    const w = world(STEP);
    const top = addTank(w, { team: 0, hullId: 'kharakternyk', weaponId: 'kotyhoroshko', spawn: { x: 26, y: 6, angle: 0 } });
    const below = addTank(w, { team: 0, hullId: 'kharakternyk', weaponId: 'kotyhoroshko', spawn: { x: 22.5, y: 6, angle: 0 } });
    stepWorld(w);
    expect(top.x).toBeCloseTo(26);
    expect(below.z).toBe(0);
  });
});

describe('vertical auto-aim', () => {
  function shootDown(pitchDeg: number): TankState {
    const cfg = createDefaultConfig();
    cfg.weapons.kotyhoroshko!.autoAimPitch = (pitchDeg * Math.PI) / 180;
    cfg.weapons.kotyhoroshko!.autoAimPitchDown = (pitchDeg * Math.PI) / 180;
    const w = world(STEP, cfg);
    // On the plateau edge facing west, target below 14 m away.
    const shooter = addTank(w, { team: TEAM_BLUE, hullId: 'kharakternyk', weaponId: 'kotyhoroshko', spawn: { x: 27, y: 6, angle: Math.PI } });
    const dummy = addTank(w, { team: TEAM_DUMMY, hullId: 'dummy', weaponId: 'kotyhoroshko', spawn: { x: 12, y: 6, angle: 0 } });
    setInput(shooter, { ...createInput(), fire: true });
    stepWorld(w);
    setInput(shooter, createInput());
    for (let i = 0; i < TICK_RATE; i++) stepWorld(w);
    return dummy;
  }

  it('pitches shots down at a target below the plateau', () => {
    const d = shootDown(12);
    expect(d.hp).toBeLessThan(d.maxHp);
  });

  it('without auto-aim the level shot flies over it', () => {
    const d = shootDown(0);
    expect(d.hp).toBe(d.maxHp);
  });

  it('a wall between low tanks stops a charged Vii shot', () => {
    const rows = ['##########', '#........#', '#..#..^^^#', '#........#', '##########'];
    const w = world(rows);
    const low = addTank(w, { team: TEAM_BLUE, hullId: 'kharakternyk', weaponId: 'vii', spawn: { x: 6, y: 10, angle: 0 } });
    const target = addTank(w, { team: TEAM_DUMMY, hullId: 'dummy', weaponId: 'kotyhoroshko', spawn: { x: 20, y: 10, angle: 0 } });
    setInput(low, { ...createInput(), fire: true });
    for (let i = 0; i < 2 * TICK_RATE; i++) {
      stepWorld(w);
      setInput(low, createInput());
    }
    expect(target.hp).toBe(target.maxHp);
  });
});

// ---------------------------------------------------------------- sandbox

function sandboxMatch(seed: number, profileId = 'normal') {
  const def = MAPS.sandbox!;
  const w = createWorld(createDefaultConfig(), loadMap(def), seed);
  const sys: BotSystem = createBotSystem(w);
  const weaponIds = Object.keys(w.config.weapons);
  const profile = botProfile(w.config, profileId);
  const spawn = (team: number) => {
    const s = { x: 0, y: 0, angle: 0 };
    pickSpawn(w, team, 3, null, s);
    const t = addTank(w, { team, hullId: rngPick(w.rng, PLAYABLE_HULLS), weaponId: rngPick(w.rng, weaponIds), spawn: s });
    addBot(sys, t, profile);
  };
  // A full 5v5 of bots.
  for (let i = 0; i < 5; i++) spawn(TEAM_BLUE);
  for (let i = 0; i < 5; i++) spawn(TEAM_RED);
  return { w, sys };
}

describe('sandbox 5v5', () => {
  it('has mirrored spawn zones by opposite walls, roomy enough for 5 tanks', () => {
    const map = loadMap(MAPS.sandbox!);
    expect(map.zones[0].length).toBe(map.zones[1].length);
    expect(map.zones[0].length).toBeGreaterThanOrEqual(10);
    for (const s of map.zones[0]) expect(s.x).toBeLessThan(16);
    for (const s of map.zones[1]) expect(s.x).toBeGreaterThan(map.width * map.cellSize - 16);
    // point-symmetric zones (180°)
    const size = map.width * map.cellSize;
    const key = (x: number, y: number) => `${x.toFixed(1)},${y.toFixed(1)}`;
    const red = new Set(map.zones[1].map((s) => key(s.x, s.y)));
    for (const s of map.zones[0]) expect(red.has(key(size - s.x, size - s.y))).toBe(true);
    expect(groundHeight(map, size / 2, size / 2)).toBeCloseTo(SANDBOX_PLATEAU_HEIGHT, 5);
  });

  it('the plateau is Отаман hull + half turret high; ramps are the only way up, no steeper than 8.1 ramps', () => {
    const map = loadMap(MAPS.sandbox!);
    const o = HULLS.otaman!;
    expect(SANDBOX_PLATEAU_HEIGHT).toBeCloseTo(o.turretMountHeight + (o.height - o.turretMountHeight) / 2, 6);
    expect(map.maxRampSlope).toBeLessThanOrEqual(SANDBOX_RAMP_SLOPE + 1e-6);
    // ~15 Тур lengths across
    expect(map.width * map.cellSize / HULLS.tur!.length).toBeCloseTo(15, 0);
    let ramps = 0;
    for (let cy = 0; cy < map.height; cy++) {
      for (let cx = 0; cx < map.width; cx++) {
        const i = cy * map.width + cx;
        if (map.rampDir[i]) ramps++;
        if (isWallCell(map, cx, cy) || map.rampDir[i] || map.heights[i]! < SANDBOX_PLATEAU_HEIGHT - 1e-6) continue;
        // every flat plateau cell next to flat lowland is a cliff nobody can climb
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const j = (cy + dy) * map.width + cx + dx;
          if (isWallCell(map, cx + dx, cy + dy) || map.rampDir[j]) continue;
          if (map.heights[j]! < SANDBOX_PLATEAU_HEIGHT) expect(SANDBOX_PLATEAU_HEIGHT - map.heights[j]!).toBeGreaterThan(CLIMB_HEIGHT);
        }
      }
    }
    expect(ramps).toBeGreaterThan(0);
  });

  it('nav: up only by the ramps, down off any cliff edge', () => {
    const map = loadMap(MAPS.sandbox!);
    const nav = createNavGrid(map);
    const size = map.width * map.cellSize;
    const r = HULLS.tur!.width / 2 + 0.5;
    const out = new Float32Array(1024);
    const walk = (sx: number, sy: number, gx: number, gy: number) => {
      const n = findPath(nav, sx, sy, gx, gy, r, out);
      expect(n).toBeGreaterThan(0);
      let len = 0;
      let px = sx;
      let py = sy;
      for (let k = 0; k < n; k++) {
        const x = out[k * 2]!;
        const y = out[k * 2 + 1]!;
        const d = Math.hypot(x - px, y - py);
        for (let s = 0; s <= d; s += 0.25) {
          const qx = px + ((x - px) * s) / d;
          const qy = py + ((y - py) * s) / d;
          const z = groundHeight(map, qx, qy);
          // any height in between happens only on a ramp
          if (z > 0.05 && z < SANDBOX_PLATEAU_HEIGHT - 0.05) {
            expect(map.rampDir[Math.floor(qy / map.cellSize) * map.width + Math.floor(qx / map.cellSize)]).not.toBe(0);
          }
        }
        len += d;
        px = x;
        py = y;
      }
      return len;
    };
    const blue = map.zones[0][0]!;
    walk(blue.x, blue.y, size / 2, size / 2 - 6);
    // plateau edge west of the center, north of the west ramp -> straight down to the lowland
    const y = size / 2 - 10;
    let edge = 1; // past the outer wall
    while (groundHeight(map, edge + 0.5, y) < SANDBOX_PLATEAU_HEIGHT - 0.01) edge++;
    expect(walk(edge + 3, y, edge - 6, y)).toBeLessThan(13);
  });

  it('spawn zone cells keep the biggest hull clear of walls, houses and cliffs', () => {
    const map = loadMap(MAPS.sandbox!);
    const room = Math.max(...PLAYABLE_HULLS.map((h) => HULLS[h]!.radius)) + 1;
    for (const zone of map.zones) {
      for (const s of zone) expect(obstacleDistance(map, s.x, s.y, groundHeight(map, s.x, s.y), 10)).toBeGreaterThanOrEqual(room);
    }
  });

  it('bots fight, use the plateau, and stay deterministic', () => {
    const a = sandboxMatch(77);
    const b = sandboxMatch(77);
    let kills = 0;
    let onPlateau = 0;
    let jumps = 0;
    const t0 = performance.now();
    for (let i = 0; i < 3000; i++) {
      updateBots(a.sys, a.w);
      stepWorld(a.w);
      for (let k = 0; k < a.w.eventCount; k++) if (a.w.events[k]!.type === 5) kills++;
      for (const t of a.w.tanks) {
        if (t.alive && t.z > SANDBOX_PLATEAU_HEIGHT - 0.1) onPlateau++;
        // falling off the plateau: high above flat lowland
        if (t.alive && t.z > 1 && groundHeight(a.w.map, t.x, t.y) === 0) jumps++;
      }
    }
    const ms = performance.now() - t0;
    for (let i = 0; i < 3000; i++) {
      updateBots(b.sys, b.w);
      stepWorld(b.w);
    }
    console.log(`sandbox: 10 bots x 3000 ticks = ${ms.toFixed(0)} ms (${(ms / 3000).toFixed(3)} ms/tick), ${kills} kills, ${onPlateau} tank-ticks on the plateau, ${jumps} in the air off a cliff`);
    expect(kills).toBeGreaterThan(0);
    expect(onPlateau).toBeGreaterThan(0);
    // Cliff jumps are rare here (fights run along the ramp lanes); nav jump edges are covered by the path test above.
    expect(ms / 3000).toBeLessThan(2);
    const snap = (w: World) => JSON.stringify(w.tanks.map((t) => [t.x, t.y, t.z, t.angle, t.turretAngle, t.hp, t.alive]));
    expect(snap(a.w)).toBe(snap(b.w));
  });
});
