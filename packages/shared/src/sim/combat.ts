import type { OnHitEffect, WeaponConfig } from '../config';
import { distToTankBox, tankCenterZ } from './box';
import { BuffSlot, buffMul, clearBuffs } from './buffs';
import { emitEvent } from './events';
import { pushTank } from './physics';
import { EventType, type TankState, type World } from './types';
import { respawnDelay } from './spawn';

/**
 * Applies a weapon's onHit list to one tank. Damage, slow and burn affect
 * enemies; heal affects allies (never the shooter).
 *
 * `scale` attenuates the effect: AOE falloff / pierce falloff for discrete
 * hits, or dt for continuous weapons (whose amounts are per second).
 * Continuous hits don't emit Hit events (they would flood the event buffer).
 */
export function applyOnHit(
  world: World,
  target: TankState,
  sourceId: number,
  sourceTeam: number,
  weapon: WeaponConfig,
  scale: number,
  continuous = false,
): void {
  if (!target.alive) return;
  const enemy = target.team !== sourceTeam;
  // Spawn protection: enemies do nothing (heals only ever come from allies).
  if (enemy && target.protectMs > 0) return;
  const effects: OnHitEffect[] = weapon.onHit;
  // power buff of the shooter (stage 12c): damage, burn and healing
  const power = sourcePower(world, sourceId);
  let affected = false;
  for (let i = 0; i < effects.length; i++) {
    const e = effects[i]!;
    if ('damage' in e) {
      if (enemy && e.damage * scale > 0) {
        affected = true;
        damageTank(world, target, e.damage * scale * power, sourceId, weapon.id, !continuous);
      }
    } else if ('heal' in e) {
      if (!enemy && target.id !== sourceId) {
        const before = target.hp;
        target.hp = Math.min(target.maxHp, target.hp + e.heal * scale * power);
        if (target.hp > before) {
          affected = true;
          if (world.stats) world.stats.heal(sourceId, target, target.hp - before);
        }
      }
    } else if ('slow' in e) {
      if (enemy) {
        target.slowFactor = Math.min(target.slowFactor, e.slow);
        target.slowMs = Math.max(target.slowMs, e.ms);
        target.burnDps = 0; // frost puts out fire
      }
    } else if ('burn' in e) {
      if (enemy) {
        target.burnDps = Math.min(e.max * power, target.burnDps + e.burn * scale * power);
        target.burnDecay = e.decay;
        target.burnSourceId = sourceId;
        target.slowMs = 0; // fire thaws frost
        target.slowFactor = 1;
      }
    }
    if (!target.alive) break;
  }
  if (affected && world.stats && world.activeShot >= 0) world.stats.hit(sourceId, target, world.activeShot);
}

/** Damage buff multiplier of tank `sourceId` (1 if it is gone or unbuffed). No allocation. */
function sourcePower(world: World, sourceId: number): number {
  const tanks = world.tanks;
  for (let i = 0; i < tanks.length; i++) if (tanks[i]!.id === sourceId) return buffMul(tanks[i]!, BuffSlot.Damage);
  return 1;
}

/** Removes HP; the target's armor buff (stage 12c) scales any damage, afterburn included. */
export function damageTank(
  world: World,
  target: TankState,
  amount: number,
  sourceId: number,
  weaponId: string,
  emitHit = true,
): void {
  if (!target.alive || amount <= 0) return;
  amount *= buffMul(target, BuffSlot.Armor);
  if (world.stats) world.stats.damage(sourceId, target, Math.min(amount, target.hp));
  target.hp -= amount;
  blame(world, target, sourceId);
  if (emitHit) emitEvent(world, EventType.Hit, target.x, target.y, target.id, sourceId, amount, weaponId, tankCenterZ(target));
  if (target.hp <= 0) killTank(world, target, sourceId, weaponId);
}

/** Weapon id of a fall kill (kill feed / stats: "fell" with or without a credited enemy). */
export const FALL_WEAPON = 'fall';

/** Remembers enemy `sourceId` as the one a fall within `fallCreditMs` is credited to. */
export function blame(world: World, target: TankState, sourceId: number): void {
  if (sourceId < 0 || sourceId === target.id) return;
  target.blameId = sourceId;
  target.blameMs = world.config.fallCreditMs;
}

/** HP to 0, statuses off, respawn timer, Kill event (`sourceId` = credited killer, own id = self-kill). */
export function killTank(world: World, target: TankState, sourceId: number, weaponId: string): void {
  target.hp = 0;
  target.alive = false;
  target.speed = 0;
  target.burnDps = 0;
  target.firing = false;
  clearBuffs(target);
  target.respawnMs = respawnDelay(world);
  emitEvent(world, EventType.Kill, target.x, target.y, target.id, sourceId, 0, weaponId, target.z);
}

/**
 * A tank fell below the map's killZ (a hole, off an open edge): it dies; the
 * kill goes to the last enemy that damaged or pushed it within
 * `fallCreditMs`, else it is a self-kill (no score).
 */
export function fallKill(world: World, target: TankState): void {
  if (!target.alive) return;
  let killer = target.id;
  if (target.blameMs > 0 && target.blameId >= 0) {
    for (let i = 0; i < world.tanks.length; i++) if (world.tanks[i]!.id === target.blameId) killer = target.blameId;
  }
  killTank(world, target, killer, FALL_WEAPON);
}

/** Afterburn: keeps damaging while burning, intensity decays linearly. */
export function updateBurn(world: World, tank: TankState, dt: number): void {
  if (tank.burnDps <= 0) return;
  damageTank(world, tank, tank.burnDps * dt, tank.burnSourceId, 'burn', false);
  tank.burnDps = Math.max(0, tank.burnDps - tank.burnDecay * dt);
}

/**
 * Resolves a shot impact at (x, y, z). With aoeRadius, everyone whose box is
 * in range is affected with linear falloff; the direct target always gets
 * full effect. Enemies are pushed by weapon.impulse: the direct target along
 * the shot's horizontal direction (dirX, dirY), the others radially away
 * from the blast with the same falloff.
 */
export function resolveImpact(
  world: World,
  x: number,
  y: number,
  z: number,
  direct: TankState | null,
  sourceId: number,
  sourceTeam: number,
  weapon: WeaponConfig,
  shot = -1,
  dirX = 0,
  dirY = 0,
): void {
  world.activeShot = shot;
  resolveImpactInner(world, x, y, z, direct, sourceId, sourceTeam, weapon, dirX, dirY);
  world.activeShot = -1;
}

/** Pushes an enemy hit by `weapon` along a horizontal direction (normalized here; zero = no push). */
export function impulseHit(
  world: World,
  target: TankState,
  sourceId: number,
  sourceTeam: number,
  weapon: WeaponConfig,
  dirX: number,
  dirY: number,
  scale: number,
): void {
  const j = (weapon.impulse ?? 0) * scale;
  if (j <= 0 || target.team === sourceTeam || target.protectMs > 0) return;
  const d = Math.hypot(dirX, dirY);
  if (d < 1e-9) return;
  pushTank(target, dirX / d, dirY / d, j);
  blame(world, target, sourceId);
}

function resolveImpactInner(
  world: World,
  x: number,
  y: number,
  z: number,
  direct: TankState | null,
  sourceId: number,
  sourceTeam: number,
  weapon: WeaponConfig,
  dirX: number,
  dirY: number,
): void {
  const aoe = weapon.aoeRadius ?? 0;
  if (aoe > 0) {
    emitEvent(world, EventType.Explode, x, y, direct ? direct.id : -1, sourceId, aoe, weapon.id, z);
    const edge = weapon.aoeEdgeScale ?? 0.3;
    for (let i = 0; i < world.tanks.length; i++) {
      const t = world.tanks[i]!;
      if (!t.alive) continue;
      if (t === direct) {
        applyOnHit(world, t, sourceId, sourceTeam, weapon, 1);
        impulseHit(world, t, sourceId, sourceTeam, weapon, dirX, dirY, 1);
        continue;
      }
      const d = distToTankBox(x, y, z, t);
      if (d > aoe) continue;
      const k = d <= 0 ? 1 : 1 - (1 - edge) * (d / aoe);
      applyOnHit(world, t, sourceId, sourceTeam, weapon, k);
      // Radially away from the blast (a blast right on the center pushes along the shot).
      const rx = t.x - x;
      const ry = t.y - y;
      if (rx * rx + ry * ry > 1e-6) impulseHit(world, t, sourceId, sourceTeam, weapon, rx, ry, k);
      else impulseHit(world, t, sourceId, sourceTeam, weapon, dirX, dirY, k);
    }
  } else if (direct) {
    applyOnHit(world, direct, sourceId, sourceTeam, weapon, 1);
    impulseHit(world, direct, sourceId, sourceTeam, weapon, dirX, dirY, 1);
  } else {
    // Wall hit without AOE: only a visual event.
    emitEvent(world, EventType.Explode, x, y, -1, sourceId, 0, weapon.id, z);
  }
}
