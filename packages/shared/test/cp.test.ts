import { describe, expect, it } from 'vitest';
import {
  addTank,
  asciiToMapData,
  BUILTIN_MAPS,
  checkMap,
  createCpTracker,
  createDefaultConfig,
  createMatchState,
  createNavGrid,
  createSnapshot,
  createWorld,
  decodeSnapshot,
  defenseKill,
  defaultMatchSettings,
  DRAW,
  enablePoints,
  EventType,
  HULLS,
  killTank,
  loadMap,
  mapDataOrThrow,
  mapModes,
  Match,
  MODES,
  NO_WINNER,
  onPointEvent,
  parseMapData,
  parseMatchSettings,
  pickRespawn,
  pointEventIndex,
  pointEventTeam,
  respawnDelay,
  respawnPoint,
  SPAWN_BASE,
  stepWorld,
  trackPoints,
  type GameEvent,
  type MapData,
  type TankState,
  type World,
} from '../src';
import { STEP_MS } from '../src/constants';
import { cpMap, cpRows } from './cp-helpers';

interface Setup {
  world: World;
  blue: TankState;
  blue2: TankState;
  blue3: TankState;
  blue4: TankState;
  red: TankState;
}

function setup(): Setup {
  const world = createWorld(createDefaultConfig(), loadMap(cpMap()), 3);
  const z = world.map.zones;
  const tank = (team: number, i: number) => addTank(world, { team, hullId: 'chumak', weaponId: 'perun', spawn: z[team]![i]! });
  const s = { world, blue: tank(0, 0), blue2: tank(0, 2), blue3: tank(0, 4), blue4: tank(0, 6), red: tank(1, 0) };
  expect(enablePoints(world, createNavGrid(world.map))).toBe(true);
  return s;
}

function put(t: TankState, x: number, y: number): void {
  t.x = t.prevX = x;
  t.y = t.prevY = y;
  t.speed = 0;
}

function events(world: World, type: number): GameEvent[] {
  return world.events.slice(0, world.eventCount).filter((e) => e.type === type);
}

const ticksFor = (ms: number) => Math.ceil(ms / STEP_MS);

/** Steps `n` ticks keeping `who` in place; returns the point events seen. */
function hold(world: World, n: number, who: [TankState, number, number][]): GameEvent[] {
  const seen: GameEvent[] = [];
  for (let i = 0; i < n; i++) {
    for (const [t, x, y] of who) put(t, x, y);
    stepWorld(world);
    for (const e of world.events.slice(0, world.eventCount)) if (e.type === EventType.PointNeutralize || e.type === EventType.PointCapture) seen.push({ ...e });
  }
  return seen;
}

describe('control point rules (sim/points.ts)', () => {
  it('map points come sorted by letter with the default radius', () => {
    const { world } = setup();
    expect(world.points.points.map((p) => p.letter)).toEqual(['A', 'B', 'C']);
    expect(world.points.points.every((p) => p.radius === 5 && p.owner === -1 && p.progress === 0)).toBe(true);
  });

  it('one tank takes a neutral point in captureMs', () => {
    const { world, blue } = setup();
    const a = world.points.points[0]!;
    const n = ticksFor(world.config.cp.captureMs);
    const ev = hold(world, n - 2, [[blue, a.x, a.y]]);
    expect(ev).toEqual([]);
    expect(a.owner).toBe(-1);
    expect(a.progress).toBeGreaterThan(0.9);
    const ev2 = hold(world, 3, [[blue, a.x, a.y]]);
    expect(a.owner).toBe(0);
    expect(a.progress).toBe(1);
    expect(ev2.map((e) => e.type)).toEqual([EventType.PointCapture]);
    expect(pointEventIndex(ev2[0]!.value)).toBe(0);
    expect(pointEventTeam(ev2[0]!.value)).toBe(0);
  });

  it('an enemy point is neutralized first, then captured', () => {
    const { world, red } = setup();
    const b = world.points.points[1]!;
    b.owner = 0;
    b.progress = 1;
    const n = ticksFor(world.config.cp.captureMs);
    const ev = hold(world, n + 1, [[red, b.x, b.y]]);
    expect(ev.map((e) => e.type)).toEqual([EventType.PointNeutralize]);
    expect(pointEventTeam(ev[0]!.value)).toBe(1);
    expect(b.owner).toBe(-1);
    const ev2 = hold(world, n + 1, [[red, b.x, b.y]]);
    expect(ev2.map((e) => e.type)).toEqual([EventType.PointCapture]);
    expect(b.owner).toBe(1);
    expect(b.progress).toBe(-1);
  });

  it('more tanks capture faster, up to maxCappers', () => {
    const progressWith = (k: number) => {
      const s = setup();
      const a = s.world.points.points[0]!;
      const tanks = [s.blue, s.blue2, s.blue3, s.blue4].slice(0, k);
      hold(s.world, 30, tanks.map((t, i) => [t, a.x + (i % 2) * 2 - 1, a.y + (i < 2 ? -1.5 : 1.5)] as [TankState, number, number]));
      expect(a.inside[0]).toBe(k);
      return a.progress;
    };
    const one = progressWith(1);
    const cfg = createDefaultConfig().cp;
    expect(progressWith(2) / one).toBeCloseTo(1 + cfg.extraCapperSpeed, 5);
    expect(progressWith(3) / one).toBeCloseTo(1 + 2 * cfg.extraCapperSpeed, 5);
    // a fourth tank adds nothing (maxCappers 3)
    expect(progressWith(4) / one).toBeCloseTo(1 + 2 * cfg.extraCapperSpeed, 5);
  });

  it('both teams in the circle freeze the progress; an empty point keeps it', () => {
    const { world, blue, red } = setup();
    const a = world.points.points[0]!;
    hold(world, 60, [[blue, a.x, a.y]]);
    const p = a.progress;
    expect(p).toBeGreaterThan(0);
    hold(world, 60, [[blue, a.x, a.y], [red, a.x + 2, a.y]]);
    expect(a.progress).toBe(p);
    put(blue, 6, 6);
    put(red, 74, 6);
    hold(world, 90, []);
    expect(a.progress).toBe(p);
    expect(a.owner).toBe(-1);
  });

  it('held points pay their team every scoreIntervalMs; the point is attacked while an enemy is near', () => {
    const { world, red } = setup();
    const [a, b] = world.points.points;
    a!.owner = 0;
    a!.progress = 1;
    b!.owner = 0;
    b!.progress = 1;
    let paid = 0;
    for (let i = 0; i < ticksFor(3000); i++) {
      stepWorld(world);
      paid += world.points.paid[0];
      expect(world.points.paid[1]).toBe(0);
    }
    expect(paid).toBe(3 * 2 * world.config.cp.holdScore);
    expect(a!.attacked).toBe(false);
    put(red, a!.x - (a!.radius + world.config.cp.attackMargin - 1), a!.y);
    stepWorld(world);
    expect(a!.attacked).toBe(true);
    expect(b!.attacked).toBe(false);
  });
});

describe('control point rounds', () => {
  const settings = (s = {}) => defaultMatchSettings({ mapId: 'cp-test', mode: 'cp', botsPerTeam: 1, ...s });

  it('ends at the score limit or the time limit; equal score = draw', () => {
    const st = createMatchState(0);
    const s = settings({ pointLimit: 100, timeLimitMs: 60_000 });
    expect(MODES.cp.checkEnd(st, s, 10)).toBe(NO_WINNER);
    st.score[1] = 100;
    expect(MODES.cp.checkEnd(st, s, 10)).toBe(1);
    st.score = [40, 40];
    expect(MODES.cp.checkEnd(st, s, 1800)).toBe(DRAW);
    st.score = [41, 40];
    expect(MODES.cp.checkEnd(st, settings({ pointLimit: undefined, timeLimitMs: 60_000 }), 1800)).toBe(0);
  });

  it('held points add to the team score in a Match; kills do not; the round ends at the limit', () => {
    const m = new Match({ settings: settings({ pointLimit: 5 }), seed: 9, map: cpMap() });
    const pts = m.world.points.points;
    pts[0]!.owner = 0;
    pts[0]!.progress = 1;
    for (let i = 0; i < ticksFor(4100); i++) {
      // keep everyone home, away from the points
      for (const t of m.slots) put(t, t.team === 0 ? 4 : 76, 14);
      m.step();
    }
    expect(m.score).toEqual([4, 0]);
    killTank(m.world, m.seats[1][0]!, m.seats[0][0]!.id, 'perun');
    m.step();
    expect(m.score[0]).toBeLessThan(5);
    while (!m.result) {
      for (const t of m.slots) put(t, t.team === 0 ? 4 : 76, 14);
      m.step();
    }
    expect(m.result.winner).toBe(0);
    expect(m.result.score[0]).toBe(5);
    expect(m.result.cp).toEqual({ captures: [0, 0], neutralizes: [0, 0] });
  });

  it('point state travels in the snapshot', () => {
    const m = new Match({ settings: settings(), seed: 9, map: cpMap() });
    const pts = m.world.points.points;
    pts[1]!.owner = 1;
    pts[1]!.progress = -0.5;
    pts[2]!.progress = 0.25;
    const red = m.seats[1][0]!;
    m.step();
    put(red, pts[0]!.x, pts[0]!.y);
    pts[1]!.attacked = true;
    const snap = createSnapshot();
    expect(decodeSnapshot(m.snapshotFor(m.join('x')!), m.ids, snap)).toBe(true);
    expect(snap.pointCount).toBe(3);
    expect(snap.points[1]).toMatchObject({ owner: 1, progress: expect.closeTo(-0.5, 2) });
    expect(snap.points[2]!.owner).toBe(-1);
    expect(snap.points[2]!.progress).toBeCloseTo(0.25, 2);
    const tdm = new Match({ settings: defaultMatchSettings({ mapId: 'sandbox', botsPerTeam: 1 }), seed: 1 });
    expect(decodeSnapshot(tdm.snapshotFor(tdm.join('y')!), tdm.ids, snap)).toBe(true);
    expect(snap.pointCount).toBe(0);
  });
});

describe('control point personal points (mode/cp.ts)', () => {
  function run(s: Setup, ticks: number, who: [TankState, number, number][], credits: Map<number, number>, tally: string[]): void {
    const tr = trackerOf(s.world);
    for (let i = 0; i < ticks; i++) {
      for (const [t, x, y] of who) put(t, x, y);
      stepWorld(s.world);
      for (const e of s.world.events.slice(0, s.world.eventCount)) {
        onPointEvent(tr, s.world, e, (id, p) => credits.set(id, (credits.get(id) ?? 0) + p), (id, k) => tally.push(`${id}:${k}`));
      }
      trackPoints(tr, s.world, STEP_MS);
    }
  }
  const trackers = new WeakMap<World, ReturnType<typeof createCpTracker>>();
  const trackerOf = (w: World) => {
    let tr = trackers.get(w);
    if (!tr) trackers.set(w, (tr = createCpTracker(w)));
    return tr;
  };

  it('the pool is split by time in the circle; neutralizing pays its share, the capture the rest', () => {
    const s = setup();
    const cfg = s.world.config.cp;
    const b = s.world.points.points[1]!;
    b.owner = 1;
    b.progress = -1;
    const credits = new Map<number, number>();
    const tally: string[] = [];
    // blue alone a while, then blue2 joins: blue spends more time in the circle
    run(s, 90, [[s.blue, b.x, b.y]], credits, tally);
    put(s.blue2, b.x + 1, b.y);
    run(s, ticksFor(cfg.captureMs * 2), [[s.blue, b.x, b.y], [s.blue2, b.x + 1, b.y + 1]], credits, tally);
    expect(b.owner).toBe(0);
    const total = (credits.get(s.blue.id) ?? 0) + (credits.get(s.blue2.id) ?? 0);
    expect(total).toBeCloseTo(cfg.capturePool, 5);
    expect(credits.get(s.blue.id)!).toBeGreaterThan(credits.get(s.blue2.id)!);
    expect(tally.sort()).toEqual([`${s.blue.id}:capture`, `${s.blue.id}:neutralize`, `${s.blue2.id}:capture`, `${s.blue2.id}:neutralize`].sort());
    expect(trackerOf(s.world).captures).toEqual([1, 0]);
    expect(trackerOf(s.world).neutralizes).toEqual([1, 0]);
  });

  it('a neutralization without a capture pays only its share', () => {
    const s = setup();
    const cfg = s.world.config.cp;
    const b = s.world.points.points[1]!;
    b.owner = 1;
    b.progress = -1;
    const credits = new Map<number, number>();
    const tally: string[] = [];
    run(s, ticksFor(cfg.captureMs) + 2, [[s.blue, b.x, b.y]], credits, tally);
    expect(b.owner).toBe(-1);
    put(s.blue, 6, 6);
    run(s, 60, [], credits, tally);
    expect(credits.get(s.blue.id)).toBeCloseTo(cfg.capturePool * cfg.neutralizeShare, 5);
    expect(tally).toEqual([`${s.blue.id}:neutralize`]);
  });

  it('captures count per player in a Match; a kill in the circle of an own point is defence', () => {
    const m = new Match({ settings: defaultMatchSettings({ mapId: 'cp-test', mode: 'cp', botsPerTeam: 1 }), seed: 5, map: cpMap() });
    const blue = m.seats[0][0]!;
    const red = m.seats[1][0]!;
    const a = m.world.points.points[0]!;
    for (let i = 0; i < ticksFor(m.world.config.cp.captureMs) + 3; i++) {
      put(blue, a.x, a.y);
      put(red, 76, 14);
      m.step();
    }
    expect(a.owner).toBe(0);
    const st = () => m.participants.find((p) => p.tankId === blue.id)!;
    expect(st().pointCaptures).toBe(1);
    // defence: the victim or the killer in the circle of a point the killer's team holds
    put(red, a.x + 1, a.y);
    put(blue, 6, 6);
    expect(defenseKill(m.world, blue, red)).toBe(true);
    put(red, 40, 6);
    expect(defenseKill(m.world, blue, red)).toBe(false);
    put(blue, a.x, a.y);
    expect(defenseKill(m.world, blue, red)).toBe(true);
    expect(defenseKill(m.world, red, blue)).toBe(false);
  });
});

describe('respawn near control points (sim/spawn.ts)', () => {
  function own(world: World, k: number, team: number): void {
    const p = world.points.points[k]!;
    p.owner = team;
    p.progress = team === 0 ? 1 : -1;
  }
  const inZone = (world: World, t: TankState) => world.map.zones[t.team]!.some((c) => c.x === t.spawn.x && c.y === t.spawn.y);
  const near = (world: World, t: TankState, k: number) => {
    const p = world.points.points[k]!;
    const d = Math.hypot(t.spawn.x - p.x, t.spawn.y - p.y);
    return d > p.radius && d <= p.radius + world.config.cp.spawnRing + 0.01;
  };

  it('without own points: the spawn zone', () => {
    const { world, blue } = setup();
    put(blue, 40, 15);
    expect(respawnPoint(world, blue)).toBe(-1);
    pickRespawn(world, blue);
    expect(inZone(world, blue)).toBe(true);
  });

  it('the own point nearest to the place of death, around its circle; attacked points are skipped', () => {
    const { world, blue, red } = setup();
    own(world, 0, 0);
    own(world, 2, 0);
    put(blue, 56, 15); // died near C
    expect(respawnPoint(world, blue)).toBe(2);
    pickRespawn(world, blue);
    expect(near(world, blue, 2)).toBe(true);
    // a red tank next to C: C is attacked, A is next
    put(red, world.points.points[2]!.x + 7, world.points.points[2]!.y);
    stepWorld(world);
    expect(world.points.points[2]!.attacked).toBe(true);
    put(blue, 56, 15);
    expect(respawnPoint(world, blue)).toBe(0);
    pickRespawn(world, blue);
    expect(near(world, blue, 0)).toBe(true);
    // enemy points never take respawns
    own(world, 0, 1);
    expect(respawnPoint(world, blue)).toBe(-1);
  });

  it("the player's choice is used when allowed, else the default", () => {
    const { world, blue, red } = setup();
    own(world, 0, 0);
    own(world, 1, 0);
    put(blue, 18, 15); // nearest: A
    blue.spawnChoice = 1;
    expect(respawnPoint(world, blue)).toBe(1);
    blue.spawnChoice = SPAWN_BASE;
    expect(respawnPoint(world, blue)).toBe(-1);
    blue.spawnChoice = 2; // C is neutral: not allowed
    expect(respawnPoint(world, blue)).toBe(0);
    blue.spawnChoice = 1;
    put(red, world.points.points[1]!.x, world.points.points[1]!.y + 2);
    stepWorld(world);
    put(blue, 18, 15);
    expect(respawnPoint(world, blue)).toBe(0);
  });

  it('a Match: the respawn timer is longer than in TDM, the client choice is validated, the tank appears by its point', () => {
    const tdm = createWorld(createDefaultConfig(), loadMap(cpMap()), 1);
    const m = new Match({ settings: defaultMatchSettings({ mapId: 'cp-test', mode: 'cp', botsPerTeam: 2 }), seed: 2, map: cpMap() });
    expect(respawnDelay(m.world)).toBe(respawnDelay(tdm) + m.world.config.cp.respawnExtraMs);
    expect(respawnDelay(m.world)).toBeGreaterThan(tdm.config.respawnMs);
    const p = m.join('me')!;
    expect(m.spawnChoice('me', 7)).toBe(false);
    expect(m.spawnChoice('me', 1.5)).toBe(false);
    expect(m.spawnChoice('me', 'a')).toBe(false);
    expect(m.spawnChoice('nobody', 1)).toBe(false);
    expect(m.spawnChoice('me', 2)).toBe(true);
    const team = p.tank.team;
    const k = 2;
    own(m.world, k, team);
    killTank(m.world, p.tank, p.tank.id, 'perun');
    expect(p.tank.respawnMs).toBe(respawnDelay(m.world));
    for (let i = 0; i < ticksFor(respawnDelay(m.world)) + 2 && !p.tank.alive; i++) {
      // nobody near the point
      for (const t of m.slots) if (t !== p.tank && t.alive) put(t, t.team === 0 ? 4 : 76, 4);
      own(m.world, k, team);
      m.step();
    }
    expect(p.tank.alive).toBe(true);
    expect(near(m.world, p.tank, k)).toBe(true);
  });
});

describe('control point bots', () => {
  it('roles: the most cautious quarter of each team defends', () => {
    const m = new Match({ settings: defaultMatchSettings({ mapId: 'sandbox', mode: 'cp', botsPerTeam: 5 }), seed: 4 });
    for (const team of [0, 1]) {
      const mine = m.bots.bots.filter((b) => b.tank.team === team);
      expect(mine.filter((b) => b.role === 'defend')).toHaveLength(1);
    }
  });

  it('bot vs bot rounds: points change hands, bots spread over the points, not a deathmatch', () => {
    for (const rank of [1, 20]) {
      let changes = 0;
      let spread = 0;
      let samples = 0;
      for (const seed of [3, 29]) {
        const m = new Match({ settings: defaultMatchSettings({ mapId: 'sandbox', mode: 'cp', botsPerTeam: 5, creatorRank: rank, botSkillRank: rank, timeLimitMs: 4 * 60_000, pointLimit: 9999 }), seed });
        let t = 0;
        while (!m.result) {
          m.step();
          for (let i = 0; i < m.world.eventCount; i++) {
            const e = m.world.events[i]!;
            if (e.type === EventType.PointCapture || e.type === EventType.PointNeutralize) changes++;
          }
          if (++t % 150 === 0) {
            // a team's bots head for (or stand in) more than one point
            for (const team of [0, 1]) {
              samples++;
              const goals = new Set(m.bots.bots.filter((b) => b.tank.team === team && b.tank.alive && b.ctf.point >= 0).map((b) => b.ctf.point));
              if (goals.size >= 2) spread++;
            }
          }
        }
        expect(m.result.cp!.captures[0] + m.result.cp!.captures[1], `rank ${rank} seed ${seed}`).toBeGreaterThanOrEqual(3);
      }
      expect(changes, `rank ${rank}`).toBeGreaterThan(10);
      expect(spread / samples, `rank ${rank}`).toBeGreaterThan(0.3);
    }
  }, 120_000);
});

describe('control point maps and settings', () => {
  it('a map supports cp with 3+ points; settings follow the mode', () => {
    expect(mapModes(cpMap())).toEqual(['tdm', 'cp']);
    expect(mapModes(BUILTIN_MAPS.sandbox!)).toContain('cp');
    expect(mapModes(BUILTIN_MAPS.arena!)).toEqual(['tdm']);
    const s = defaultMatchSettings({ mapId: 'sandbox', mode: 'cp' });
    expect(s.pointLimit).toBeGreaterThan(0);
    expect(parseMatchSettings(s).ok).toBe(true);
    expect(parseMatchSettings({ ...s, mapId: 'arena' }).ok).toBe(false);
    expect(parseMatchSettings({ ...s, killLimit: 5 }).ok).toBe(false);
    const { pointLimit: _, timeLimitMs: __, ...none } = s;
    expect(parseMatchSettings(none).ok).toBe(false);
  });

  it('map file: points round-trip; a second letter, a bad letter or a point on a wall are errors', () => {
    const m = cpMap();
    expect(m.modeObjects.filter((o) => o.type === 'point')).toHaveLength(3);
    const withRadius = { ...m, modeObjects: m.modeObjects.map((o, i) => (i === 0 ? { ...o, radius: 7 } : o)) };
    const r = parseMapData(JSON.parse(JSON.stringify(withRadius)), HULLS);
    expect(r.ok && r.map.modeObjects[0]).toMatchObject({ type: 'point', letter: 'A', radius: 7 });
    const dup = { ...m, modeObjects: [...m.modeObjects, { type: 'point', letter: 'A', x: 25, y: 3 }] };
    expect(parseMapData(dup, HULLS).ok).toBe(false);
    const bad = { ...m, modeObjects: [{ type: 'point', letter: 'a', x: 25, y: 3 }] };
    expect(parseMapData(bad, HULLS).ok).toBe(false);
    const wall = { ...m, modeObjects: [{ type: 'point', letter: 'D', x: 0, y: 0 }] };
    expect(parseMapData(wall, HULLS).ok).toBe(false);
  });

  it('editor checks: too few points, a point in a zone, overlapping circles, unreachable, unfair', () => {
    const codes = (map: MapData) => checkMap(map, HULLS).map((i) => `${i.level}:${i.code}`);
    expect(codes(cpMap()).filter((c) => c.includes('cp-'))).toEqual([]);
    const two = { ...cpMap(), modeObjects: cpMap().modeObjects.slice(0, 2) };
    expect(codes(two)).toContain('error:cp-few-points');
    const inZone = { ...cpMap(), modeObjects: [...cpMap().modeObjects, { type: 'point' as const, letter: 'D', x: 4, y: 3 }] };
    expect(codes(inZone)).toContain('error:cp-point-in-zone');
    const overlap = { ...cpMap(), modeObjects: [...cpMap().modeObjects, { type: 'point' as const, letter: 'D', x: 13, y: 7 }] };
    expect(codes(overlap)).toContain('error:cp-overlap');
    // a walled-off box around C
    const rows = cpRows().map((r, y) => (y >= 5 && y <= 9 ? r.slice(0, 27) + (y === 5 || y === 9 ? '#######' : y === 7 ? '#..5..#' : '#.....#') + r.slice(34) : r));
    expect(codes(cpMap('cp-box', rows))).toContain('error:cp-point-unreachable');
    // all three points near the blue zone
    const west = { ...cpMap(), modeObjects: [3, 7, 11].map((y, i) => ({ type: 'point' as const, letter: 'ABC'[i]!, x: 8, y: y === 3 ? 2 : y === 11 ? 11 : 7 })) };
    expect(codes(west)).toContain('warning:cp-unfair');
  });
});
