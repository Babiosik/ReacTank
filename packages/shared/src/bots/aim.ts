import { isContinuous, weaponHeals, weaponReach, type WeaponConfig } from '../config';
import { DT } from '../constants';
import { groundHeight } from '../map';
import { slopeToward } from '../sim/autoaim';
import { rayTankBox, tankCenterZ } from '../sim/box';
import { barrelPose, createBarrelPose, pivotX, pivotY } from '../sim/physics';
import { createRayHit, raycastTerrain, terrainLineClear } from '../sim/raycast';
import type { TankState, World } from '../sim/types';

const hit = createRayHit();
const pose = createBarrelPose();

/** Reused result of aim prediction (no allocation). */
export interface AimPoint {
  x: number;
  y: number;
  dist: number;
}

export function createAimPoint(): AimPoint {
  return { x: 0, y: 0, dist: 0 };
}

/** Velocity the target actually moved with during the last tick (includes collisions). */
export function velX(t: TankState): number {
  return (t.x - t.prevX) / DT;
}
export function velY(t: TankState): number {
  return (t.y - t.prevY) / DT;
}

/**
 * Where to aim at `target`, derived only from WeaponConfig:
 * - projectile: intercept point for projectileSpeed (shells start at the muzzle);
 * - hitscan with chargeMs: where the target will be when the charge completes
 *   (uses the remaining charge while charging, since the turret keeps tracking);
 * - cone / beam / instant hitscan: current position, one tick ahead.
 */
export function predictAim(shooter: TankState, target: TankState, weapon: WeaponConfig, out: AimPoint, lead = true): AimPoint {
  // without leading (bot skill below the lead feature) the bot aims where the target is now
  const vx = lead ? velX(target) : 0;
  const vy = lead ? velY(target) : 0;
  let t = DT; // the input is applied next tick
  if (weapon.fire === 'projectile') {
    const speed = weapon.projectileSpeed ?? 50;
    for (let i = 0; i < 4; i++) {
      const px = target.x + vx * t;
      const py = target.y + vy * t;
      const d = Math.hypot(px - shooter.x, py - shooter.y);
      t = DT + Math.max(0, d - weapon.muzzleLength) / speed;
    }
  } else if (weapon.fire === 'hitscan') {
    const charge = shooter.chargeMs > 0 ? shooter.chargeMs : (weapon.chargeMs ?? 0);
    t += charge / 1000;
  }
  out.x = target.x + vx * t;
  out.y = target.y + vy * t;
  out.dist = Math.hypot(out.x - shooter.x, out.y - shooter.y);
  return out;
}

/**
 * True if a shot from `shooter` toward (x, y) reaches `target`: discrete
 * shots use the sim's own vertical auto-aim (the same slope the shell will
 * fly at, in 3D), streams their vertical tolerance; nothing in the terrain in
 * the way, and no ally in the line (unless it IS the target of a heal weapon).
 * Everything is measured from the real barrel (terrain tilt + sway), like the shot.
 */
export function lineOfFireClear(world: World, shooter: TankState, target: TankState, x: number, y: number, weapon: WeaponConfig): boolean {
  barrelPose(shooter, pose);
  const ox = pose.ox;
  const oy = pose.oy;
  const oz = pose.oz;
  const dist = Math.hypot(x - ox, y - oy);
  if (dist < 1e-6) return true;
  const dx = (x - ox) / dist;
  const dy = (y - oy) / dist;
  const reach = Math.max(0, dist - target.radius);
  let slope: number;
  if (isContinuous(weapon)) {
    if (!shotReachesHeight(target, weapon, oz, pose.pitch, dist)) return false;
    slope = (tankCenterZ(target) - oz) / Math.max(dist, 0.5);
  } else {
    // Vertical aim at the target as it stands now (the lead only shifts the line sideways).
    const cd = Math.hypot(target.x - ox, target.y - oy);
    if (cd < 1e-6) return true;
    slope = slopeToward(world, weapon, ox, oy, oz, (target.x - ox) / cd, (target.y - oy) / cd, target, weaponReach(weapon), pose.pitch);
    if (slope !== slope) return false;
  }
  if (raycastTerrain(world.map, ox, oy, oz, dx, dy, slope, reach, hit)) return false;
  if (target.team === shooter.team && !weaponHeals(weapon)) return false;
  const tanks = world.tanks;
  for (let i = 0; i < tanks.length; i++) {
    const o = tanks[i]!;
    if (!o.alive || o === shooter || o === target || o.team !== shooter.team) continue;
    const tt = rayTankBox(ox, oy, oz, dx, dy, slope, o, 0.3);
    if (tt >= 0 && tt < reach) return false;
  }
  return true;
}

/** Whether a stream's vertical tolerance (around the barrel's elevation) covers the target's box at this distance. */
function shotReachesHeight(target: TankState, weapon: WeaponConfig, oz: number, basePitch: number, dist: number): boolean {
  const half = (weapon.coneAngle ?? 0) / 2;
  const up = Math.tan(basePitch + Math.max(weapon.autoAimPitch ?? 0, half));
  const down = -Math.tan(basePitch - Math.max(weapon.autoAimPitchDown ?? weapon.autoAimPitch ?? 0, half));
  const d = Math.max(dist - target.radius, 0.5);
  // Some part of the box must be within reach of the tilted stream.
  return oz + up * d >= target.z && oz - down * d <= target.z + target.bodyHeight;
}

/** Points on a hull's hit box used for line of sight (see sightPoint). */
export const SIGHT_POINTS = 5;

/**
 * Sight sample `i` on `t`'s hit box, written to out[0..2] (x, y, z):
 * 0 = box center; 1/2 = halfway to the front/back; 3/4 = halfway to the
 * left/right side. All inside the box, at 60% of its height.
 */
export function sightPoint(t: TankState, i: number, out: Float32Array): Float32Array {
  const c = Math.cos(t.angle);
  const s = Math.sin(t.angle);
  let f = 0;
  let r = 0;
  if (i === 1) f = t.halfLength * 0.5;
  else if (i === 2) f = -t.halfLength * 0.5;
  else if (i === 3) r = t.halfWidth * 0.5;
  else if (i === 4) r = -t.halfWidth * 0.5;
  out[0] = t.x + c * f - s * r;
  out[1] = t.y + s * f + c * r;
  out[2] = t.z + t.bodyHeight * (i === 0 ? 0.5 : 0.6);
  return out;
}

const SIGHT_TMP = new Float32Array(3);

/** Bit i set = sight point i of `b` is visible from `a`'s muzzle (3D, over the terrain). */
export function sightMask(world: World, a: TankState, b: TankState): number {
  const oz = a.z + a.muzzleHeight;
  const ox = pivotX(a);
  const oy = pivotY(a);
  let mask = 0;
  for (let i = 0; i < SIGHT_POINTS; i++) {
    const p = sightPoint(b, i, SIGHT_TMP);
    if (terrainLineClear(world.map, ox, oy, oz, p[0]!, p[1]!, p[2]!, hit)) mask |= 1 << i;
  }
  return mask;
}

/**
 * A substantial part of the target is visible: its center, or at least three
 * of the four other sight points (e.g. center hidden by a low obstacle). The
 * nose of a hull peeking out of cover does not count.
 */
export function maskVisible(mask: number): boolean {
  if (mask & 1) return true;
  let n = 0;
  for (let m = mask >> 1; m; m >>= 1) n += m & 1;
  return n >= 3;
}

/** Line of sight between two tanks (same 3D rays the shots use). */
export function canSee(world: World, a: TankState, b: TankState): boolean {
  return maskVisible(sightMask(world, a, b));
}

/** Line of sight from a tank's muzzle to a point (at hull height above the ground there). */
export function tankSeesPoint(world: World, a: TankState, x: number, y: number): boolean {
  return terrainLineClear(world.map, pivotX(a), pivotY(a), a.z + a.muzzleHeight, x, y, groundHeight(world.map, x, y) + 1.2, hit);
}
