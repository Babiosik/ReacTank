import type { WeaponConfig } from '../config';
import { wrapAngle } from '../math';
import { rayTankBox, rayTankFootprint } from './box';
import { createRayHit, raycastTerrain } from './raycast';
import type { TankState, World } from './types';

const hit = createRayHit();

/** Result of auto-aim for one discrete shot (reused, no allocation). */
export interface ShotAim {
  /** Normalized horizontal shot direction. */
  dx: number;
  dy: number;
  /** Climb per horizontal meter. */
  slope: number;
  /** Enemy the shot was aimed at, or -1 (plain shot along the turret). */
  targetId: number;
  /** True if horizontal auto-aim turned the shot toward targetId. */
  yawLock: boolean;
}

export function createShotAim(): ShotAim {
  return { dx: 1, dy: 0, slope: 0, targetId: -1, yawLock: false };
}

/** Vertical aim points tried on a target's box: [use center distance?, fraction of box height]. */
const AIM_CANDIDATES: readonly (readonly [boolean, number])[] = [
  [true, 0.5],
  [false, 0.5],
  [true, 0.8],
  [false, 0.85],
  [true, 0.25],
  [false, 0.2],
];

/**
 * Slope at which a shot from (ox, oy, oz) along (dx, dy) hits `t`'s box with
 * no terrain in the way, within the weapon's vertical auto-aim limits around
 * the barrel's own elevation `basePitch` (tilted hull on a ramp / swaying);
 * NaN if there is none. Tries the box center first, then higher and lower
 * points, so a target half hidden behind a plateau edge is still hit where it shows.
 */
export function slopeToward(
  world: World,
  weapon: WeaponConfig,
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  t: TankState,
  maxDist: number,
  basePitch = 0,
): number {
  const tIn = rayTankFootprint(ox, oy, dx, dy, t);
  if (tIn < 0 || tIn > maxDist) return NaN;
  const up = pitchLimit(basePitch + (weapon.autoAimPitch ?? 0));
  const down = -pitchLimit(basePitch - (weapon.autoAimPitchDown ?? weapon.autoAimPitch ?? 0));
  // Distance along the ray closest to the box center (at least the entry).
  let tc = (t.x - ox) * dx + (t.y - oy) * dy;
  if (tc < tIn) tc = tIn;
  let prev = NaN;
  for (let i = 0; i < AIM_CANDIDATES.length; i++) {
    const c = AIM_CANDIDATES[i]!;
    const d = c[0] ? tc : tIn;
    let slope = (t.z + t.bodyHeight * c[1] - oz) / Math.max(d, 0.5);
    if (slope > up) slope = up;
    else if (slope < -down) slope = -down;
    if (slope === prev) continue;
    prev = slope;
    const tt = rayTankBox(ox, oy, oz, dx, dy, slope, t, 0);
    if (tt < 0 || tt > maxDist) continue;
    if (raycastTerrain(world.map, ox, oy, oz, dx, dy, slope, tt, hit)) continue;
    return slope;
  }
  return NaN;
}

/** Slope of an elevation, kept off the vertical. */
function pitchLimit(pitch: number): number {
  return Math.tan(pitch > 1.5 ? 1.5 : pitch < -1.5 ? -1.5 : pitch);
}

/**
 * Auto-aim for a discrete shot fired from (ox, oy, oz) with the barrel at
 * world angle `angle` and elevation `basePitch` (see barrelPose):
 * 1. horizontal: the enemy whose center is within weapon.autoAimYaw of the
 *    turret (smallest offset, then nearest) and can be hit with nothing in the
 *    way gets the shot, aimed at its center;
 * 2. otherwise the shot goes along the barrel, pitched (vertical auto-aim) at
 *    the nearest enemy under the crosshair, or straight along the barrel if
 *    there is none.
 * The vertical window is measured from the barrel, not from the horizon.
 * Pure function of the world: identical for players, bots, server and prediction.
 */
export function aimShot(
  world: World,
  shooter: TankState,
  weapon: WeaponConfig,
  ox: number,
  oy: number,
  oz: number,
  angle: number,
  maxDist: number,
  out: ShotAim,
  basePitch = 0,
): ShotAim {
  const tanks = world.tanks;
  const yaw = weapon.autoAimYaw ?? 0;
  let best: TankState | null = null;
  let bestOff = Infinity;
  let bestDist = Infinity;
  let bestSlope = 0;
  let bestDx = 0;
  let bestDy = 0;

  if (yaw > 0) {
    for (let i = 0; i < tanks.length; i++) {
      const t = tanks[i]!;
      if (!t.alive || t === shooter || t.team === shooter.team) continue;
      const rx = t.x - ox;
      const ry = t.y - oy;
      const d = Math.hypot(rx, ry);
      if (d < 1e-6) continue;
      const off = Math.abs(wrapAngle(Math.atan2(ry, rx) - angle));
      if (off > yaw) continue;
      if (off > bestOff + 1e-9 || (off >= bestOff - 1e-9 && d >= bestDist)) continue;
      const dx = rx / d;
      const dy = ry / d;
      const slope = slopeToward(world, weapon, ox, oy, oz, dx, dy, t, maxDist, basePitch);
      if (slope !== slope) continue; // NaN: blocked or out of reach
      best = t;
      bestOff = off;
      bestDist = d;
      bestSlope = slope;
      bestDx = dx;
      bestDy = dy;
    }
    if (best) {
      out.dx = bestDx;
      out.dy = bestDy;
      out.slope = bestSlope;
      out.targetId = best.id;
      out.yawLock = true;
      return out;
    }
  }

  const dx = Math.cos(angle);
  const dy = Math.sin(angle);
  out.dx = dx;
  out.dy = dy;
  out.slope = basePitch === 0 ? 0 : Math.tan(basePitch);
  out.targetId = -1;
  out.yawLock = false;
  if ((weapon.autoAimPitch ?? 0) <= 0 && (weapon.autoAimPitchDown ?? 0) <= 0) return out;
  // Vertical only: the nearest enemy whose box is under the crosshair.
  let bestT = Infinity;
  for (let i = 0; i < tanks.length; i++) {
    const t = tanks[i]!;
    if (!t.alive || t === shooter || t.team === shooter.team) continue;
    const tIn = rayTankFootprint(ox, oy, dx, dy, t);
    if (tIn < 0 || tIn > maxDist || tIn >= bestT) continue;
    const slope = slopeToward(world, weapon, ox, oy, oz, dx, dy, t, maxDist, basePitch);
    if (slope !== slope) continue;
    bestT = tIn;
    out.slope = slope;
    out.targetId = t.id;
  }
  return out;
}
