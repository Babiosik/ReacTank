import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  addBot,
  addTank,
  BUILTIN_MAPS,
  CELL_WALL,
  createBotSystem,
  createDefaultConfig,
  createNavGrid,
  createWorld,
  findPath,
  forEachObjectCell,
  HULLS,
  loadMap,
  MAP_OBJECTS,
  mapToJson,
  parseMapData,
  pickSpawn,
  PLAYABLE_HULLS,
  rngPick,
  stepWorld,
  TEAM_BLUE,
  TEAM_RED,
  updateBots,
  WALL_CLIFF,
  WALL_HOUSE,
  WALL_OBJECT,
  type GridMap,
  type MapData,
  type World,
} from '../src';
import { botProfile } from './bot-helpers';
import { ARENA_CELL_SIZE, ARENA_ROWS } from './fixtures/legacyArena';
import { parseMap as legacyParse } from './fixtures/legacyMap';
import { SANDBOX_CELL_SIZE, SANDBOX_PLATEAU_HEIGHT, SANDBOX_ROWS } from './fixtures/legacySandbox';

const clone = (m: MapData): MapData => JSON.parse(JSON.stringify(m)) as MapData;
const errorsOf = (m: unknown) => {
  const r = parseMapData(m, HULLS);
  return r.ok ? [] : r.errors;
};

/** Pre-13a grid map of a built-in (old ASCII parser), shaped like today's GridMap. */
function legacy(id: 'arena' | 'sandbox'): GridMap {
  const old = id === 'arena' ? legacyParse(ARENA_ROWS, ARENA_CELL_SIZE) : legacyParse(SANDBOX_ROWS, SANDBOX_CELL_SIZE, SANDBOX_PLATEAU_HEIGHT);
  return { ...old, id, wallKind: old.wallKind.map((k) => (k ? WALL_OBJECT : 0)), surface: new Uint8Array(old.cells.length), objects: [], houses: [], floor: new Float32Array(old.cells.length), openEdges: false, killZ: -6, voidZ: -46,
    // stage 16a: the sandbox got capture the flag bases
    flagBases: id === 'sandbox' ? [{ x: 14.5, y: 68.5 }, { x: 63.5, y: 9.5 }] : [null, null],
    // stage 16b: and control points A / B / C
    controlPoints: id === 'sandbox' ? ['A', 'B', 'C'].map((letter, i) => ({ letter, x: 38.5, y: [10.5, 39.5, 67.5][i]!, radius: 5 })) : [] };
}

describe('map format', () => {
  it('built-in maps are valid and their files are canonical (export format)', () => {
    for (const m of Object.values(BUILTIN_MAPS)) {
      expect(errorsOf(m)).toEqual([]);
      const file = readFileSync(new URL(`../src/maps/${m.id}.json`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
      expect(file).toBe(mapToJson(m));
    }
  });

  it('export -> import gives the identical map', () => {
    for (const m of Object.values(BUILTIN_MAPS)) {
      const r = parseMapData(JSON.parse(mapToJson(m)), HULLS);
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.map).toEqual(m);
    }
  });

  it('rejects broken maps with readable errors', () => {
    const base = BUILTIN_MAPS.sandbox!;
    const cases: [string, (m: MapData) => void, RegExp][] = [
      ['short row', (m) => (m.terrain[3] = m.terrain[3]!.slice(1)), /terrain\[3\]: length/],
      ['missing row', (m) => m.walls.pop(), /walls: 77 rows/],
      ['unknown level', (m) => (m.terrain[5] = '7' + m.terrain[5]!.slice(1)), /terrain\[5\]\[0\]: unexpected '7'/],
      ['bad zone char', (m) => (m.zones[2] = 'x' + m.zones[2]!.slice(1)), /zones\[2\]\[0\]/],
      ['flat ramp', (m) => (m.ramps[0]!.to = m.ramps[0]!.from), /ramps\.0: rises from a level to the same level/],
      ['ramp out of map', (m) => (m.ramps[0]!.x = 75), /ramps\.0: out of the map/],
      ['object out of map', (m) => (m.objects[0]!.x = 1), /objects\.0: 'tower' sticks out/],
      ['house out of map', (m) => (m.houses[0]!.x = 75), /houses\.0: out of the map/],
      ['unknown house style', (m) => (m.houses[0]!.style = 'castle'), /houses\.0: unknown style 'castle'/],
      ['bad cell kind', (m) => (m.walls[3] = 'x' + m.walls[3]!.slice(1)), /walls\[3\]\[0\]: unexpected 'x'/],
      ['killZ above ground', (m) => (m.killZ = 0), /killZ: 0 m must be at least 1 m below/],
      ['unknown object', (m) => (m.objects[0]!.type = 'castle'), /objects\.0: unknown object 'castle'/],
      ['unknown hull', (m) => (m.levels[1]!.height = { hull: 'nope', turret: 0.5 }), /levels\.1: unknown hull 'nope'/],
      ['no blue zone', (m) => (m.zones = m.zones.map((r) => r.replace(/1/g, '.'))), /blue team has no spawn zone/],
      ['bad id', (m) => (m.id = 'Sand Box'), /^id:/],
      ['extra field', (m) => Object.assign(m, { junk: 1 }), /Unrecognized key/],
      ['newer format', (m) => Object.assign(m, { format: 3 }), /^format:/],
    ];
    for (const [name, broke, re] of cases) {
      const m = clone(base);
      broke(m);
      const errors = errorsOf(m);
      expect(errors.some((e) => re.test(e)), `${name}: ${errors.join(' | ')}`).toBe(true);
    }
  });

  it('a level "from a hull" follows the config', () => {
    const map = BUILTIN_MAPS.sandbox!;
    const o = HULLS.otaman!;
    const plateau = (hulls: typeof HULLS) => {
      const g = loadMap(map, hulls);
      return g.heights[(map.height / 2) * map.width + map.width / 2]!;
    };
    expect(plateau(HULLS)).toBeCloseTo(o.turretMountHeight + (o.height - o.turretMountHeight) / 2, 5);
    expect(plateau({ ...HULLS, otaman: { ...o, height: o.height + 1 } })).toBeCloseTo(plateau(HULLS) + 0.5, 5);
  });

  it('objects rasterize at the map cell size; 90° turns swap the sides', () => {
    const cells = (type: string, rot: 0 | 90, cs: number) => {
      const out: string[] = [];
      forEachObjectCell(MAP_OBJECTS[type]!, 10.5, 10.5, rot, cs, (x, y) => out.push(`${x},${y}`));
      return out;
    };
    expect(cells('block', 0, 1)).toEqual(['9,10', '10,10', '11,10']);
    expect(cells('block', 90, 1)).toEqual(['10,9', '10,10', '10,11']);
    expect(cells('crate', 0, 1)).toEqual(['10,10']);
    expect(cells('tower', 0, 1).length).toBe(29); // r = 3 m around a cell center (~9π)
    const map = loadMap(BUILTIN_MAPS.sandbox!);
    const tower = map.objects.find((o) => o.type === 'tower')!;
    const i = Math.floor(tower.y) * map.width + Math.floor(tower.x);
    expect(map.cells[i]).toBe(CELL_WALL);
    expect(map.wallKind[i]).toBe(WALL_OBJECT);
    expect(map.heights[i]).toBeCloseTo(tower.base + MAP_OBJECTS.tower!.height, 5);
  });
});

describe('converted built-in maps behave like the ASCII originals', () => {
  for (const id of ['arena', 'sandbox'] as const) {
    it(`${id}: same grid`, () => {
      const a = legacy(id);
      const b = loadMap(BUILTIN_MAPS[id]!);
      expect([b.width, b.height, b.cellSize, b.maxRampSlope]).toEqual([a.width, a.height, a.cellSize, a.maxRampSlope]);
      expect(b.cells).toEqual(a.cells);
      // Stage 14 upgrade: the outer ring is cliffs, the old catalog houses are procedural houses.
      const border = (i: number) => {
        const x = i % a.width;
        const y = Math.floor(i / a.width);
        return x === 0 || y === 0 || x === a.width - 1 || y === a.height - 1;
      };
      const kind = Array.from(a.wallKind, (k, i) =>
        a.cells[i] !== CELL_WALL ? 0 : border(i) ? WALL_CLIFF : k === WALL_OBJECT && b.wallKind[i] === WALL_HOUSE ? WALL_HOUSE : k,
      );
      expect(Array.from(b.wallKind)).toEqual(kind);
      expect(b.rampDir).toEqual(a.rampDir);
      expect(b.rampSlope).toEqual(a.rampSlope);
      expect(b.zones).toEqual(a.zones);
      expect(b.targetSpawns).toEqual(a.targetSpawns);
      expect(b.allySpawns).toEqual(a.allySpawns);
      for (let i = 0; i < a.cells.length; i++) {
        if (a.cells[i] !== CELL_WALL) expect(b.heights[i]).toBe(a.heights[i]);
        // Walls: the same top where a shot can reach them from the side; an
        // object's inner cells now stand on its ground (old: on 0) - never lower.
        else expect(b.heights[i]).toBeGreaterThanOrEqual(a.heights[i]!);
      }
    });

    it(`${id}: same navigation`, () => {
      const old = legacy(id);
      const a = createNavGrid(old);
      const b = createNavGrid(loadMap(BUILTIN_MAPS[id]!));
      // Ground inside walls differs (see above) and is never driven on.
      const sub = a.width / old.width;
      const floor = (g: Float32Array) =>
        g.filter((_, i) => old.cells[Math.floor(Math.floor(i / a.width) / sub) * old.width + Math.floor((i % a.width) / sub)] !== CELL_WALL);
      expect(floor(b.ground)).toEqual(floor(a.ground));
      expect(b.clearance).toEqual(a.clearance);
      expect(b.wallClearance).toEqual(a.wallClearance);
      const size = a.width * a.cellSize;
      const pa = new Float32Array(256);
      const pb = new Float32Array(256);
      for (let k = 0; k < 40; k++) {
        const sx = ((k * 37) % 97) / 97 * size;
        const sy = ((k * 53) % 89) / 89 * size;
        const gx = ((k * 71 + 13) % 83) / 83 * size;
        const gy = ((k * 29 + 7) % 79) / 79 * size;
        const r = 1.5 + (k % 4) * 0.3;
        const na = findPath(a, sx, sy, gx, gy, r, pa);
        expect(findPath(b, sx, sy, gx, gy, r, pb)).toBe(na);
        expect(pb.subarray(0, na * 2)).toEqual(pa.subarray(0, na * 2));
      }
    });

    it(`${id}: the same bot battle tick by tick`, () => {
      const battle = (map: GridMap) => {
        const w = createWorld(createDefaultConfig(), map, 5);
        const sys = createBotSystem(w);
        const weapons = Object.keys(w.config.weapons);
        const [nb, nr] = BUILTIN_MAPS[id]!.teamSize;
        for (let i = 0; i < nb + nr; i++) {
          const team = i < nb ? TEAM_BLUE : TEAM_RED;
          const s = { x: 0, y: 0, angle: 0 };
          pickSpawn(w, team, 3, null, s);
          addBot(sys, addTank(w, { team, hullId: rngPick(w.rng, PLAYABLE_HULLS), weaponId: rngPick(w.rng, weapons), spawn: s }), botProfile(w.config, 'normal'));
        }
        for (let t = 0; t < 1200; t++) {
          updateBots(sys, w);
          stepWorld(w);
        }
        return w;
      };
      const snap = (w: World) => JSON.stringify(w.tanks.map((t) => [t.x, t.y, t.z, t.angle, t.turretAngle, t.hp, t.alive]));
      expect(snap(battle(loadMap(BUILTIN_MAPS[id]!)))).toBe(snap(battle(legacy(id))));
    });
  }
});
