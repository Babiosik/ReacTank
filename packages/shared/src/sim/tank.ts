import type { HullConfig, WeaponConfig } from '../config';
import { approach, approachAngle, wrapAngle } from '../math';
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

/** Integrates hull speed/heading and moves the tank (collisions resolved later). */
export function updateHull(tank: TankState, hull: HullConfig, dt: number): void {
  if (tank.isStatic) return;
  const input = tank.input;
  const k = tank.slowFactor;
  const throttle = Math.max(-1, Math.min(1, input.throttle));
  const steer = Math.max(-1, Math.min(1, input.steer));

  const targetSpeed =
    throttle > 0 ? hull.maxSpeed * k * throttle : throttle < 0 ? hull.reverseSpeed * k * throttle : 0;
  const braking = targetSpeed === 0 || Math.sign(targetSpeed) !== Math.sign(tank.speed);
  tank.speed = approach(tank.speed, targetSpeed, (braking && tank.speed !== 0 ? hull.brake : hull.accel) * dt);

  tank.angle = wrapAngle(tank.angle + steer * hull.turnRate * k * dt);
  tank.x += Math.cos(tank.angle) * tank.speed * dt;
  tank.y += Math.sin(tank.angle) * tank.speed * dt;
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
