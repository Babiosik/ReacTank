import type { OnHitEffect, WeaponConfig } from '../config';
import { distToTankBox, tankCenterZ } from './box';
import { emitEvent } from './events';
import { EventType, type TankState, type World } from './types';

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
  const effects: OnHitEffect[] = weapon.onHit;
  let affected = false;
  for (let i = 0; i < effects.length; i++) {
    const e = effects[i]!;
    if ('damage' in e) {
      if (enemy && e.damage * scale > 0) {
        affected = true;
        damageTank(world, target, e.damage * scale, sourceId, weapon.id, !continuous);
      }
    } else if ('heal' in e) {
      if (!enemy && target.id !== sourceId) {
        const before = target.hp;
        target.hp = Math.min(target.maxHp, target.hp + e.heal * scale);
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
        target.burnDps = Math.min(e.max, target.burnDps + e.burn * scale);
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

export function damageTank(
  world: World,
  target: TankState,
  amount: number,
  sourceId: number,
  weaponId: string,
  emitHit = true,
): void {
  if (!target.alive || amount <= 0) return;
  if (world.stats) world.stats.damage(sourceId, target, Math.min(amount, target.hp));
  target.hp -= amount;
  if (emitHit) emitEvent(world, EventType.Hit, target.x, target.y, target.id, sourceId, amount, weaponId, tankCenterZ(target));
  if (target.hp <= 0) {
    target.hp = 0;
    target.alive = false;
    target.speed = 0;
    target.burnDps = 0;
    target.firing = false;
    target.respawnMs = world.config.respawnMs;
    emitEvent(world, EventType.Kill, target.x, target.y, target.id, sourceId, 0, weaponId, target.z);
  }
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
 * full effect.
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
): void {
  world.activeShot = shot;
  resolveImpactInner(world, x, y, z, direct, sourceId, sourceTeam, weapon);
  world.activeShot = -1;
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
        continue;
      }
      const d = distToTankBox(x, y, z, t);
      if (d > aoe) continue;
      const k = d <= 0 ? 1 : 1 - (1 - edge) * (d / aoe);
      applyOnHit(world, t, sourceId, sourceTeam, weapon, k);
    }
  } else if (direct) {
    applyOnHit(world, direct, sourceId, sourceTeam, weapon, 1);
  } else {
    // Wall hit without AOE: only a visual event.
    emitEvent(world, EventType.Explode, x, y, -1, sourceId, 0, weapon.id, z);
  }
}
