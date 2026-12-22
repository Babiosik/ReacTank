import { describe, expect, it } from 'vitest';
import {
  addBot,
  addTank,
  createBotSystem,
  createDefaultConfig,
  createNavGrid,
  createWorld,
  findPath,
  orderMoveTo,
  pickSpawn,
  parseMap,
  loadMap,
  MAPS,
  PLAYABLE_HULLS,
  preferredDistance,
  rngPick,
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

const hard = botProfile(createDefaultConfig(), 'hard');
const normal = botProfile(createDefaultConfig(), 'normal');

// 12x8 cells of 4 m. A wall at column 6 with a 2-cell gap at the bottom (rows 5-6, y 20..28).
const WALL_GAP = [
  '############',
  '#.....#....#',
  '#.....#....#',
  '#.....#....#',
  '#.....#....#',
  '#..........#',
  '#..........#',
  '############',
];
// Same wall, gap closed.
const WALL_CLOSED = WALL_GAP.map((r, i) => (i >= 5 && i <= 6 ? '#.....#....#' : r));

// Maze: the bot must snake right, down, left, down, right.
const MAZE = [
  '##############',
  '#............#',
  '#............#',
  '##########...#',
  '#............#',
  '#............#',
  '#...##########',
  '#............#',
  '#............#',
  '##############',
];

// Open field for combat tests: 16x8 cells (64 x 32 m).
const OPEN = [
  '################',
  '#..............#',
  '#..............#',
  '#..............#',
  '#..............#',
  '#..............#',
  '#..............#',
  '################',
];

function run(world: World, sys: BotSystem, ticks: number, until?: () => boolean): number {
  for (let i = 0; i < ticks; i++) {
    updateBots(sys, world);
    stepWorld(world);
    if (until?.()) return i + 1;
  }
  return ticks;
}

function botWorld(rows: readonly string[], seed = 7) {
  const world = createWorld(createDefaultConfig(), parseMap(rows, 4), seed);
  const sys = createBotSystem(world);
  return { world, sys };
}

describe('A* navigation', () => {
  it('finds a path around a wall through the gap', () => {
    const map = parseMap(WALL_GAP, 4);
    const nav = createNavGrid(map);
    const out = new Float32Array(64);
    const n = findPath(nav, 10, 10, 38, 10, 1.9, out);
    expect(n).toBeGreaterThan(1);
    // Some waypoint must go down to the gap (y 20..28).
    let lowest = 0;
    for (let i = 0; i < n; i++) lowest = Math.max(lowest, out[i * 2 + 1]!);
    expect(lowest).toBeGreaterThan(20);
    // Ends at the goal.
    expect(out[(n - 1) * 2]).toBeCloseTo(38);
    expect(out[(n - 1) * 2 + 1]).toBeCloseTo(10);
  });

  it('returns "no path" when the passage is closed', () => {
    const nav = createNavGrid(parseMap(WALL_CLOSED, 4));
    expect(findPath(nav, 10, 10, 38, 10, 1.9, new Float32Array(64))).toBe(0);
  });

  it('respects hull radius: a heavy hull does not fit a 1-cell gap with wall stubs', () => {
    // 4 m gap between two walls: medium (r 1.9) fits, heavy (r 2.25) doesn't.
    const rows = ['#########', '#...#...#', '#...#...#', '#.......#', '#...#...#', '#########'];
    const nav = createNavGrid(parseMap(rows, 4));
    const out = new Float32Array(64);
    expect(findPath(nav, 6, 6, 30, 6, 1.9, out)).toBeGreaterThan(0);
    expect(findPath(nav, 6, 6, 30, 6, 2.25, out)).toBe(0);
  });

  it('smooths the path: open field gives a single straight segment', () => {
    const nav = createNavGrid(parseMap(OPEN, 4));
    const out = new Float32Array(64);
    expect(findPath(nav, 8, 8, 56, 24, 1.9, out)).toBe(1);
  });
});

describe('bot movement', () => {
  it('drives through a maze to a point', () => {
    const { world, sys } = botWorld(MAZE);
    const tank = addTank(world, { team: TEAM_RED, hullId: 'kharakternyk', weaponId: 'kotyhoroshko', spawn: { x: 6, y: 6, angle: 0 } });
    const bot = addBot(sys, tank, normal);
    orderMoveTo(bot, 50, 32);
    const limit = 40 * TICK_RATE;
    const ticks = run(world, sys, limit, () => Math.hypot(tank.x - 50, tank.y - 32) < 2.5);
    console.log(`maze: reached goal in ${ticks} ticks (${(ticks / TICK_RATE).toFixed(1)} s)`);
    expect(ticks).toBeLessThan(limit);
  });

  it('gets unstuck when pushed into a wall', () => {
    const { world, sys } = botWorld(WALL_GAP);
    // Start hugging the wall, facing it.
    const tank = addTank(world, { team: TEAM_RED, hullId: 'velet', weaponId: 'kotyhoroshko', spawn: { x: 21.6, y: 6, angle: 0 } });
    const bot = addBot(sys, tank, normal);
    orderMoveTo(bot, 38, 10);
    const limit = 40 * TICK_RATE;
    const ticks = run(world, sys, limit, () => Math.hypot(tank.x - 38, tank.y - 10) < 2.5);
    expect(ticks).toBeLessThan(limit);
  });
});

describe('bot combat', () => {
  for (const weaponId of ['kotyhoroshko', 'perun', 'blud', 'didky', 'vii', 'karachun', 'zmii', 'mavka']) {
    it(`destroys a static target with ${weaponId}`, () => {
      const { world, sys } = botWorld(OPEN);
      const tank = addTank(world, { team: TEAM_RED, hullId: 'kharakternyk', weaponId, spawn: { x: 8, y: 16, angle: -Math.PI / 2 } });
      addBot(sys, tank, hard);
      const dummy = addTank(world, { team: TEAM_DUMMY, hullId: 'dummy', weaponId: 'kotyhoroshko', spawn: { x: 50, y: 12, angle: 0 } });
      const limit = 30 * TICK_RATE;
      const ticks = run(world, sys, limit, () => !dummy.alive);
      console.log(`${weaponId}: killed the dummy in ${(ticks / TICK_RATE).toFixed(1)} s`);
      expect(dummy.alive).toBe(false);
    });
  }

  it('derives fighting distance from weapon data, not ids', () => {
    const w = createDefaultConfig().weapons;
    expect(preferredDistance(w.karachun!, normal)).toBeLessThan(w.karachun!.range + w.karachun!.muzzleLength);
    expect(preferredDistance(w.vii!, normal)).toBeGreaterThan(preferredDistance(w.didky!, normal));
    // A brand-new turret is just data.
    const custom = { ...w.kotyhoroshko!, id: 'custom', range: 30 };
    expect(preferredDistance(custom, normal)).toBeLessThan(preferredDistance(w.kotyhoroshko!, normal));
  });

  it('does not fire through an ally', () => {
    const { world, sys } = botWorld(OPEN);
    const tank = addTank(world, { team: TEAM_RED, hullId: 'kharakternyk', weaponId: 'kotyhoroshko', spawn: { x: 8, y: 16, angle: 0 } });
    addBot(sys, tank, hard);
    // Ally parked between the bot and the target (static dummy on the bot's team).
    addTank(world, { team: TEAM_RED, hullId: 'dummy', weaponId: 'kotyhoroshko', spawn: { x: 20, y: 16, angle: 0 } });
    const dummy = addTank(world, { team: TEAM_DUMMY, hullId: 'dummy', weaponId: 'kotyhoroshko', spawn: { x: 32, y: 16, angle: 0 } });
    let shotsBlocked = 0;
    for (let i = 0; i < 2 * TICK_RATE; i++) {
      updateBots(sys, world);
      // It may drive around for a better line; it must not shoot while the ally is in the way.
      const blocked = Math.abs(tank.y - 16) < 2.5 && tank.x < 20;
      if (blocked && tank.input.fire) shotsBlocked++;
      stepWorld(world);
    }
    expect(shotsBlocked).toBe(0);
    expect(dummy.hp).toBeLessThanOrEqual(dummy.maxHp);
  });
});

describe('support', () => {
  it('a Mavka bot heals a wounded ally', () => {
    const { world, sys } = botWorld(OPEN);
    const healer = addTank(world, { team: TEAM_RED, hullId: 'vovkulaka', weaponId: 'mavka', spawn: { x: 8, y: 8, angle: 0 } });
    addBot(sys, healer, normal);
    const ally = addTank(world, { team: TEAM_RED, hullId: 'dummy', weaponId: 'kotyhoroshko', spawn: { x: 48, y: 24, angle: 0 } });
    ally.hp = 60;
    const limit = 20 * TICK_RATE;
    run(world, sys, limit, () => ally.hp >= ally.maxHp * 0.9);
    expect(ally.hp).toBeGreaterThanOrEqual(ally.maxHp * 0.9);
  });
});

// ------------------------------------------------------------- whole arena

function arenaMatch(seed: number, profileId = 'normal') {
  const world = createWorld(createDefaultConfig(), loadMap(MAPS.arena!), seed);
  const sys = createBotSystem(world);
  const weaponIds = Object.keys(world.config.weapons);
  const profile = botProfile(world.config, profileId);
  const spawnBot = (team: number): TankState => {
    const spawn = { x: 0, y: 0, angle: 0 };
    pickSpawn(world, team, 3, null, spawn);
    const tank = addTank(world, {
      team,
      hullId: rngPick(world.rng, PLAYABLE_HULLS),
      weaponId: rngPick(world.rng, weaponIds),
      spawn,
    });
    addBot(sys, tank, profile);
    return tank;
  };
  for (let i = 0; i < 7; i++) spawnBot(TEAM_RED);
  spawnBot(TEAM_BLUE);
  for (const s of world.map.targetSpawns) addTank(world, { team: TEAM_DUMMY, hullId: 'dummy', weaponId: 'kotyhoroshko', spawn: s });
  return { world, sys };
}

function snapshot(world: World): string {
  return JSON.stringify({
    tick: world.tick,
    rng: world.rng.state,
    tanks: world.tanks.map((t) => ({ ...t, spawn: undefined, input: { ...t.input } })),
    projectiles: world.projectiles.filter((p) => p.active),
  });
}

describe('arena', () => {
  it('has a blue zone for 2 and a red zone for 7 (with room to spare)', () => {
    const map = loadMap(MAPS.arena!);
    expect(map.zones[0].length).toBeGreaterThanOrEqual(4);
    expect(map.zones[1].length).toBeGreaterThanOrEqual(14);
  });

  it('is deterministic: same seed => identical state after 3000 ticks', () => {
    const a = arenaMatch(1234);
    const b = arenaMatch(1234);
    run(a.world, a.sys, 3000);
    run(b.world, b.sys, 3000);
    expect(snapshot(a.world)).toBe(snapshot(b.world));
    // Different seed => a different match (the RNG actually matters).
    const c = arenaMatch(999);
    run(c.world, c.sys, 3000);
    expect(snapshot(c.world)).not.toBe(snapshot(a.world));
  });

  it('runs 8 bots x 3000 ticks within budget', () => {
    const { world, sys } = arenaMatch(42, 'hard');
    expect(sys.bots.length).toBe(8);
    let kills = 0;
    const t0 = performance.now();
    for (let i = 0; i < 3000; i++) {
      updateBots(sys, world);
      stepWorld(world);
      for (let k = 0; k < world.eventCount; k++) if (world.events[k]!.type === 5) kills++;
    }
    const ms = performance.now() - t0;
    console.log(`perf: 8 bots x 3000 ticks = ${ms.toFixed(0)} ms (${(ms / 3000).toFixed(3)} ms/tick), ${kills} kills`);
    // 33 ms per tick is the real-time budget; the sim + bots should use a tiny slice of it.
    expect(ms / 3000).toBeLessThan(2);
    // The bots actually fight.
    expect(kills).toBeGreaterThan(0);
  });
});
