import type { HullConfig, WeaponConfig } from '../config';
import { approach, approachAngle, wrapAngle } from '../math';
import { BuffSlot, buffMul } from './buffs';
import { DEFAULT_GRIP, DEFAULT_TURN_ACCEL_K, updateSway } from './physics';
import type { TankState } from './types';

/** Turret rotation (rate or absolute mouse aim) + auto-centering. */
export function updateTurret(tank: TankState, weapon: WeaponConfig, dt: number): void {
  const input = tank.input;
  const rate = weapon.turretTurnRate * tank.slowFactor * dt;
  if (input.aimTurret) {
    tank.centering = false;
    tank.turretAngle = approachAngle(tank.turretAngle, wrapAngle(input.aimAngle), rate);
    return;
  }
  if (input.centerTurret) tank.centering = true;

  if (input.turret !== 0) {
    tank.centering = false;
    tank.turretAngle = wrapAngle(tank.turretAngle + Math.sign(input.turret) * Math.min(1, Math.abs(input.turret)) * rate);
  } else if (tank.centering) {
    tank.turretAngle = approachAngle(tank.turretAngle, 0, rate);
    if (tank.turretAngle === 0) tank.centering = false;
  }
}

/**
 * Integrates hull speed / turn speed (with inertia), lets track grip kill
 * sideways sliding, moves the tank (collisions resolved later) and runs the
 * suspension sway.
 */
export function updateHull(tank: TankState, hull: HullConfig, dt: number): void {
  if (tank.isStatic) return;
  const input = tank.input;
  const k = tank.slowFactor;
  // speed buff (stage 12c): max speed, acceleration and turning, not the brakes
  const b = buffMul(tank, BuffSlot.Speed);
  const throttle = Math.max(-1, Math.min(1, input.throttle));
  const steer = Math.max(-1, Math.min(1, input.steer));

  const targetSpeed =
    throttle > 0 ? hull.maxSpeed * k * b * throttle : throttle < 0 ? hull.reverseSpeed * k * b * throttle : 0;
  const braking = targetSpeed === 0 || Math.sign(targetSpeed) !== Math.sign(tank.speed);
  const before = tank.speed;
  tank.speed = approach(tank.speed, targetSpeed, (braking && tank.speed !== 0 ? hull.brake : hull.accel * b) * dt);
  tank.sideSpeed = approach(tank.sideSpeed, 0, (hull.grip ?? DEFAULT_GRIP) * dt);

  const turnAccel = (hull.turnAccel ?? hull.turnRate * DEFAULT_TURN_ACCEL_K) * b;
  tank.angVel = approach(tank.angVel, steer * hull.turnRate * k * b, turnAccel * dt);
  tank.angle = wrapAngle(tank.angle + tank.angVel * dt);
  const c = Math.cos(tank.angle);
  const s = Math.sin(tank.angle);
  tank.x += (c * tank.speed - s * tank.sideSpeed) * dt;
  tank.y += (s * tank.speed + c * tank.sideSpeed) * dt;
  updateSway(tank, hull, (tank.speed - before) / dt, dt);
}

export function updateSlow(tank: TankState, dtMs: number): void {
  if (tank.slowMs > 0) {
    tank.slowMs -= dtMs;
    if (tank.slowMs <= 0) {
      tank.slowMs = 0;
      tank.slowFactor = 1;
    }
  }
}
