import { CLIMB_HEIGHT } from '../constants';
import { cellSurfaceAt, groundHeight, isVoidCell, isWallCell, type GridMap } from '../map';
import type { TankState } from '../sim/types';
import { rngInt, type Rng } from '../rng';

/** Clearance values are capped here; bigger than any hull radius + margin. */
const MAX_CLEARANCE = 4;
/** Sample step when testing whether a hull can drive along a straight segment. */
const SEGMENT_STEP = 0.5;
/** Extra room kept from walls when smoothing paths, so hulls don't scrape corners. */
const SMOOTH_MARGIN = 0.3;
const SQRT2 = Math.SQRT2;
/** Max ground rise between neighboring nav cells (ramps pass, cliffs don't). */
const NAV_STEP = 0.6;
/** Max height change between samples of a straight drive (no cliffs either way). */
const SEGMENT_STEP_HEIGHT = 0.5;
/** Target nav cell size, meters (4 m map cells -> sub 3, 1 m cells -> sub 1). */
const NAV_CELL = 4 / 3;

/** Odd split of a map cell into nav cells of about NAV_CELL meters. */
export function defaultNavSub(cellSize: number): number {
  const sub = Math.max(1, Math.round(cellSize / NAV_CELL));
  return sub % 2 ? sub : sub + 1;
}

/** Radius used for navigation: bots drive along their heading, so half the width plus a margin. */
export function navRadius(t: TankState): number {
  return t.halfWidth + 0.5;
}

/**
 * Navigation grid derived from the map: each map cell is split into
 * `sub` x `sub` nav cells; every nav cell stores its ground height and the
 * distance from its center to the nearest obstacle (wall, or ground too high
 * to climb from there). A cell is passable for a hull of radius r when
 * clearance >= r, so one grid serves every hull size. Edges going up more
 * than NAV_STEP are not allowed (cliffs); ramps are. Going down a cliff is a
 * jump edge (`dropLanding`): from the edge cell straight out to the first cell
 * below with room, since the cells right under a cliff are "near an obstacle"
 * for a hull driving along it, not for one landing there.
 *
 * All A* scratch buffers live here and are reused: pathfinding never allocates.
 * One NavGrid per map; not reentrant (fine — the sim is single-threaded).
 */
export interface NavGrid {
  map: GridMap;
  sub: number;
  width: number;
  height: number;
  /** Nav cell size, meters. */
  cellSize: number;
  clearance: Float32Array;
  /** Distance to the nearest wall only (cliffs ignored): room for a hull landing under a cliff. */
  wallClearance: Float32Array;
  ground: Float32Array;

  // --- A* scratch ---
  g: Float32Array;
  parent: Int32Array;
  /** seen[i] === gen: g/parent valid this search. */
  seen: Uint32Array;
  /** closed[i] === gen: node expanded this search. */
  closed: Uint32Array;
  gen: number;
  heapNode: Int32Array;
  heapF: Float32Array;
  /** Reconstructed node path (goal..start) and its world points. */
  nodes: Int32Array;
  pts: Float32Array;
}

/**
 * `sub` should be odd so nav cell centers land on map cell centers: then a
 * 1-cell corridor has a nav row exactly on its center line.
 */
export function createNavGrid(map: GridMap, sub = defaultNavSub(map.cellSize)): NavGrid {
  const width = map.width * sub;
  const height = map.height * sub;
  const cellSize = map.cellSize / sub;
  const n = width * height;
  const clearance = new Float32Array(n);
  const wallClearance = new Float32Array(n);
  const ground = new Float32Array(n);
  for (let cy = 0; cy < height; cy++) {
    for (let cx = 0; cx < width; cx++) {
      const x = (cx + 0.5) * cellSize;
      const y = (cy + 0.5) * cellSize;
      const z = groundHeight(map, x, y);
      ground[cy * width + cx] = z;
      clearance[cy * width + cx] = obstacleDistance(map, x, y, z, MAX_CLEARANCE);
      wallClearance[cy * width + cx] = wallDistance(map, x, y, MAX_CLEARANCE);
    }
  }
  return {
    map,
    sub,
    width,
    height,
    cellSize,
    clearance,
    wallClearance,
    ground,
    g: new Float32Array(n),
    parent: new Int32Array(n),
    seen: new Uint32Array(n),
    closed: new Uint32Array(n),
    gen: 0,
    // lazy-deletion heap: a node can be pushed once per neighbor improvement
    heapNode: new Int32Array(n * 8),
    heapF: new Float32Array(n * 8),
    nodes: new Int32Array(n),
    pts: new Float32Array((n + 2) * 2),
  };
}

/**
 * Distance from a point at ground height `z` to the nearest obstacle: a wall
 * or hole / void cell (stage 14: bots never drive into the void), or a cell whose ground at its closest point is more than CLIMB_HEIGHT
 * above `z` (same rule as the physics). Capped at `cap`.
 */
export function obstacleDistance(map: GridMap, x: number, y: number, z: number, cap: number): number {
  const cs = map.cellSize;
  const minCx = Math.floor((x - cap) / cs);
  const maxCx = Math.floor((x + cap) / cs);
  const minCy = Math.floor((y - cap) / cs);
  const maxCy = Math.floor((y + cap) / cs);
  let best2 = cap * cap;
  for (let cy = minCy; cy <= maxCy; cy++) {
    for (let cx = minCx; cx <= maxCx; cx++) {
      const left = cx * cs;
      const top = cy * cs;
      const px = x < left ? left : x > left + cs ? left + cs : x;
      const py = y < top ? top : y > top + cs ? top + cs : y;
      if (!isWallCell(map, cx, cy) && !isVoidCell(map, cx, cy) && cellSurfaceAt(map, cx, cy, px, py) <= z + CLIMB_HEIGHT) continue;
      const d2 = (x - px) * (x - px) + (y - py) * (y - py);
      if (d2 < best2) best2 = d2;
    }
  }
  return Math.sqrt(best2);
}

/** Distance from a point to the nearest wall or hole / void cell (0 inside one), capped at `cap`. */
export function wallDistance(map: GridMap, x: number, y: number, cap: number): number {
  const cs = map.cellSize;
  const minCx = Math.floor((x - cap) / cs);
  const maxCx = Math.floor((x + cap) / cs);
  const minCy = Math.floor((y - cap) / cs);
  const maxCy = Math.floor((y + cap) / cs);
  let best2 = cap * cap;
  for (let cy = minCy; cy <= maxCy; cy++) {
    for (let cx = minCx; cx <= maxCx; cx++) {
      if (!isWallCell(map, cx, cy) && !isVoidCell(map, cx, cy)) continue;
      const left = cx * cs;
      const top = cy * cs;
      const dx = x < left ? left - x : x > left + cs ? x - left - cs : 0;
      const dy = y < top ? top - y : y > top + cs ? y - top - cs : 0;
      const d2 = dx * dx + dy * dy;
      if (d2 < best2) best2 = d2;
    }
  }
  return Math.sqrt(best2);
}

export function navIndexAt(nav: NavGrid, x: number, y: number): number {
  const cx = Math.floor(x / nav.cellSize);
  const cy = Math.floor(y / nav.cellSize);
  if (cx < 0 || cy < 0 || cx >= nav.width || cy >= nav.height) return -1;
  return cy * nav.width + cx;
}

function passable(nav: NavGrid, cx: number, cy: number, r: number): boolean {
  if (cx < 0 || cy < 0 || cx >= nav.width || cy >= nav.height) return false;
  return nav.clearance[cy * nav.width + cx]! >= r;
}

/**
 * Cheap pointClear from the precomputed nav grid (the clearance of the nav
 * cell under the point): for scoring many candidate spots at think rate.
 */
export function navClear(nav: NavGrid, x: number, y: number, r: number): boolean {
  const i = navIndexAt(nav, x, y);
  return i >= 0 && nav.clearance[i]! >= r;
}

/** True if a hull of radius `r` standing at (x, y) doesn't overlap an obstacle. */
export function pointClear(nav: NavGrid, x: number, y: number, r: number): boolean {
  return obstacleDistance(nav.map, x, y, groundHeight(nav.map, x, y), r) >= r;
}

/**
 * True if a hull of radius `r` can drive straight from a to b without
 * touching obstacles or going over a ledge (up or down).
 */
export function segmentWalkable(nav: NavGrid, ax: number, ay: number, bx: number, by: number, r: number): boolean {
  const len = Math.hypot(bx - ax, by - ay);
  const steps = Math.max(1, Math.ceil(len / SEGMENT_STEP));
  let prevZ = groundHeight(nav.map, ax, ay);
  for (let k = 0; k <= steps; k++) {
    const t = k / steps;
    const x = ax + (bx - ax) * t;
    const y = ay + (by - ay) * t;
    const z = groundHeight(nav.map, x, y);
    if (Math.abs(z - prevZ) > SEGMENT_STEP_HEIGHT) return false;
    prevZ = z;
    if (obstacleDistance(nav.map, x, y, z, r) < r) return false;
  }
  return true;
}

/**
 * Nearest passable nav cell to (x, y) within `rings` cells, or -1.
 * Used when a tank is pressed against a wall (its own cell may be "blocked").
 */
export function snapToPassable(nav: NavGrid, x: number, y: number, r: number, rings = 4): number {
  const cx0 = Math.floor(x / nav.cellSize);
  const cy0 = Math.floor(y / nav.cellSize);
  if (passable(nav, cx0, cy0, r)) return cy0 * nav.width + cx0;
  let best = -1;
  let bestD2 = Infinity;
  for (let ring = 1; ring <= rings; ring++) {
    for (let cy = cy0 - ring; cy <= cy0 + ring; cy++) {
      for (let cx = cx0 - ring; cx <= cx0 + ring; cx++) {
        if (Math.max(Math.abs(cx - cx0), Math.abs(cy - cy0)) !== ring) continue;
        if (!passable(nav, cx, cy, r)) continue;
        const dx = (cx + 0.5) * nav.cellSize - x;
        const dy = (cy + 0.5) * nav.cellSize - y;
        const d2 = dx * dx + dy * dy;
        if (d2 < bestD2) {
          bestD2 = d2;
          best = cy * nav.width + cx;
        }
      }
    }
    if (best >= 0) return best;
  }
  return -1;
}

/** Random passable point for radius `r` (cell center), written into out[0..1]. False if none found. */
export function randomPassablePoint(nav: NavGrid, rng: Rng, r: number, out: Float32Array | number[]): boolean {
  const n = nav.width * nav.height;
  for (let tries = 0; tries < 64; tries++) {
    const i = rngInt(rng, n);
    if (nav.clearance[i]! >= r + SMOOTH_MARGIN) {
      out[0] = ((i % nav.width) + 0.5) * nav.cellSize;
      out[1] = (Math.floor(i / nav.width) + 0.5) * nav.cellSize;
      return true;
    }
  }
  return false;
}

/**
 * Nav cells a hull of radius `r` can drive to from any of the start points
 * (same moves as findPath: 8 directions, no corner cutting, no climbing a
 * cliff). 1 = reachable. Allocates its result: call once per map, not per tick.
 */
export function reachableCells(nav: NavGrid, starts: readonly { x: number; y: number }[], r: number): Uint8Array {
  const w = nav.width;
  const out = new Uint8Array(w * nav.height);
  const queue = new Int32Array(w * nav.height);
  let head = 0;
  let tail = 0;
  for (const s of starts) {
    const i = snapToPassable(nav, s.x, s.y, r);
    if (i >= 0 && !out[i]) {
      out[i] = 1;
      queue[tail++] = i;
    }
  }
  while (head < tail) {
    const cur = queue[head++]!;
    const cx = cur % w;
    const cy = (cur - cx) / w;
    for (let d = 0; d < 8; d++) {
      const nx = cx + DX[d]!;
      const ny = cy + DY[d]!;
      if (!passable(nav, nx, ny, r)) continue;
      if (d >= 4 && (!passable(nav, nx, cy, r) || !passable(nav, cx, ny, r))) continue;
      const ni = ny * w + nx;
      if (out[ni] || nav.ground[ni]! - nav.ground[cur]! > NAV_STEP) continue;
      out[ni] = 1;
      queue[tail++] = ni;
    }
    for (let d = 0; d < 4; d++) {
      const li = dropLanding(nav, cx, cy, d, r);
      if (li < 0 || out[li]) continue;
      out[li] = 1;
      queue[tail++] = li;
    }
  }
  return out;
}

/**
 * Driving distance (meters) from the nearest start point to every nav cell
 * for a hull of radius `r`, with the moves of `findPath` (8 directions, no
 * corner cutting, ramps, jumps down cliffs at DROP_COST). Infinity =
 * unreachable. Allocates; editor-time map checks, never per tick.
 */
export function navDistances(nav: NavGrid, starts: readonly { x: number; y: number }[], r: number): Float64Array {
  const w = nav.width;
  const n = w * nav.height;
  const dist = new Float64Array(n).fill(Infinity);
  // Plain binary heap with lazy deletion (own arrays: the A* scratch stays untouched).
  let hn = new Int32Array(1024);
  let hf = new Float64Array(1024);
  let size = 0;
  const push = (node: number, f: number) => {
    if (size === hn.length) {
      const nn = new Int32Array(size * 2);
      nn.set(hn);
      hn = nn;
      const nf = new Float64Array(size * 2);
      nf.set(hf);
      hf = nf;
    }
    let i = size++;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (hf[p]! <= f) break;
      hn[i] = hn[p]!;
      hf[i] = hf[p]!;
      i = p;
    }
    hn[i] = node;
    hf[i] = f;
  };
  const pop = (): number => {
    const top = hn[0]!;
    size--;
    if (size > 0) {
      const node = hn[size]!;
      const f = hf[size]!;
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= size) break;
        if (c + 1 < size && hf[c + 1]! < hf[c]!) c++;
        if (hf[c]! >= f) break;
        hn[i] = hn[c]!;
        hf[i] = hf[c]!;
        i = c;
      }
      hn[i] = node;
      hf[i] = f;
    }
    return top;
  };
  for (const s of starts) {
    const i = snapToPassable(nav, s.x, s.y, r);
    if (i >= 0 && dist[i]! > 0) {
      dist[i] = 0;
      push(i, 0);
    }
  }
  const relax = (ni: number, d: number) => {
    if (d < dist[ni]!) {
      dist[ni] = d;
      push(ni, d);
    }
  };
  while (size > 0) {
    const f = hf[0]!;
    const cur = pop();
    if (f > dist[cur]!) continue;
    const cx = cur % w;
    const cy = (cur - cx) / w;
    for (let d = 0; d < 8; d++) {
      const nx = cx + DX[d]!;
      const ny = cy + DY[d]!;
      if (!passable(nav, nx, ny, r)) continue;
      if (d >= 4 && (!passable(nav, nx, cy, r) || !passable(nav, cx, ny, r))) continue;
      const ni = ny * w + nx;
      if (nav.ground[ni]! - nav.ground[cur]! > NAV_STEP) continue;
      relax(ni, f + (d < 4 ? 1 : SQRT2) * nav.cellSize);
    }
    for (let d = 0; d < 4; d++) {
      const li = dropLanding(nav, cx, cy, d, r);
      if (li < 0) continue;
      const lx = li % w;
      const ly = (li - lx) / w;
      relax(li, f + (Math.abs(lx - cx) + Math.abs(ly - cy) + DROP_COST) * nav.cellSize);
    }
  }
  return dist;
}

/** Max ground rise between neighboring nav cells, meters (ramps steeper than this per nav cell block bots). */
export const NAV_MAX_STEP = NAV_STEP;

// ---------------------------------------------------------------- binary heap

function heapPush(nav: NavGrid, size: number, node: number, f: number): number {
  if (size >= nav.heapNode.length) return size; // can't happen for sane maps; drop
  let i = size;
  const hn = nav.heapNode;
  const hf = nav.heapF;
  while (i > 0) {
    const p = (i - 1) >> 1;
    if (hf[p]! <= f) break;
    hn[i] = hn[p]!;
    hf[i] = hf[p]!;
    i = p;
  }
  hn[i] = node;
  hf[i] = f;
  return size + 1;
}

/** Removes the root; caller reads heapNode[0] first. Returns the new size. */
function heapPop(nav: NavGrid, size: number): number {
  const hn = nav.heapNode;
  const hf = nav.heapF;
  size--;
  if (size <= 0) return 0;
  const node = hn[size]!;
  const f = hf[size]!;
  let i = 0;
  for (;;) {
    let c = 2 * i + 1;
    if (c >= size) break;
    if (c + 1 < size && hf[c + 1]! < hf[c]!) c++;
    if (hf[c]! >= f) break;
    hn[i] = hn[c]!;
    hf[i] = hf[c]!;
    i = c;
  }
  hn[i] = node;
  hf[i] = f;
  return size;
}

// ----------------------------------------------------------------------- A*

const DX = [1, -1, 0, 0, 1, 1, -1, -1];
const DY = [0, 0, 1, -1, 1, -1, 1, -1];

/** Extra cost of a jump down a cliff, in nav cells (a ramp of about the same length wins). */
const DROP_COST = 2;

/**
 * Landing cell of a jump from (cx, cy) in orthogonal direction d, or -1: the
 * next cell is more than NAV_STEP lower (a cliff edge); the hull flies on over
 * cells with room from walls (ground not rising again) to the first passable
 * one, at most r + 1 m past the edge.
 */
function dropLanding(nav: NavGrid, cx: number, cy: number, d: number, r: number): number {
  const w = nav.width;
  const sx = DX[d]!;
  const sy = DY[d]!;
  const x1 = cx + sx;
  const y1 = cy + sy;
  if (x1 < 0 || y1 < 0 || x1 >= w || y1 >= nav.height) return -1;
  const low = nav.ground[y1 * w + x1]!;
  if (nav.ground[cy * w + cx]! - low <= NAV_STEP) return -1;
  const reach = Math.ceil((r + 1) / nav.cellSize) + 1;
  for (let k = 1; k <= reach; k++) {
    const x = cx + sx * k;
    const y = cy + sy * k;
    if (x < 0 || y < 0 || x >= w || y >= nav.height) return -1;
    const i = y * w + x;
    if (nav.wallClearance[i]! < r || nav.ground[i]! - low > NAV_STEP) return -1;
    if (nav.clearance[i]! >= r) return i;
  }
  return -1;
}

function octile(ax: number, ay: number, bx: number, by: number): number {
  const dx = Math.abs(ax - bx);
  const dy = Math.abs(ay - by);
  return dx > dy ? dx + (SQRT2 - 1) * dy : dy + (SQRT2 - 1) * dx;
}

/**
 * A* on the nav grid (8 directions, no corner cutting) for a hull of radius
 * `r`, followed by line-of-sight smoothing. Writes waypoints (x, y pairs;
 * start excluded, goal included) into `out` and returns their count, or 0 if
 * there is no path. Allocation-free.
 */
export function findPath(
  nav: NavGrid,
  sx: number,
  sy: number,
  gx: number,
  gy: number,
  r: number,
  out: Float32Array,
): number {
  const maxPoints = out.length >> 1;
  if (maxPoints < 1) return 0;
  const start = snapToPassable(nav, sx, sy, r);
  const goal = snapToPassable(nav, gx, gy, r);
  if (start < 0 || goal < 0) return 0;

  const w = nav.width;
  const cs = nav.cellSize;
  // Exact goal if a hull fits there, else the snapped cell center.
  let goalX = gx;
  let goalY = gy;
  if (!pointClear(nav, gx, gy, r)) {
    goalX = ((goal % w) + 0.5) * cs;
    goalY = (Math.floor(goal / w) + 0.5) * cs;
  }
  if (start === goal || segmentWalkable(nav, sx, sy, goalX, goalY, r + SMOOTH_MARGIN * 0.5)) {
    out[0] = goalX;
    out[1] = goalY;
    return 1;
  }

  const gen = ++nav.gen;
  const { g, parent, seen, closed } = nav;
  const goalCx = goal % w;
  const goalCy = Math.floor(goal / w);
  g[start] = 0;
  parent[start] = -1;
  seen[start] = gen;
  let size = heapPush(nav, 0, start, octile(start % w, Math.floor(start / w), goalCx, goalCy));
  let found = false;

  while (size > 0) {
    const cur = nav.heapNode[0]!;
    size = heapPop(nav, size);
    if (closed[cur] === gen) continue;
    closed[cur] = gen;
    if (cur === goal) {
      found = true;
      break;
    }
    const cx = cur % w;
    const cy = (cur - cx) / w;
    const gc = g[cur]!;
    for (let d = 0; d < 8; d++) {
      const nx = cx + DX[d]!;
      const ny = cy + DY[d]!;
      if (!passable(nav, nx, ny, r)) continue;
      const diagonal = d >= 4;
      // No corner cutting: both orthogonal neighbors must be open.
      if (diagonal && (!passable(nav, nx, cy, r) || !passable(nav, cx, ny, r))) continue;
      const ni = ny * w + nx;
      if (closed[ni] === gen) continue;
      if (nav.ground[ni]! - nav.ground[cur]! > NAV_STEP) continue; // can't climb a cliff
      const ng = gc + (diagonal ? SQRT2 : 1);
      if (seen[ni] === gen && ng >= g[ni]!) continue;
      seen[ni] = gen;
      g[ni] = ng;
      parent[ni] = cur;
      size = heapPush(nav, size, ni, ng + octile(nx, ny, goalCx, goalCy));
    }
    // Jumps down a cliff (orthogonal only).
    for (let d = 0; d < 4; d++) {
      const li = dropLanding(nav, cx, cy, d, r);
      if (li < 0 || closed[li] === gen) continue;
      const lx = li % w;
      const ly = (li - lx) / w;
      const ng = gc + Math.abs(lx - cx) + Math.abs(ly - cy) + DROP_COST;
      if (seen[li] === gen && ng >= g[li]!) continue;
      seen[li] = gen;
      g[li] = ng;
      parent[li] = cur;
      size = heapPush(nav, size, li, ng + octile(lx, ly, goalCx, goalCy));
    }
  }
  if (!found) return 0;

  // Reconstruct goal..start, then lay out world points start..goal.
  const nodes = nav.nodes;
  let count = 0;
  for (let n = goal; n >= 0; n = parent[n]!) nodes[count++] = n;
  const pts = nav.pts;
  pts[0] = sx;
  pts[1] = sy;
  let np = 1;
  // nodes[count-1] is the start cell: skip it, we use the exact start position.
  for (let k = count - 2; k >= 1; k--) {
    const n = nodes[k]!;
    pts[np * 2] = ((n % w) + 0.5) * cs;
    pts[np * 2 + 1] = (Math.floor(n / w) + 0.5) * cs;
    np++;
  }
  pts[np * 2] = goalX;
  pts[np * 2 + 1] = goalY;
  np++;

  return smoothPath(nav, pts, np, r + SMOOTH_MARGIN, out, maxPoints);
}

/** Greedy string-pulling: from each anchor jump to the farthest point still reachable in a straight line. */
function smoothPath(nav: NavGrid, pts: Float32Array, np: number, r: number, out: Float32Array, maxPoints: number): number {
  let written = 0;
  let anchor = 0;
  while (anchor < np - 1 && written < maxPoints) {
    const ax = pts[anchor * 2]!;
    const ay = pts[anchor * 2 + 1]!;
    let j = anchor + 1;
    while (j + 1 < np && segmentWalkable(nav, ax, ay, pts[(j + 1) * 2]!, pts[(j + 1) * 2 + 1]!, r)) j++;
    out[written * 2] = pts[j * 2]!;
    out[written * 2 + 1] = pts[j * 2 + 1]!;
    written++;
    anchor = j;
  }
  if (anchor < np - 1) {
    // Out of room: make sure the last point is still the goal.
    out[(written - 1) * 2] = pts[(np - 1) * 2]!;
    out[(written - 1) * 2 + 1] = pts[(np - 1) * 2 + 1]!;
  }
  return written;
}
