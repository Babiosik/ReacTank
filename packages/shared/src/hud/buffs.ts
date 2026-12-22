import type { DropSymbol, GameConfig } from '../config';
import { BUFF_COUNT } from '../sim/buffs';
import type { TankState } from '../sim/types';

/**
 * Buff HUD / glow rules (stage 12c), pure. A tank's buff slots (sim/buffs.ts)
 * hold the drop type index; name, color, emblem and full duration come from
 * that drop type in the config.
 */

export interface BuffHudItem {
  slot: number;
  /** Drop type id. */
  id: string;
  name: string;
  color: number;
  symbol: DropSymbol;
  /** Time left, ms, and as a share of the full duration (0..1). */
  ms: number;
  frac: number;
  /** Whole seconds left (rounded up): the HUD redraws its text only when this changes. */
  sec: number;
}

/** Drop type id at index `type` without allocating ('' when out of range). */
export function dropTypeIdAt(config: GameConfig, type: number): string {
  let i = 0;
  for (const id in config.drops.types) if (i++ === type) return id;
  return '';
}

/** Active buffs of `t` in slot order, written into `out` (reused items). Returns the count. */
export function buffHudItems(config: GameConfig, t: Pick<TankState, 'buffMs' | 'buffType' | 'alive'>, out: BuffHudItem[]): number {
  let n = 0;
  if (!t.alive) return 0;
  for (let s = 0; s < BUFF_COUNT; s++) {
    const ms = t.buffMs[s]!;
    if (ms <= 0 || t.buffType[s]! < 0) continue;
    const id = dropTypeIdAt(config, t.buffType[s]!);
    const type = config.drops.types[id];
    if (!type) continue;
    const full = type.content.buff?.durationMs ?? ms;
    const item = out[n] ?? (out[n] = { slot: 0, id: '', name: '', color: 0, symbol: 'none', ms: 0, frac: 0, sec: 0 });
    item.slot = s;
    item.id = id;
    item.name = type.name;
    item.color = type.color;
    item.symbol = type.symbol;
    item.ms = ms;
    item.frac = Math.max(0, Math.min(1, ms / Math.max(1, full)));
    item.sec = Math.ceil(ms / 1000);
    n++;
  }
  return n;
}

/**
 * Glow color of a buffed tank: the average of its active buff colors (0..1
 * rgb into `out`). Returns how many buffs are active (0: no glow). Seen by
 * everyone: it tells enemies what they are up against.
 */
export function buffGlow(config: GameConfig, t: Pick<TankState, 'buffMs' | 'buffType' | 'alive'>, out: { r: number; g: number; b: number }): number {
  out.r = out.g = out.b = 0;
  if (!t.alive) return 0;
  let n = 0;
  for (let s = 0; s < BUFF_COUNT; s++) {
    if (t.buffMs[s]! <= 0 || t.buffType[s]! < 0) continue;
    const type = config.drops.types[dropTypeIdAt(config, t.buffType[s]!)];
    if (!type) continue;
    out.r += ((type.color >> 16) & 255) / 255;
    out.g += ((type.color >> 8) & 255) / 255;
    out.b += (type.color & 255) / 255;
    n++;
  }
  if (n > 1) {
    out.r /= n;
    out.g /= n;
    out.b /= n;
  }
  return n;
}

/**
 * Slots whose buff ran out since the last call (bit mask), for the «buff
 * over» sound. `prevMs` (BUFF_COUNT numbers) keeps the last seen times. A
 * dead tank loses its buffs silently.
 */
export function endedBuffs(prevMs: number[], t: Pick<TankState, 'buffMs' | 'alive'>): number {
  let mask = 0;
  for (let s = 0; s < BUFF_COUNT; s++) {
    const now = t.alive ? t.buffMs[s]! : 0;
    if (t.alive && prevMs[s]! > 0 && now <= 0) mask |= 1 << s;
    prevMs[s] = now;
  }
  return mask;
}
