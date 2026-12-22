import type { HullConfig } from '../config';
import { DT } from '../constants';
import { groundHeight, type GridMap } from '../map';
import type { TankState } from './types';

/**
 * Hull physics that affect movement and shooting (stage 8.1): ground contact
 * on ramps, terrain tilt, suspension sway, pushes. Pure and allocation-free;
 * the server, client prediction and bots run exactly this code.
 *
 * Hull frame: forward F = (cos a, sin a), right R = (-sin a, cos a) (steering
 * right increases the angle). Pitch > 0 = nose up, roll > 0 = left side up.
 */

export const DEFAULT_MASS = 1;
export const DEFAULT_GRIP = 16;
/** turnAccel default = turnRate * this. */
export const DEFAULT_TURN_ACCEL_K = 10;
export const DEFAULT_STIFFNESS = 90;
export const DEFAULT_DAMPING = 11;

/** Sway per unit of hull acceleration (m/s^2), before the spring: equilibrium = gain * accel / (mass * stiffness). */
export const SWAY_ACCEL_GAIN = 0.25;
/** Sway rate kick (rad/s) per m/s of push (after dividing by mass). */
export const SWAY_KICK = 0.2;
/** Sway never exceeds this (radians), so nothing can flip a tank. */
export const MAX_SWAY = 0.2;
/** Terrain tilt follows the ground with this per-tick smoothing (~100 ms). */
const TILT_SMOOTH = 1 - Math.exp(-DT * 10);
/** A step down larger than this per tick is a ledge even on the steepest ramp (meters on top of slope * distance). */
export const GROUND_STICK_MARGIN = 0.05;
/** Ground samples differing by more than this are a cliff under an edge, not a slope (ignored for tilt). */
const TILT_CLIFF = 1.5;

export function hullMass(h: HullConfig): number {
  return h.mass ?? DEFAULT_MASS;
}

/** Suspension spring-damper for one tick; `accelLong` = drive acceleration along the hull (m/s^2). */
export function updateSway(tank: TankState, hull: HullConfig, accelLong: number, dt: number): void {
  const k = hull.suspensionStiffness ?? DEFAULT_STIFFNESS;
  const c = hull.suspensionDamping ?? DEFAULT_DAMPING;
  const g = SWAY_ACCEL_GAIN / tank.mass;
  // Accelerating squats the rear (nose up); turning leans outward (right turn: left side down).
  const ep = g * accelLong;
  const er = -g * tank.speed * tank.angVel;
  tank.swayPitchVel += (-k * tank.swayPitch - c * tank.swayPitchVel + ep) * dt;
  tank.swayRollVel += (-k * tank.swayRoll - c * tank.swayRollVel + er) * dt;
  tank.swayPitch += tank.swayPitchVel * dt;
  tank.swayRoll += tank.swayRollVel * dt;
  clampSway(tank);
}

function clampSway(t: TankState): void {
  if (t.swayPitch > MAX_SWAY) {
    t.swayPitch = MAX_SWAY;
    if (t.swayPitchVel > 0) t.swayPitchVel = 0;
  } else if (t.swayPitch < -MAX_SWAY) {
    t.swayPitch = -MAX_SWAY;
    if (t.swayPitchVel < 0) t.swayPitchVel = 0;
  }
  if (t.swayRoll > MAX_SWAY) {
    t.swayRoll = MAX_SWAY;
    if (t.swayRollVel > 0) t.swayRollVel = 0;
  } else if (t.swayRoll < -MAX_SWAY) {
    t.swayRoll = -MAX_SWAY;
    if (t.swayRollVel < 0) t.swayRollVel = 0;
  }
}

/**
 * Pushes a tank by `amount` m/s (at mass 1) along the horizontal unit vector
 * (dirX, dirY): adds forward / sideways speed and kicks the suspension (the
 * hull rocks away from the push). Static tanks are never pushed.
 */
export function pushTank(t: TankState, dirX: number, dirY: number, amount: number): void {
  if (t.isStatic || !t.alive || amount <= 0) return;
  const dv = amount / t.mass;
  const c = Math.cos(t.angle);
  const s = Math.sin(t.angle);
  const pf = dirX * c + dirY * s;
  const pr = -dirX * s + dirY * c;
  t.speed += dv * pf;
  t.sideSpeed += dv * pr;
  // Pushed forward: the top goes forward, the nose dips. Pushed right: the right side dips.
  t.swayPitchVel -= SWAY_KICK * dv * pf;
  t.swayRollVel += SWAY_KICK * dv * pr;
}

/**
 * Ground contact after horizontal movement. A grounded tank sticks to lower
 * ground when the drop fits the steepest ramp over the distance it moved
 * (driving down a ramp, forward or in reverse); a bigger drop is a ledge and
 * starts a fall. Higher ground (climbing) always lifts the tank onto it.
 */
export function updateVertical(map: GridMap, t: TankState, gravity: number, dt: number): void {
  const g = groundHeight(map, t.x, t.y);
  if (t.grounded) {
    const moved = Math.hypot(t.x - t.prevX, t.y - t.prevY);
    if (t.z - g <= map.maxRampSlope * moved + GROUND_STICK_MARGIN) {
      t.z = g;
      t.vz = 0;
      return;
    }
    t.grounded = false;
  }
  if (t.z > g) {
    t.vz -= gravity * dt;
    t.z += t.vz * dt;
    if (t.z > g) return;
  }
  t.z = g;
  t.vz = 0;
  t.grounded = true;
}

/**
 * Terrain tilt from 4 ground samples at the box edges (cliffs under an edge
 * are ignored), smoothed; levels out while falling. `snap`: take the slope at once (spawn).
 */
export function updateTilt(map: GridMap, t: TankState, snap = false): void {
  let pitch = 0;
  let roll = 0;
  if (t.grounded) {
    const c = Math.cos(t.angle);
    const s = Math.sin(t.angle);
    const hl = t.halfLength * 0.8;
    const hw = t.halfWidth * 0.8;
    const front = groundHeight(map, t.x + c * hl, t.y + s * hl);
    const back = groundHeight(map, t.x - c * hl, t.y - s * hl);
    const right = groundHeight(map, t.x - s * hw, t.y + c * hw);
    const left = groundHeight(map, t.x + s * hw, t.y - c * hw);
    if (Math.abs(front - back) < TILT_CLIFF) pitch = Math.atan2(front - back, hl * 2);
    if (Math.abs(left - right) < TILT_CLIFF) roll = Math.atan2(left - right, hw * 2);
  }
  const k = snap ? 1 : TILT_SMOOTH;
  t.tiltPitch += (pitch - t.tiltPitch) * k;
  t.tiltRoll += (roll - t.tiltRoll) * k;
}

/** Total hull pitch / roll (terrain tilt + sway). */
export function hullPitch(t: TankState): number {
  return t.tiltPitch + t.swayPitch;
}
export function hullRoll(t: TankState): number {
  return t.tiltRoll + t.swayRoll;
}

/** Extra vertical half-extent of the (upright) hit box that covers the tilted hull. */
export function tiltPad(t: TankState): number {
  const p = t.tiltPitch + t.swayPitch;
  const r = t.tiltRoll + t.swayRoll;
  if (p === 0 && r === 0) return 0;
  return t.halfLength * Math.abs(Math.sin(p)) + t.halfWidth * Math.abs(Math.sin(r));
}

/** Turret pivot on level ground (sight checks; barrelPose adds tilt): x. */
export function pivotX(t: TankState): number {
  return t.x + Math.cos(t.angle) * t.mountOffset;
}

/** Turret pivot on level ground: y. */
export function pivotY(t: TankState): number {
  return t.y + Math.sin(t.angle) * t.mountOffset;
}

/** Where the barrel is and where it points right now (reused, no allocation). */
export interface BarrelPose {
  /** Shot origin above the turret pivot (shots start here and sweep to the muzzle). */
  ox: number;
  oy: number;
  oz: number;
  /** Horizontal unit direction of the barrel. */
  dx: number;
  dy: number;
  /** Climb per horizontal meter along the barrel. */
  slope: number;
  /** Barrel elevation, radians (atan of slope). */
  pitch: number;
  /** World yaw of the barrel, radians. */
  angle: number;
}

export function createBarrelPose(): BarrelPose {
  return { ox: 0, oy: 0, oz: 0, dx: 1, dy: 0, slope: 0, pitch: 0, angle: 0 };
}

/**
 * Barrel pose from the hull (heading, terrain tilt + sway) and the turret
 * angle: rotations yaw -> pitch (about the right axis) -> roll (about the
 * forward axis). The pivot sits `mountOffset` along the hull's forward axis
 * and `muzzleHeight` along its up axis; on level ground: z + muzzleHeight
 * above the mount point, level shot along the turret.
 */
export function barrelPose(t: TankState, out: BarrelPose): BarrelPose {
  const a = t.angle + t.turretAngle;
  const p = t.tiltPitch + t.swayPitch;
  const r = t.tiltRoll + t.swayRoll;
  if (p === 0 && r === 0) {
    out.ox = t.x + Math.cos(t.angle) * t.mountOffset;
    out.oy = t.y + Math.sin(t.angle) * t.mountOffset;
    out.oz = t.z + t.muzzleHeight;
    out.dx = Math.cos(a);
    out.dy = Math.sin(a);
    out.slope = 0;
    out.pitch = 0;
    out.angle = a;
    return out;
  }
  const ca = Math.cos(t.angle);
  const sa = Math.sin(t.angle);
  const cp = Math.cos(p);
  const sp = Math.sin(p);
  const cr = Math.cos(r);
  const sr = Math.sin(r);
  // Forward after pitch: F0 cp + U0 sp. Up after pitch: U0 cp - F0 sp.
  const fx = ca * cp;
  const fy = sa * cp;
  const fz = sp;
  const u1x = -ca * sp;
  const u1y = -sa * sp;
  const u1z = cp;
  // Roll (left side up): right tilts down, up leans right.
  const r0x = -sa;
  const r0y = ca;
  const rx = r0x * cr - u1x * sr;
  const ry = r0y * cr - u1y * sr;
  const rz = -u1z * sr;
  const ux = u1x * cr + r0x * sr;
  const uy = u1y * cr + r0y * sr;
  const uz = u1z * cr;
  const ct = Math.cos(t.turretAngle);
  const st = Math.sin(t.turretAngle);
  const bx = fx * ct + rx * st;
  const by = fy * ct + ry * st;
  const bz = fz * ct + rz * st;
  const h = Math.hypot(bx, by) || 1e-9;
  const m = t.mountOffset;
  out.ox = t.x + fx * m + ux * t.muzzleHeight;
  out.oy = t.y + fy * m + uy * t.muzzleHeight;
  out.oz = t.z + fz * m + uz * t.muzzleHeight;
  out.dx = bx / h;
  out.dy = by / h;
  out.slope = bz / h;
  out.pitch = Math.atan2(bz, h);
  out.angle = Math.atan2(by, bx);
  return out;
}
