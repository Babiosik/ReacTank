import { PLATEAU_HEIGHT } from '../constants';
import { forEachObjectCell, MAP_OBJECTS, type MapObjectDef } from '../config/objects';
import type { GridMap } from '../map';
import { buildGridMap } from './build';
import { LEVEL_CHARS, POINT_LETTERS, upgradeMapData, type LevelHeight, type MapData, type MapRamp, type ModeObject, type PlacedObject, type RampDirName } from './format';

/**
 * ASCII maps -> map files. Used by tests (small inline maps) and kept as the
 * converter the built-in maps came from. Legend: `#` wall, `.` floor, `^`
 * plateau (level 1), ramps by the direction they rise: `R` east, `L` west, `D`
 * south (down the page), `U` north; a run of ramp cells rises from the floor
 * before it to the floor after it. `1` / `2` blue / red spawn zone, `T`
 * practice target, `A` blue static target, `b` / `r` blue / red flag base, `3`..`9`
 * control points A..G (default radius), `H` house, `O` water tower (each
 * connected blob must be exactly one catalog object's footprint).
 */
export interface AsciiMapOptions {
  id?: string;
  name?: string;
  description?: string;
  plateauHeight?: LevelHeight;
  battle?: boolean;
  teamSize?: [number, number];
  wallHeight?: number;
}

const RAMP_CHARS: Record<string, RampDirName> = { R: 'E', L: 'W', D: 'S', U: 'N' };
const RAMP_STEP: Record<RampDirName, [number, number]> = { E: [1, 0], W: [-1, 0], S: [0, 1], N: [0, -1] };
const OBJECT_CHARS: Record<string, string> = { H: 'house', O: 'tower' };
/** The pre-14 catalog house (8 x 8 m): `H` blobs are format 1 house objects, upgraded to procedural houses. */
const ASCII_OBJECTS: Record<string, MapObjectDef> = {
  ...MAP_OBJECTS,
  house: { name: 'house', shape: { kind: 'box', w: 8, h: 8 }, height: 4.6, model: 'block' },
};
const KNOWN = '#.^RLDU12TAHObr3456789';

export function asciiToMapData(rows: readonly string[], cellSize: number, opts: AsciiMapOptions = {}): MapData {
  const height = rows.length;
  const width = rows[0]?.length ?? 0;
  if (height === 0 || width === 0) throw new Error('Empty map');
  rows.forEach((row, y) => {
    if (row.length !== width) throw new Error(`Map row ${y} has length ${row.length}, expected ${width}`);
    for (let x = 0; x < width; x++) if (!KNOWN.includes(row[x]!)) throw new Error(`Unknown map symbol '${row[x]}' at ${x},${y}`);
  });
  const at = (x: number, y: number) => (x < 0 || y < 0 || x >= width || y >= height ? '#' : rows[y]![x]!);
  const isWall = (ch: string) => ch === '#' || ch in OBJECT_CHARS;
  /** Level of a flat floor cell, -1 for walls / ramps / out of bounds. */
  const flat = (x: number, y: number) => {
    const ch = at(x, y);
    return isWall(ch) || ch in RAMP_CHARS ? -1 : ch === '^' ? 1 : 0;
  };

  // Terrain: floor levels; walls stand on the highest flat floor next to them,
  // spread through object blobs (an object's inner cells share its ground).
  const level = new Int8Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) level[y * width + x] = Math.max(0, flat(x, y));
  for (let changed = true; changed; ) {
    changed = false;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (!isWall(at(x, y))) continue;
        let best = level[y * width + x]!;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const ch = at(nx, ny);
          // Plain walls: flat neighbours only; object blobs also share levels inside the blob.
          const v = !isWall(ch) ? Math.max(0, flat(nx, ny)) : ch === at(x, y) && ch in OBJECT_CHARS ? level[ny * width + nx]! : 0;
          if (v > best) best = v;
        }
        if (best !== level[y * width + x]) {
          level[y * width + x] = best;
          changed = true;
        }
      }
    }
  }

  // Ramps: one run per line along the direction, then equal neighbouring runs merge into rectangles.
  const ramps: MapRamp[] = [];
  const used = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const ch = at(x, y);
      const dir = RAMP_CHARS[ch];
      if (!dir || used[y * width + x]) continue;
      const [sx, sy] = RAMP_STEP[dir];
      const along = sx !== 0;
      // Start of this run = first cell going against the direction.
      let x0 = x;
      let y0 = y;
      while (at(x0 - sx, y0 - sy) === ch) {
        x0 -= sx;
        y0 -= sy;
      }
      let len = 1;
      while (at(x0 + sx * len, y0 + sy * len) === ch) len++;
      const from = Math.max(0, flat(x0 - sx, y0 - sy));
      const to = Math.max(0, flat(x0 + sx * len, y0 + sy * len));
      const rx = along ? Math.min(x0, x0 + sx * (len - 1)) : x0;
      const ry = along ? y0 : Math.min(y0, y0 + sy * (len - 1));
      for (let k = 0; k < len; k++) used[(y0 + sy * k) * width + (x0 + sx * k)] = 1;
      const prev = ramps.find(
        (r) =>
          r.dir === dir &&
          r.from === from &&
          r.to === to &&
          (along ? r.x === rx && r.w === len && r.y + r.h === ry : r.y === ry && r.h === len && r.x + r.w === rx),
      );
      if (prev) {
        if (along) prev.h++;
        else prev.w++;
      } else {
        ramps.push(along ? { x: rx, y: ry, w: len, h: 1, dir, from, to } : { x: rx, y: ry, w: 1, h: len, dir, from, to });
      }
      if (from === to) throw new Error(`Ramp at ${x},${y} rises from a level to the same level`);
    }
  }

  // Objects: each 4-connected blob of `H` / `O` becomes one catalog object at its bounding box center.
  const objects: PlacedObject[] = [];
  const seen = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const ch = at(x, y);
      const type = OBJECT_CHARS[ch];
      if (!type || seen[y * width + x]) continue;
      const blob: number[] = [];
      const stack = [y * width + x];
      seen[y * width + x] = 1;
      let minX = x, maxX = x, minY = y, maxY = y;
      while (stack.length) {
        const i = stack.pop()!;
        blob.push(i);
        const cx = i % width;
        const cy = (i - cx) / width;
        minX = Math.min(minX, cx); maxX = Math.max(maxX, cx); minY = Math.min(minY, cy); maxY = Math.max(maxY, cy);
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const nx = cx + dx;
          const ny = cy + dy;
          if (at(nx, ny) !== ch || seen[ny * width + nx]) continue;
          seen[ny * width + nx] = 1;
          stack.push(ny * width + nx);
        }
      }
      const o: PlacedObject = { type, x: (minX + maxX + 1) / 2, y: (minY + maxY + 1) / 2, rot: 0 };
      const cover = new Set<number>();
      forEachObjectCell(ASCII_OBJECTS[type]!, o.x, o.y, 0, cellSize, (cx, cy) => cover.add(cy * width + cx));
      if (cover.size !== blob.length || blob.some((i) => !cover.has(i))) {
        throw new Error(`'${ch}' blob at ${x},${y} is not one ${type} footprint at ${cellSize} m cells`);
      }
      objects.push(o);
    }
  }

  const terrain: string[] = [];
  const walls: string[] = [];
  const zones: string[] = [];
  const targets: { x: number; y: number }[] = [];
  const allies: { x: number; y: number }[] = [];
  const modeObjects: ModeObject[] = [];
  for (let y = 0; y < height; y++) {
    let t = '';
    let w = '';
    let z = '';
    for (let x = 0; x < width; x++) {
      const ch = at(x, y);
      const dir = RAMP_CHARS[ch];
      // A ramp cell's own level: its low end (what the editor paints under it).
      t += LEVEL_CHARS[dir ? ramps.find((r) => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h)!.from : level[y * width + x]!];
      w += ch === '#' ? '#' : '.';
      z += ch === '1' || ch === '2' ? ch : '.';
      if (ch === 'T') targets.push({ x, y });
      if (ch === 'A') allies.push({ x, y });
      if (ch === 'b' || ch === 'r') modeObjects.push({ type: 'flag', team: ch === 'b' ? 0 : 1, x, y });
      if (ch >= '3' && ch <= '9') modeObjects.push({ type: 'point', letter: POINT_LETTERS[ch.charCodeAt(0) - 51]!, x, y });
    }
    terrain.push(t);
    walls.push(w);
    zones.push(z);
  }

  // Written as a format 1 map and upgraded like any old file: border walls -> cliffs, `H` -> procedural houses.
  return upgradeMapData({
    format: 1,
    id: opts.id ?? 'ascii',
    name: opts.name ?? 'ASCII map',
    description: opts.description ?? '',
    width,
    height,
    cellSize,
    battle: opts.battle ?? true,
    teamSize: opts.teamSize ?? [5, 5],
    wallHeight: opts.wallHeight ?? 2.6,
    levels: [
      { height: 0, surface: 'grass' },
      { height: opts.plateauHeight ?? PLATEAU_HEIGHT, surface: 'gravel' },
    ],
    terrain,
    walls,
    zones,
    ramps,
    objects,
    targets,
    allies,
    modeObjects,
  }) as MapData;
}

/** Grid map of an ASCII map (tests); `plateauHeight` = height of `^` cells. */
export function parseMap(rows: readonly string[], cellSize: number, plateauHeight: LevelHeight = PLATEAU_HEIGHT): GridMap {
  return buildGridMap(asciiToMapData(rows, cellSize, { plateauHeight }));
}
