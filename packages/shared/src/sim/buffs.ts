import type { BuffConfig, BuffStat, GameConfig } from '../config';
import type { TankState } from './types';

/**
 * Temporary stat buffs from supply drops (stage 12c), pure and allocation
 * free. A tank has one slot per stat (BUFF_STATS order = TankState.buff*
 * index = wire order): the same stat picked again restarts the timer with
 * the new multiplier (never stacks), different stats run side by side.
 * Death, respawn and the round end clear them. The multipliers are applied
 * on top of the resolved hull / weapon configs where they are used:
 * damage (outgoing damage, healing, burn) in combat.applyOnHit, armor
 * (incoming damage incl. burn, not pushes) in combat.damageTank, speed (max
 * speed, acceleration, turning) in tank.updateHull.
 */

export const BUFF_STATS: readonly BuffStat[] = ['damage', 'armor', 'speed'];
export const BUFF_COUNT = BUFF_STATS.length;
export const BuffSlot = { Damage: 0, Armor: 1, Speed: 2 } as const;
export type BuffSlotId = (typeof BuffSlot)[keyof typeof BuffSlot];

export function buffSlot(stat: BuffStat): number {
  return BUFF_STATS.indexOf(stat);
}

/** Fresh per-tank buff arrays (addTank). */
export function createBuffState(): Pick<TankState, 'buffMs' | 'buffMul' | 'buffType'> {
  return { buffMs: [0, 0, 0], buffMul: [1, 1, 1], buffType: [-1, -1, -1] };
}

/** Multiplier of a slot right now (1 when not active). */
export function buffMul(t: Pick<TankState, 'buffMs' | 'buffMul'>, slot: number): number {
  return t.buffMs[slot]! > 0 ? t.buffMul[slot]! : 1;
}

/** Gives `t` a buff from drop type `type` (index): restarts the stat's timer, never doubles. */
export function applyBuff(t: TankState, buff: BuffConfig, type: number): void {
  const s = buffSlot(buff.stat);
  if (s < 0) return;
  t.buffMs[s] = buff.durationMs;
  t.buffMul[s] = buff.multiplier;
  t.buffType[s] = type;
}

/** Counts the timers down (each tick, also in prediction). */
export function updateBuffs(t: TankState, dtMs: number): void {
  for (let s = 0; s < BUFF_COUNT; s++) {
    if (t.buffMs[s]! <= 0) continue;
    const left = t.buffMs[s]! - dtMs;
    if (left <= 0) clearSlot(t, s);
    else t.buffMs[s] = left;
  }
}

/** Multiplier of the buff in drop type `type` (index), 1 if it has none. No allocation (network mirror). */
export function dropBuffMul(config: GameConfig, type: number): number {
  let i = 0;
  for (const id in config.drops.types) {
    if (i++ === type) return config.drops.types[id]!.content.buff?.multiplier ?? 1;
  }
  return 1;
}

/** Sets one slot from the network (drop type index, ms left); the multiplier comes from the config. */
export function setNetBuff(config: GameConfig, t: TankState, slot: number, type: number, ms: number): void {
  if (type < 0 || ms <= 0) {
    clearSlot(t, slot);
    return;
  }
  t.buffType[slot] = type;
  t.buffMs[slot] = ms;
  t.buffMul[slot] = dropBuffMul(config, type);
}

export function clearBuffs(t: TankState): void {
  for (let s = 0; s < BUFF_COUNT; s++) clearSlot(t, s);
}

function clearSlot(t: TankState, s: number): void {
  t.buffMs[s] = 0;
  t.buffMul[s] = 1;
  t.buffType[s] = -1;
}
