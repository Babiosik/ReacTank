import { CLIMB_HEIGHT, PLATEAU_HEIGHT, WALL_HEIGHT } from './constants';

export const CELL_EMPTY = 0;
export const CELL_WALL = 1;

/** Ramp direction = the direction in which the ramp rises. */
export const RAMP_NONE = 0;
export const RAMP_EAST = 1; // +x
export const RAMP_WEST = 2; // -x
export const RAMP_SOUTH = 3; // +y
export const RAMP_NORTH = 4; // -y

export interface Spawn {
  x: number;
  y: number;
  angle: number;
}

/**
 * Top-down grid map with a height field. World coordinates are (x, y) in
 * meters, z is up; cell (cx, cy) covers [cx*cs, (cx+1)*cs) x [cy*cs, (cy+1)*cs).
 * Rendering maps sim y -> three.js z and sim z -> three.js y.
 *
 * Every cell has a surface: flat floor at `heights[i]`, a ramp rising from
 * `heights[i]` by `rampSlope[i]` per meter in `rampDir[i]`, or a wall whose
 * top is at `heights[i]` (walls always block movement; shots fly over them).
 */
export interface GridMap {
  width: number;
  height: number;
  cellSize: number;
  cells: Uint8Array;
  heights: Float32Array;
  rampDir: Uint8Array;
  rampSlope: Float32Array;
  playerSpawns: Spawn[];
  targetSpawns: Spawn[];
  /** Static targets on the players' team (to test healing). */
  allySpawns: Spawn[];
  /** Enemy bots (team TEAM_BOTS). */
  botSpawns: Spawn[];
  /** Bots on the players' team. */
  allyBotSpawns: Spawn[];
}

const RAMP_CHARS: Record<string, number> = { R: RAMP_EAST, L: RAMP_WEST, D: RAMP_SOUTH, U: RAMP_NORTH };
const RAMP_STEP: Record<number, [number, number]> = {
  [RAMP_EAST]: [1, 0],
  [RAMP_WEST]: [-1, 0],
  [RAMP_SOUTH]: [0, 1],
  [RAMP_NORTH]: [0, -1],
};

/**
 * Legend: `#` wall, `.` floor, `^` plateau (PLATEAU_HEIGHT), ramps by the
 * direction they rise: `R` east, `L` west, `D` south (down the page), `U` north.
 * A run of ramp cells blends linearly between the floor before it and the
 * floor after it. Spawns: `P` player, `T` practice target, `A` allied target,
 * `B` enemy bot, `b` allied bot (all on the floor). Spawns face the map center.
 */
export function parseMap(rows: readonly string[], cellSize: number): GridMap {
  const height = rows.length;
  const width = rows[0]?.length ?? 0;
  if (height === 0 || width === 0) throw new Error('Empty map');
  const n = width * height;
  const cells = new Uint8Array(n);
  const heights = new Float32Array(n);
  const rampDir = new Uint8Array(n);
  const rampSlope = new Float32Array(n);
  const playerSpawns: Spawn[] = [];
  const targetSpawns: Spawn[] = [];
  const allySpawns: Spawn[] = [];
  const botSpawns: Spawn[] = [];
  const allyBotSpawns: Spawn[] = [];
  const centerX = (width * cellSize) / 2;
  const centerY = (height * cellSize) / 2;

  for (let cy = 0; cy < height; cy++) {
    const row = rows[cy]!;
    if (row.length !== width) {
      throw new Error(`Map row ${cy} has length ${row.length}, expected ${width}`);
    }
    for (let cx = 0; cx < width; cx++) {
      const ch = row[cx]!;
      const i = cy * width + cx;
      const x = (cx + 0.5) * cellSize;
      const y = (cy + 0.5) * cellSize;
      const angle = Math.atan2(centerY - y, centerX - x);
      switch (ch) {
        case '#':
          cells[i] = CELL_WALL;
          break;
        case '^':
          heights[i] = PLATEAU_HEIGHT;
          break;
        case 'R':
        case 'L':
        case 'D':
        case 'U':
          rampDir[i] = RAMP_CHARS[ch]!;
          break;
        case 'P':
          playerSpawns.push({ x, y, angle });
          break;
        case 'T':
          targetSpawns.push({ x, y, angle });
          break;
        case 'A':
          allySpawns.push({ x, y, angle });
          break;
        case 'B':
          botSpawns.push({ x, y, angle });
          break;
        case 'b':
          allyBotSpawns.push({ x, y, angle });
          break;
        case '.':
          break;
        default:
          throw new Error(`Unknown map symbol '${ch}' at ${cx},${cy}`);
      }
    }
  }

  // Ramps: find each run along its direction and blend between its ends.
  const flatAt = (cx: number, cy: number) =>
    cx < 0 || cy < 0 || cx >= width || cy >= height || cells[cy * width + cx] === CELL_WALL || rampDir[cy * width + cx]
      ? 0
      : heights[cy * width + cx]!;
  for (let cy = 0; cy < height; cy++) {
    for (let cx = 0; cx < width; cx++) {
      const i = cy * width + cx;
      const dir = rampDir[i]!;
      if (!dir) continue;
      const [sx, sy] = RAMP_STEP[dir]!;
      let back = 0;
      while (rampDir[(cy - sy * (back + 1)) * width + (cx - sx * (back + 1))] === dir) back++;
      let fwd = 0;
      while (rampDir[(cy + sy * (fwd + 1)) * width + (cx + sx * (fwd + 1))] === dir) fwd++;
      const len = back + fwd + 1;
      const low = flatAt(cx - sx * (back + 1), cy - sy * (back + 1));
      const high = flatAt(cx + sx * (fwd + 1), cy + sy * (fwd + 1));
      heights[i] = low + ((high - low) * back) / len;
      rampSlope[i] = (high - low) / (len * cellSize);
    }
  }

  // Wall tops: WALL_HEIGHT above the highest floor next to them.
  for (let cy = 0; cy < height; cy++) {
    for (let cx = 0; cx < width; cx++) {
      const i = cy * width + cx;
      if (cells[i] !== CELL_WALL) continue;
      const base = Math.max(flatAt(cx + 1, cy), flatAt(cx - 1, cy), flatAt(cx, cy + 1), flatAt(cx, cy - 1));
      heights[i] = base + WALL_HEIGHT;
    }
  }

  return {
    width,
    height,
    cellSize,
    cells,
    heights,
    rampDir,
    rampSlope,
    playerSpawns,
    targetSpawns,
    allySpawns,
    botSpawns,
    allyBotSpawns,
  };
}

/** Out-of-bounds cells count as walls, so nothing ever leaves the map. */
export function isWallCell(map: GridMap, cx: number, cy: number): boolean {
  if (cx < 0 || cy < 0 || cx >= map.width || cy >= map.height) return true;
  return map.cells[cy * map.width + cx] === CELL_WALL;
}

export function isWallAt(map: GridMap, x: number, y: number): boolean {
  return isWallCell(map, Math.floor(x / map.cellSize), Math.floor(y / map.cellSize));
}

/**
 * Surface height of cell (cx, cy) at point (x, y); the point is clamped into
 * the cell, so this also gives the height at a cell's edge. Walls report their
 * top; out of bounds is an infinitely high wall.
 */
export function cellSurfaceAt(map: GridMap, cx: number, cy: number, x: number, y: number): number {
  if (cx < 0 || cy < 0 || cx >= map.width || cy >= map.height) return Infinity;
  const i = cy * map.width + cx;
  const dir = map.rampDir[i]!;
  const h = map.heights[i]!;
  if (!dir) return h;
  const cs = map.cellSize;
  const left = cx * cs;
  const top = cy * cs;
  let u: number;
  if (dir === RAMP_EAST) u = x - left;
  else if (dir === RAMP_WEST) u = left + cs - x;
  else if (dir === RAMP_SOUTH) u = y - top;
  else u = top + cs - y;
  if (u < 0) u = 0;
  else if (u > cs) u = cs;
  return h + map.rampSlope[i]! * u;
}

/** Ground (or wall top) height at a world point. */
export function groundHeight(map: GridMap, x: number, y: number): number {
  return cellSurfaceAt(map, Math.floor(x / map.cellSize), Math.floor(y / map.cellSize), x, y);
}

/**
 * True if cell (cx, cy) blocks a hull standing at height `z`, judged at the
 * cell's point (px, py) closest to the hull: walls always block; ground blocks
 * when it is more than CLIMB_HEIGHT above the hull (a cliff seen from below).
 * Lower ground never blocks: tanks can drive off ledges.
 */
export function cellBlocks(map: GridMap, cx: number, cy: number, px: number, py: number, z: number): boolean {
  if (isWallCell(map, cx, cy)) return true;
  return cellSurfaceAt(map, cx, cy, px, py) > z + CLIMB_HEIGHT;
}

/**
 * Spawns of a team in team matches: team 0 = `P` then `b`, team 1 = `B`.
 * The order is stable, so seat i always spawns at the same place.
 */
export function teamSpawns(map: GridMap, team: number): Spawn[] {
  return team === 0 ? [...map.playerSpawns, ...map.allyBotSpawns] : map.botSpawns;
}
