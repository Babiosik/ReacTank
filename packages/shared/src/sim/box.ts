import { tiltPad } from './physics';
import type { TankState } from './types';

/**
 * Tank hit box: an oriented box (OBB) along the hull heading, upright,
 * from z to z + bodyHeight. A hull tilted on a ramp or swaying gets the box
 * stretched vertically by tiltPad (its ends rise / sink by halfLength * sin
 * pitch), so a tilted tank is never missed through; the extra margin is a few
 * dozen centimeters at the box ends. Rays are parameterized by HORIZONTAL distance t:
 * point(t) = (ox + dx*t, oy + dy*t, oz + slope*t), with (dx, dy) normalized.
 */

/**
 * Horizontal distance at which the ray enters the tank's box (inflated by
 * `pad`), 0 if it starts inside, -1 if it misses.
 */
export function rayTankBox(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  slope: number,
  t: TankState,
  pad: number,
): number {
  const c = Math.cos(t.angle);
  const s = Math.sin(t.angle);
  const rx = ox - t.x;
  const ry = oy - t.y;
  const lx = rx * c + ry * s;
  const ly = -rx * s + ry * c;
  const ldx = dx * c + dy * s;
  const ldy = -dx * s + dy * c;
  let tmin = 0;
  let tmax = Infinity;

  // slab x (along heading)
  let e = t.halfLength + pad;
  if (Math.abs(ldx) < 1e-9) {
    if (lx < -e || lx > e) return -1;
  } else {
    let a = (-e - lx) / ldx;
    let b = (e - lx) / ldx;
    if (a > b) [a, b] = [b, a];
    if (a > tmin) tmin = a;
    if (b < tmax) tmax = b;
    if (tmin > tmax) return -1;
  }
  // slab y (across)
  e = t.halfWidth + pad;
  if (Math.abs(ldy) < 1e-9) {
    if (ly < -e || ly > e) return -1;
  } else {
    let a = (-e - ly) / ldy;
    let b = (e - ly) / ldy;
    if (a > b) [a, b] = [b, a];
    if (a > tmin) tmin = a;
    if (b < tmax) tmax = b;
    if (tmin > tmax) return -1;
  }
  // slab z
  const tp = tiltPad(t);
  const z0 = t.z - pad - tp;
  const z1 = t.z + t.bodyHeight + pad + tp;
  if (Math.abs(slope) < 1e-9) {
    if (oz < z0 || oz > z1) return -1;
  } else {
    let a = (z0 - oz) / slope;
    let b = (z1 - oz) / slope;
    if (a > b) [a, b] = [b, a];
    if (a > tmin) tmin = a;
    if (b < tmax) tmax = b;
    if (tmin > tmax) return -1;
  }
  return tmin;
}

/** Same as rayTankBox, ignoring height (the footprint only). Returns entry distance or -1. */
export function rayTankFootprint(ox: number, oy: number, dx: number, dy: number, t: TankState): number {
  return rayTankBox(ox, oy, t.z + t.bodyHeight * 0.5, dx, dy, 0, t, 0);
}

/** 3D distance from a point to the tank's box (0 inside). */
export function distToTankBox(x: number, y: number, z: number, t: TankState): number {
  const c = Math.cos(t.angle);
  const s = Math.sin(t.angle);
  const rx = x - t.x;
  const ry = y - t.y;
  const lx = Math.abs(rx * c + ry * s) - t.halfLength;
  const ly = Math.abs(-rx * s + ry * c) - t.halfWidth;
  const tp = tiltPad(t);
  const z0 = t.z - tp;
  const z1 = t.z + t.bodyHeight + tp;
  const lz = z < z0 ? z0 - z : z > z1 ? z - z1 : 0;
  const ex = lx > 0 ? lx : 0;
  const ey = ly > 0 ? ly : 0;
  return Math.sqrt(ex * ex + ey * ey + lz * lz);
}

/** Z of the box center. */
export function tankCenterZ(t: TankState): number {
  return t.z + t.bodyHeight * 0.5;
}
