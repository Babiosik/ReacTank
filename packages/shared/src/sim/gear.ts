import type { HullConfig, WeaponConfig } from '../config';
import type { Projectile, TankState, World } from './types';

/**
 * Resolved item lookups (stage 9b): the ready config of a tank's hull /
 * turret at its modification level, from the table built once per config
 * (world.res, see resolveConfig). Plain indexing, no allocation: safe in the tick.
 */

export function tankWeapon(world: World, t: Pick<TankState, 'weaponId' | 'weaponLevel'>): WeaponConfig {
  return world.res.weapons[t.weaponId]![t.weaponLevel]!;
}

export function tankHull(world: World, t: Pick<TankState, 'hullId' | 'hullLevel'>): HullConfig {
  return world.res.hulls[t.hullId]![t.hullLevel]!;
}

/** The weapon a shell was fired with (its level is fixed at the shot), or undefined for an unknown id. */
export function projectileWeapon(world: World, p: Pick<Projectile, 'weaponId' | 'weaponLevel'>): WeaponConfig | undefined {
  return world.res.weapons[p.weaponId]?.[p.weaponLevel];
}
