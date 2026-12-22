import { CLIMB_HEIGHT } from './constants';

export const CELL_EMPTY = 0;
export const CELL_WALL = 1;
/** No ground (stage 14): tanks fall through into the void; shots fly over. */
export const CELL_HOLE = 2;

/** What a wall cell is (the sim treats them all as walls; only the height differs). */
export const WALL_PLAIN = 0;
/** Wall cell that belongs to a catalog object (render draws the object's model, not a wall). */
export const WALL_OBJECT = 1;
/** Cliff cell (stage 14): an unreachable rock ledge, the map's boundary. */
export const WALL_CLIFF = 2;
/** Cell of a procedural house (render draws the house from `houses`). */
export const WALL_HOUSE = 3;

/** A procedural house placed on the map, meters (footprint), `base` = ground under it. */
export interface MapHouseInstance {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  style: string;
  seed: number;
  base: number;
}

/** A placed catalog object, meters (center), `base` = ground under it. */
export interface MapObjectInstance {
  type: string;
  x: number;
  y: number;
  rot: 0 | 90 | 180 | 270;
  base: number;
}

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
  /** Map id ('' for ad-hoc test maps). */
  id: string;
  width: number;
  height: number;
  cellSize: number;
  cells: Uint8Array;
  /** Per wall cell: WALL_PLAIN / WALL_OBJECT (render draws objects from `objects`). */
  wallKind: Uint8Array;
  heights: Float32Array;
  /** Terrain level under every cell, meters (walls, cliffs, houses and holes included: what they stand on / cut through). */
  floor: Float32Array;
  rampDir: Uint8Array;
  rampSlope: Float32Array;
  /** Steepest ramp on the map (climb per meter): how far a grounded tank may sink per meter driven. */
  maxRampSlope: number;
  /** Per cell: ground surface (index into GROUND_SURFACES) for textures. */
  surface: Uint8Array;
  /** Catalog objects placed on the map (their cells are walls with WALL_OBJECT). */
  objects: MapObjectInstance[];
  /** Procedural houses (their cells are walls with WALL_HOUSE). */
  houses: MapHouseInstance[];
  /** No cliffs around the map: out of bounds is the void (tanks drive off and fall), not a wall. */
  openEdges: boolean;
  /** A tank below this height dies (fall into a hole / off the map). */
  killZ: number;
  /** Ground height of holes and the open void (well below killZ, never reached alive). */
  voidZ: number;
  /** Practice targets (TEAM_DUMMY). */
  targetSpawns: Spawn[];
  /** Static targets on the blue team (to test healing). */
  allySpawns: Spawn[];
  /**
   * Spawn zones: [blue, red], one entry per zone cell (its center, facing the
   * map center). Tanks spawn anywhere in their team's zone (sim/spawn.ts).
   */
  zones: [Spawn[], Spawn[]];
  /** Capture the flag bases [blue, red], meters (null: the map has none for that team). */
  flagBases: [MapPoint | null, MapPoint | null];
  /** Control points (stage 16b), sorted by letter; centers in meters. */
  controlPoints: ControlPointDef[];
}

export interface ControlPointDef {
  letter: string;
  x: number;
  y: number;
  /** Circle radius, meters. */
  radius: number;
}

export interface MapPoint {
  x: number;
  y: number;
}

/**
 * Out-of-bounds cells count as walls for shots, sight and navigation, so rays
 * always end; only tank movement on open-edged maps lets a hull leave (`cellBlocks`).
 */
export function isWallCell(map: GridMap, cx: number, cy: number): boolean {
  if (cx < 0 || cy < 0 || cx >= map.width || cy >= map.height) return true;
  return map.cells[cy * map.width + cx] === CELL_WALL;
}

/** Hole cell, or out of bounds on an open-edged map: no ground. */
export function isVoidCell(map: GridMap, cx: number, cy: number): boolean {
  if (cx < 0 || cy < 0 || cx >= map.width || cy >= map.height) return map.openEdges;
  return map.cells[cy * map.width + cx] === CELL_HOLE;
}

export function isWallAt(map: GridMap, x: number, y: number): boolean {
  return isWallCell(map, Math.floor(x / map.cellSize), Math.floor(y / map.cellSize));
}

/**
 * Surface height of cell (cx, cy) at point (x, y); the point is clamped into
 * the cell, so this also gives the height at a cell's edge. Walls report their
 * top, holes the void; out of bounds is an infinitely high wall (or the void
 * on an open-edged map).
 */
export function cellSurfaceAt(map: GridMap, cx: number, cy: number, x: number, y: number): number {
  if (cx < 0 || cy < 0 || cx >= map.width || cy >= map.height) return map.openEdges ? map.voidZ : Infinity;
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

/**
 * Ground under a terrain-hugging shell: over a hole / the void it keeps
 * `over` (the ground it last flew above), so shells fly across holes.
 */
export function hugGroundHeight(map: GridMap, x: number, y: number, over: number): number {
  const cx = Math.floor(x / map.cellSize);
  const cy = Math.floor(y / map.cellSize);
  return isVoidCell(map, cx, cy) ? over : cellSurfaceAt(map, cx, cy, x, y);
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
  if (cx < 0 || cy < 0 || cx >= map.width || cy >= map.height) return !map.openEdges;
  if (map.cells[cy * map.width + cx] === CELL_WALL) return true;
  return cellSurfaceAt(map, cx, cy, px, py) > z + CLIMB_HEIGHT;
}
