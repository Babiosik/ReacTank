import { cellBlocks, isWallCell, type GridMap } from '../map';
import type { TankState } from './types';

interface Body {
  x: number;
  y: number;
}

/**
 * Pushes a circle out of wall cells. Returns true if it touched any wall.
 * (Kept for simple bodies; tanks use the OBB version below.)
 */
export function resolveCircleVsGrid(map: GridMap, body: Body, r: number): boolean {
  const cs = map.cellSize;
  let x = body.x;
  let y = body.y;
  let collided = false;

  for (let iter = 0; iter < 3; iter++) {
    let moved = false;
    const minCx = Math.floor((x - r) / cs);
    const maxCx = Math.floor((x + r) / cs);
    const minCy = Math.floor((y - r) / cs);
    const maxCy = Math.floor((y + r) / cs);

    for (let cy = minCy; cy <= maxCy; cy++) {
      for (let cx = minCx; cx <= maxCx; cx++) {
        if (!isWallCell(map, cx, cy)) continue;
        const left = cx * cs;
        const top = cy * cs;
        const px = x < left ? left : x > left + cs ? left + cs : x;
        const py = y < top ? top : y > top + cs ? top + cs : y;
        const dx = x - px;
        const dy = y - py;
        const d2 = dx * dx + dy * dy;
        if (d2 >= r * r) continue;

        if (d2 > 1e-12) {
          const d = Math.sqrt(d2);
          const push = r - d;
          x += (dx / d) * push;
          y += (dy / d) * push;
        } else {
          const pl = x - left;
          const pr = left + cs - x;
          const pt = y - top;
          const pb = top + cs - y;
          const m = Math.min(pl, pr, pt, pb);
          if (m === pl) x = left - r;
          else if (m === pr) x = left + cs + r;
          else if (m === pt) y = top - r;
          else y = top + cs + r;
        }
        moved = true;
      }
    }
    if (!moved) break;
    collided = true;
  }

  body.x = x;
  body.y = y;
  return collided;
}

/**
 * Pushes a tank's oriented box out of blocking cells (walls, and cliffs
 * higher than CLIMB_HEIGHT above the tank). Separating-axis test against each
 * cell; faces shared with another blocking cell are ignored so the box slides
 * along flat walls without snagging on cell seams. Returns true on contact.
 */
export function resolveTankVsGrid(map: GridMap, t: TankState): boolean {
  const cs = map.cellSize;
  const h = cs / 2;
  const c = Math.cos(t.angle);
  const s = Math.sin(t.angle);
  const ac = Math.abs(c);
  const as = Math.abs(s);
  const hl = t.halfLength;
  const hw = t.halfWidth;
  // AABB half extents of the box.
  const ex = ac * hl + as * hw;
  const ey = as * hl + ac * hw;
  // Half extent of a cell projected on the box axes.
  const ecell = h * (ac + as);
  let x = t.x;
  let y = t.y;
  let collided = false;

  for (let iter = 0; iter < 4; iter++) {
    let moved = false;
    const minCx = Math.floor((x - ex) / cs);
    const maxCx = Math.floor((x + ex) / cs);
    const minCy = Math.floor((y - ey) / cs);
    const maxCy = Math.floor((y + ey) / cs);
    for (let cy = minCy; cy <= maxCy; cy++) {
      for (let cx = minCx; cx <= maxCx; cx++) {
        const left = cx * cs;
        const top = cy * cs;
        const px = x < left ? left : x > left + cs ? left + cs : x;
        const py = y < top ? top : y > top + cs ? top + cs : y;
        if (!cellBlocks(map, cx, cy, px, py, t.z)) continue;
        const dx = x - (left + h);
        const dy = y - (top + h);

        let best = ex + h - Math.abs(dx);
        if (best <= 0) continue;
        const peny = ey + h - Math.abs(dy);
        if (peny <= 0) continue;
        const du = dx * c + dy * s;
        const penu = hl + ecell - Math.abs(du);
        if (penu <= 0) continue;
        const dv = -dx * s + dy * c;
        const penv = hw + ecell - Math.abs(dv);
        if (penv <= 0) continue;

        // Seam rejection: a face backed by another blocking cell can't push.
        const sx = dx >= 0 ? 1 : -1;
        const sy = dy >= 0 ? 1 : -1;
        let penx = best;
        if (cellBlocks(map, cx + sx, cy, sx > 0 ? left + cs : left, py, t.z)) penx = Infinity;
        let penyy = peny;
        if (cellBlocks(map, cx, cy + sy, px, sy > 0 ? top + cs : top, t.z)) penyy = Infinity;

        let mx = 0;
        let my = 0;
        best = Infinity;
        if (penx < best) {
          best = penx;
          mx = sx * penx;
          my = 0;
        }
        if (penyy < best) {
          best = penyy;
          mx = 0;
          my = sy * penyy;
        }
        if (penu < best) {
          best = penu;
          const k = du >= 0 ? penu : -penu;
          mx = c * k;
          my = s * k;
        }
        if (penv < best) {
          best = penv;
          const k = dv >= 0 ? penv : -penv;
          mx = -s * k;
          my = c * k;
        }
        if (best === Infinity) continue;
        x += mx;
        y += my;
        moved = true;
      }
    }
    if (!moved) break;
    collided = true;
  }
  t.x = x;
  t.y = y;
  return collided;
}

/**
 * Separates one overlapping pair (SAT, 4 axes). `moveA` / `moveB` say which
 * side actually gets pushed (client prediction moves only its own tank);
 * the split is the same either way, so a predicted tank lands exactly where
 * the server puts it when the other tank stands still.
 */
function separatePair(a: TankState, b: TankState, moveA: boolean, moveB: boolean): void {
  if (!a.alive || !b.alive || (a.isStatic && b.isStatic)) return;
  // Different levels (plateau vs below) don't touch.
  if (a.z + a.bodyHeight <= b.z || b.z + b.bodyHeight <= a.z) return;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const ra = a.halfLength + a.halfWidth;
  const rb = b.halfLength + b.halfWidth;
  if (dx * dx + dy * dy >= (ra + rb) * (ra + rb)) return;
  const ca = Math.cos(a.angle);
  const sa = Math.sin(a.angle);
  const cb = Math.cos(b.angle);
  const sb = Math.sin(b.angle);

  let best = Infinity;
  let nx = 0;
  let ny = 0;
  // Axes: a.u, a.v, b.u, b.v
  for (let k = 0; k < 4; k++) {
    const axx = k === 0 ? ca : k === 1 ? -sa : k === 2 ? cb : -sb;
    const axy = k === 0 ? sa : k === 1 ? ca : k === 2 ? sb : cb;
    const projA = a.halfLength * Math.abs(ca * axx + sa * axy) + a.halfWidth * Math.abs(-sa * axx + ca * axy);
    const projB = b.halfLength * Math.abs(cb * axx + sb * axy) + b.halfWidth * Math.abs(-sb * axx + cb * axy);
    const d = dx * axx + dy * axy;
    const pen = projA + projB - Math.abs(d);
    if (pen <= 0) return;
    if (pen < best) {
      best = pen;
      const sgn = d >= 0 ? 1 : -1;
      nx = axx * sgn;
      ny = axy * sgn;
    }
  }
  const wa = a.isStatic ? 0 : b.isStatic ? 1 : 0.5;
  const wb = 1 - wa;
  if (moveA) {
    a.x -= nx * best * wa;
    a.y -= ny * best * wa;
  }
  if (moveB) {
    b.x += nx * best * wb;
    b.y += ny * best * wb;
  }
}

/** Separates overlapping tank boxes (SAT, 4 axes). Static bodies are immovable. */
export function resolveTankPairs(tanks: TankState[]): void {
  for (let i = 0; i < tanks.length; i++) {
    for (let j = i + 1; j < tanks.length; j++) separatePair(tanks[i]!, tanks[j]!, true, true);
  }
}

/**
 * Pushes only `self` out of the other tanks (which stay put), visiting pairs
 * in the same order as resolveTankPairs. Used by client-side prediction.
 */
export function resolveTankAgainst(tanks: TankState[], self: TankState): void {
  const si = tanks.indexOf(self);
  for (let i = 0; i < tanks.length; i++) {
    if (i === si) continue;
    if (i < si) separatePair(tanks[i]!, self, false, true);
    else separatePair(self, tanks[i]!, true, false);
  }
}
