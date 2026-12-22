import { HULLS } from '../config';
import { forEachObjectCell, MAP_OBJECTS } from '../config/objects';
import type { HullConfig } from '../config/types';
import { CELL_HOLE, CELL_WALL, RAMP_EAST, RAMP_NORTH, RAMP_SOUTH, RAMP_WEST, WALL_CLIFF, WALL_HOUSE, WALL_OBJECT, type GridMap, type MapHouseInstance, type MapObjectInstance, type MapPoint, type Spawn } from '../map';
import { designHouse } from './houses';
import { GROUND_SURFACES, LEVEL_CHARS, levelHeight, POINT_RADIUS, rampStep, type MapData, type RampDirName } from './format';

/** Default killZ: this far below the lowest level. */
export const FALL_MARGIN = 6;
/** Holes / the void sit this far below killZ (a falling tank dies long before). */
const VOID_DEPTH = 40;

const RAMP_CODE: Record<RampDirName, number> = { E: RAMP_EAST, W: RAMP_WEST, S: RAMP_SOUTH, N: RAMP_NORTH };

/**
 * The sim's grid map of a map file (allocates; once per battle). Level heights
 * "from a hull" are resolved from `hulls` (the active config's). Expects a map
 * that passed `parseMapData`.
 *
 * - floor cell: its level's height; ramp cell: blends linearly along the ramp
 *   from its `from` level to its `to` level;
 * - wall / object / cliff / house cell: top = its terrain level + the wall's /
 *   object's / cliff's / house's height; hole cell: ground at `voidZ`;
 * - spawn zone cells (not blocked) in row-major order, facing the map center.
 */
export function buildGridMap(data: MapData, hulls: Record<string, HullConfig> = HULLS): GridMap {
  const { width, height, cellSize: cs } = data;
  const n = width * height;
  const cells = new Uint8Array(n);
  const wallKind = new Uint8Array(n);
  const heights = new Float32Array(n);
  const floor = new Float32Array(n);
  const rampDir = new Uint8Array(n);
  const rampSlope = new Float32Array(n);
  const surface = new Uint8Array(n);
  const wallTop = new Float32Array(n);
  const levels = data.levels.map((l) => levelHeight(l.height, hulls));
  const levelSurface = data.levels.map((l) => GROUND_SURFACES.indexOf(l.surface));
  const killZ = data.killZ ?? Math.min(...levels) - FALL_MARGIN;
  const voidZ = killZ - VOID_DEPTH;

  for (let y = 0; y < height; y++) {
    const row = data.terrain[y]!;
    const walls = data.walls[y]!;
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const lv = LEVEL_CHARS.indexOf(row[x]!);
      heights[i] = levels[lv]!;
      floor[i] = levels[lv]!;
      surface[i] = levelSurface[lv]!;
      const ch = walls[x];
      if (ch === '#') {
        cells[i] = CELL_WALL;
        wallTop[i] = data.wallHeight;
      } else if (ch === '^') {
        cells[i] = CELL_WALL;
        wallKind[i] = WALL_CLIFF;
        wallTop[i] = data.cliffHeight;
      } else if (ch === 'o') {
        cells[i] = CELL_HOLE;
        heights[i] = voidZ;
      }
    }
  }

  for (const r of data.ramps) {
    const [sx, sy] = rampStep(r.dir);
    const len = sx ? r.w : r.h;
    const low = levels[r.from]!;
    const high = levels[r.to]!;
    const slope = (high - low) / (len * cs);
    for (let y = r.y; y < r.y + r.h; y++) {
      for (let x = r.x; x < r.x + r.w; x++) {
        const i = y * width + x;
        if (cells[i] !== 0) continue;
        // Cells of the ramp before this one along its direction.
        const back = sx > 0 ? x - r.x : sx < 0 ? r.x + r.w - 1 - x : sy > 0 ? y - r.y : r.y + r.h - 1 - y;
        rampDir[i] = RAMP_CODE[r.dir];
        heights[i] = low + ((high - low) * back) / len;
        rampSlope[i] = slope;
      }
    }
  }

  const objects: MapObjectInstance[] = [];
  for (const o of data.objects) {
    const def = MAP_OBJECTS[o.type]!;
    let base = -Infinity;
    forEachObjectCell(def, o.x, o.y, o.rot, cs, (cx, cy) => {
      const i = cy * width + cx;
      // Ground under the object: its level (a ramp under it counts as its low end).
      const ground = levels[LEVEL_CHARS.indexOf(data.terrain[cy]![cx]!)]!;
      base = Math.max(base, ground);
      cells[i] = CELL_WALL;
      wallKind[i] = WALL_OBJECT;
      wallTop[i] = Math.max(wallTop[i]!, def.height);
      rampDir[i] = 0;
      rampSlope[i] = 0;
    });
    objects.push({ type: o.type, x: o.x * cs, y: o.y * cs, rot: o.rot, base: base === -Infinity ? 0 : base });
  }

  const houses: MapHouseInstance[] = [];
  for (const hs of data.houses) {
    const top = designHouse(hs.style, hs.seed, hs.w * cs, hs.h * cs).top;
    let base = -Infinity;
    for (let y = hs.y; y < hs.y + hs.h; y++) {
      for (let x = hs.x; x < hs.x + hs.w; x++) {
        const i = y * width + x;
        base = Math.max(base, levels[LEVEL_CHARS.indexOf(data.terrain[y]![x]!)]!);
        cells[i] = CELL_WALL;
        wallKind[i] = WALL_HOUSE;
        wallTop[i] = top;
      }
    }
    houses.push({ x0: hs.x * cs, y0: hs.y * cs, x1: (hs.x + hs.w) * cs, y1: (hs.y + hs.h) * cs, style: hs.style, seed: hs.seed, base });
  }

  // Wall / object / house tops: the ground they stand on + their height.
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (cells[i] !== CELL_WALL) continue;
      rampDir[i] = 0;
      rampSlope[i] = 0;
      heights[i] = levels[LEVEL_CHARS.indexOf(data.terrain[y]![x]!)]! + wallTop[i]!;
    }
  }

  const centerX = (width * cs) / 2;
  const centerY = (height * cs) / 2;
  const spawnAt = (cx: number, cy: number): Spawn => {
    const x = (cx + 0.5) * cs;
    const y = (cy + 0.5) * cs;
    return { x, y, angle: Math.atan2(centerY - y, centerX - x) };
  };
  const zones: [Spawn[], Spawn[]] = [[], []];
  for (let y = 0; y < height; y++) {
    const row = data.zones[y]!;
    for (let x = 0; x < width; x++) {
      const z = row[x]!;
      if (z === '.' || cells[y * width + x] !== 0) continue;
      zones[z === '1' ? 0 : 1].push(spawnAt(x, y));
    }
  }

  return {
    id: data.id,
    width,
    height,
    cellSize: cs,
    cells,
    wallKind,
    heights,
    floor,
    rampDir,
    rampSlope,
    maxRampSlope: rampSlope.reduce((m, v) => Math.max(m, Math.abs(v)), 0),
    surface,
    objects,
    houses,
    openEdges: data.openEdges,
    killZ,
    voidZ,
    targetSpawns: data.targets.map((p) => spawnAt(p.x, p.y)),
    allySpawns: data.allies.map((p) => spawnAt(p.x, p.y)),
    zones,
    flagBases: [0, 1].map((team) => {
      const o = (data.modeObjects ?? []).find((m) => m.type === 'flag' && m.team === team);
      return o ? { x: (o.x + 0.5) * cs, y: (o.y + 0.5) * cs } : null;
    }) as [MapPoint | null, MapPoint | null],
    controlPoints: (data.modeObjects ?? [])
      .flatMap((o) => (o.type === 'point' ? [{ letter: o.letter, x: (o.x + 0.5) * cs, y: (o.y + 0.5) * cs, radius: o.radius ?? POINT_RADIUS }] : []))
      .sort((a, b) => (a.letter < b.letter ? -1 : a.letter > b.letter ? 1 : 0)),
  };
}
