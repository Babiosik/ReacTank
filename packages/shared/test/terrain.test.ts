import { describe, expect, it } from 'vitest';
import {
  addBot,
  addTank,
  createBotSystem,
  createDefaultConfig,
  createInput,
  createWorld,
  groundHeight,
  MAPS,
  parseMap,
  PLATEAU_HEIGHT,
  PLAYABLE_HULLS,
  rngPick,
  setInput,
  stepWorld,
  TEAM_BOTS,
  TEAM_DUMMY,
  TEAM_PLAYERS,
  TICK_RATE,
  updateBots,
  type BotSystem,
  type TankState,
  type World,
} from '../src';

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
    const blocked = addTank(w, { team: 0, hullId: 'medium', weaponId: 'kotyhoroshko', spawn: { x: 10, y: 6, angle: 0 } });
    const climber = addTank(w, { team: 0, hullId: 'medium', weaponId: 'kotyhoroshko', spawn: { x: 8, y: 16, angle: 0 } });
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
    const t = addTank(w, { team: 0, hullId: 'medium', weaponId: 'kotyhoroshko', spawn: { x: 30, y: 6, angle: Math.PI } });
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
    const t = addTank(w, { team: 0, hullId: 'medium', weaponId: 'kotyhoroshko', spawn: { x: 12, y: 13, angle: 0 } });
    t.y = 15; // overlapping the wall
    stepWorld(w);
    expect(t.y).toBeCloseTo(16 - t.halfWidth, 5);
  });

  it('hits the long end of a hull that a circle would miss', () => {
    const rows = ['############', '#..........#', '#..........#', '#..........#', '#..........#', '############'];
    const w = world(rows);
    const shooter = addTank(w, { team: TEAM_PLAYERS, hullId: 'medium', weaponId: 'kotyhoroshko', spawn: { x: 6, y: 9.95, angle: 0 } });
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
    const top = addTank(w, { team: 0, hullId: 'medium', weaponId: 'kotyhoroshko', spawn: { x: 26, y: 6, angle: 0 } });
    const below = addTank(w, { team: 0, hullId: 'medium', weaponId: 'kotyhoroshko', spawn: { x: 22.5, y: 6, angle: 0 } });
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
    const shooter = addTank(w, { team: TEAM_PLAYERS, hullId: 'medium', weaponId: 'kotyhoroshko', spawn: { x: 27, y: 6, angle: Math.PI } });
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
    const low = addTank(w, { team: TEAM_PLAYERS, hullId: 'medium', weaponId: 'vii', spawn: { x: 6, y: 10, angle: 0 } });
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
  const w = createWorld(createDefaultConfig(), parseMap(def.rows, def.cellSize), seed);
  const sys: BotSystem = createBotSystem(w);
  const weaponIds = Object.keys(w.config.weapons);
  const profile = w.config.botProfiles[profileId]!;
  const spawn = (team: number, s: { x: number; y: number; angle: number }) => {
    const t = addTank(w, { team, hullId: rngPick(w.rng, PLAYABLE_HULLS), weaponId: rngPick(w.rng, weaponIds), spawn: s });
    addBot(sys, t, profile);
  };
  // The player's slot is a bot here, so it is a full 5v5 of bots.
  for (const s of w.map.playerSpawns) spawn(TEAM_PLAYERS, s);
  for (const s of w.map.allyBotSpawns) spawn(TEAM_PLAYERS, s);
  for (const s of w.map.botSpawns) spawn(TEAM_BOTS, s);
  return { w, sys };
}

describe('sandbox 5v5', () => {
  it('has 5 spawns per team along opposite walls', () => {
    const map = parseMap(MAPS.sandbox!.rows, MAPS.sandbox!.cellSize);
    expect(map.playerSpawns.length + map.allyBotSpawns.length).toBe(5);
    expect(map.botSpawns.length).toBe(5);
    for (const s of [...map.playerSpawns, ...map.allyBotSpawns]) expect(s.x).toBeLessThan(16);
    for (const s of map.botSpawns) expect(s.x).toBeGreaterThan(80);
    expect(groundHeight(map, 48, 48)).toBe(PLATEAU_HEIGHT);
  });

  it('bots fight, use the plateau, and stay deterministic', () => {
    const a = sandboxMatch(77);
    const b = sandboxMatch(77);
    let kills = 0;
    let onPlateau = 0;
    const t0 = performance.now();
    for (let i = 0; i < 3000; i++) {
      updateBots(a.sys, a.w);
      stepWorld(a.w);
      for (let k = 0; k < a.w.eventCount; k++) if (a.w.events[k]!.type === 5) kills++;
      for (const t of a.w.tanks) if (t.alive && t.z > PLATEAU_HEIGHT - 0.1) onPlateau++;
    }
    const ms = performance.now() - t0;
    for (let i = 0; i < 3000; i++) {
      updateBots(b.sys, b.w);
      stepWorld(b.w);
    }
    console.log(`sandbox: 10 bots x 3000 ticks = ${ms.toFixed(0)} ms (${(ms / 3000).toFixed(3)} ms/tick), ${kills} kills, ${onPlateau} tank-ticks on the plateau`);
    expect(kills).toBeGreaterThan(0);
    expect(onPlateau).toBeGreaterThan(0);
    expect(ms / 3000).toBeLessThan(2);
    const snap = (w: World) => JSON.stringify(w.tanks.map((t) => [t.x, t.y, t.z, t.angle, t.turretAngle, t.hp, t.alive]));
    expect(snap(a.w)).toBe(snap(b.w));
  });
});
