import { CLIMB_HEIGHT } from '../constants';
import { cellSurfaceAt, isVoidCell, isWallCell, type GridMap } from '../map';

export interface RayHit {
  /** Horizontal distance to the hit. */
  dist: number;
  x: number;
  y: number;
  z: number;
  /**
   * Surface normal: (nx, ny, 0) for a vertical face (wall side, cliff, ramp
   * side), (0, 0, 1) for a top surface (ground, plateau, wall top).
   */
  nx: number;
  ny: number;
  nz: number;
}

export function createRayHit(): RayHit {
  return { dist: 0, x: 0, y: 0, z: 0, nx: 0, ny: 0, nz: 0 };
}

/**
 * Grid DDA (Amanatides & Woo). `dx, dy` must be normalized.
 * Returns true and fills `out` if a wall is hit within `maxDist`.
 */
export function raycastGrid(
  map: GridMap,
  ox: number,
  oy: number,
  dx: number,
  dy: number,
  maxDist: number,
  out: RayHit,
): boolean {
  const cs = map.cellSize;
  let cx = Math.floor(ox / cs);
  let cy = Math.floor(oy / cs);

  if (isWallCell(map, cx, cy)) {
    out.dist = 0;
    out.x = ox;
    out.y = oy;
    out.z = 0;
    out.nx = -dx;
    out.ny = -dy;
    out.nz = 0;
    return true;
  }

  const stepX = dx > 0 ? 1 : -1;
  const stepY = dy > 0 ? 1 : -1;
  const tDeltaX = dx !== 0 ? Math.abs(cs / dx) : Infinity;
  const tDeltaY = dy !== 0 ? Math.abs(cs / dy) : Infinity;
  let tMaxX = dx > 0 ? ((cx + 1) * cs - ox) / dx : dx < 0 ? (cx * cs - ox) / dx : Infinity;
  let tMaxY = dy > 0 ? ((cy + 1) * cs - oy) / dy : dy < 0 ? (cy * cs - oy) / dy : Infinity;

  // Out-of-bounds counts as wall, so this always terminates.
  for (;;) {
    let t: number;
    let nx = 0;
    let ny = 0;
    if (tMaxX < tMaxY) {
      t = tMaxX;
      cx += stepX;
      tMaxX += tDeltaX;
      nx = -stepX;
    } else {
      t = tMaxY;
      cy += stepY;
      tMaxY += tDeltaY;
      ny = -stepY;
    }
    if (t > maxDist) return false;
    if (isWallCell(map, cx, cy)) {
      out.dist = t;
      out.x = ox + dx * t;
      out.y = oy + dy * t;
      out.z = 0;
      out.nx = nx;
      out.ny = ny;
      out.nz = 0;
      return true;
    }
  }
}

function setHit(out: RayHit, t: number, ox: number, oy: number, oz: number, dx: number, dy: number, slope: number, nx: number, ny: number, nz: number): true {
  out.dist = t;
  out.x = ox + dx * t;
  out.y = oy + dy * t;
  out.z = oz + slope * t;
  out.nx = nx;
  out.ny = ny;
  out.nz = nz;
  return true;
}

/**
 * Ray vs the height field (walls are boxes up to their top, floors, plateaus
 * and ramps are surfaces). The ray climbs `slope` meters per horizontal meter;
 * `dx, dy` must be normalized; distances are horizontal. Returns true and
 * fills `out` on a hit within `maxDist`.
 */
export function raycastTerrain(
  map: GridMap,
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  slope: number,
  maxDist: number,
  out: RayHit,
): boolean {
  const cs = map.cellSize;
  let cx = Math.floor(ox / cs);
  let cy = Math.floor(oy / cs);
  if (oz < cellSurfaceAt(map, cx, cy, ox, oy) - 1e-4) return setHit(out, 0, ox, oy, oz, dx, dy, slope, -dx, -dy, 0);

  const stepX = dx > 0 ? 1 : -1;
  const stepY = dy > 0 ? 1 : -1;
  const tDeltaX = dx !== 0 ? Math.abs(cs / dx) : Infinity;
  const tDeltaY = dy !== 0 ? Math.abs(cs / dy) : Infinity;
  let tMaxX = dx > 0 ? ((cx + 1) * cs - ox) / dx : dx < 0 ? (cx * cs - ox) / dx : Infinity;
  let tMaxY = dy > 0 ? ((cy + 1) * cs - oy) / dy : dy < 0 ? (cy * cs - oy) / dy : Infinity;
  let t = 0;

  for (;;) {
    // Inside the current cell over [t, tExit]: the surface is a plane, so
    // (ray z - surface z) is linear in t; it starts >= 0.
    const tExit = Math.min(tMaxX, tMaxY, maxDist);
    const xe = ox + dx * tExit;
    const ye = oy + dy * tExit;
    const fEnd = oz + slope * tExit - cellSurfaceAt(map, cx, cy, xe, ye);
    if (fEnd < 0) {
      const xs = ox + dx * t;
      const ys = oy + dy * t;
      const fStart = oz + slope * t - cellSurfaceAt(map, cx, cy, xs, ys);
      const th = fStart <= 0 ? t : t + (fStart / (fStart - fEnd)) * (tExit - t);
      return setHit(out, th, ox, oy, oz, dx, dy, slope, 0, 0, 1);
    }
    if (tExit >= maxDist) return false;

    // Step into the next cell.
    let nx = 0;
    let ny = 0;
    if (tMaxX < tMaxY) {
      t = tMaxX;
      cx += stepX;
      tMaxX += tDeltaX;
      nx = -stepX;
    } else {
      t = tMaxY;
      cy += stepY;
      tMaxY += tDeltaY;
      ny = -stepY;
    }
    // Entering below the new cell's surface = hitting its side face.
    const xs = ox + dx * t;
    const ys = oy + dy * t;
    if (oz + slope * t < cellSurfaceAt(map, cx, cy, xs, ys) - 1e-4) {
      return setHit(out, t, ox, oy, oz, dx, dy, slope, nx, ny, 0);
    }
  }
}

/**
 * 2D march for a terrain-hugging shell: walks the grid along (dx, dy) and
 * stops at the first vertical face it would run into: a wall, or a cell edge
 * where the ground steps UP by more than CLIMB_HEIGHT (a cliff seen from
 * below). Ramps are climbed and ledges dropped off. Holes / the void are
 * flown over at the height of the ground before them (`over` = the ground
 * the shell flies above right now). Fills `out` (dist, x, y, axis normal
 * nx/ny) and returns true on a hit within `maxDist`.
 */
export function raycastHug(
  map: GridMap,
  ox: number,
  oy: number,
  dx: number,
  dy: number,
  maxDist: number,
  out: RayHit,
  over = 0,
): boolean {
  const cs = map.cellSize;
  let cx = Math.floor(ox / cs);
  let cy = Math.floor(oy / cs);
  out.z = 0;
  out.nz = 0;
  if (isWallCell(map, cx, cy)) {
    out.dist = 0;
    out.x = ox;
    out.y = oy;
    // Reflect straight back (both axes flip).
    out.nx = dx > 0 ? -1 : 1;
    out.ny = dy > 0 ? -1 : 1;
    return true;
  }
  const stepX = dx > 0 ? 1 : -1;
  const stepY = dy > 0 ? 1 : -1;
  const tDeltaX = dx !== 0 ? Math.abs(cs / dx) : Infinity;
  const tDeltaY = dy !== 0 ? Math.abs(cs / dy) : Infinity;
  let tMaxX = dx > 0 ? ((cx + 1) * cs - ox) / dx : dx < 0 ? (cx * cs - ox) / dx : Infinity;
  let tMaxY = dy > 0 ? ((cy + 1) * cs - oy) / dy : dy < 0 ? (cy * cs - oy) / dy : Infinity;
  let overVoid = isVoidCell(map, cx, cy);
  for (;;) {
    let t: number;
    let nx = 0;
    let ny = 0;
    const pcx = cx;
    const pcy = cy;
    if (tMaxX < tMaxY) {
      t = tMaxX;
      cx += stepX;
      tMaxX += tDeltaX;
      nx = -stepX;
    } else {
      t = tMaxY;
      cy += stepY;
      tMaxY += tDeltaY;
      ny = -stepY;
    }
    if (t > maxDist) return false;
    const x = ox + dx * t;
    const y = oy + dy * t;
    if (isWallCell(map, cx, cy)) return hugHit(out, t, x, y, nx, ny);
    if (isVoidCell(map, cx, cy)) {
      if (!overVoid) over = cellSurfaceAt(map, pcx, pcy, x, y);
      overVoid = true;
      continue;
    }
    const before = overVoid ? over : cellSurfaceAt(map, pcx, pcy, x, y);
    overVoid = false;
    if (cellSurfaceAt(map, cx, cy, x, y) - before > CLIMB_HEIGHT) {
      out.dist = t;
      out.x = x;
      out.y = y;
      out.nx = nx;
      out.ny = ny;
      return true;
    }
  }
}

/** True if nothing in the terrain blocks the straight segment a -> b. */
function hugHit(out: RayHit, t: number, x: number, y: number, nx: number, ny: number): true {
  out.dist = t;
  out.x = x;
  out.y = y;
  out.nx = nx;
  out.ny = ny;
  return true;
}

export function terrainLineClear(
  map: GridMap,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  out: RayHit,
): boolean {
  const d = Math.hypot(bx - ax, by - ay);
  if (d < 1e-6) return true;
  return !raycastTerrain(map, ax, ay, az, (bx - ax) / d, (by - ay) / d, (bz - az) / d, d, out);
}

/**
 * Distance along a normalized ray to a circle, 0 if the origin is inside,
 * -1 if missed.
 */
export function rayCircle(
  ox: number,
  oy: number,
  dx: number,
  dy: number,
  cx: number,
  cy: number,
  r: number,
): number {
  const fx = ox - cx;
  const fy = oy - cy;
  const c = fx * fx + fy * fy - r * r;
  if (c <= 0) return 0;
  const b = fx * dx + fy * dy;
  if (b > 0) return -1;
  const disc = b * b - c;
  if (disc < 0) return -1;
  return -b - Math.sqrt(disc);
}
