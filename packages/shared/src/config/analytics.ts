import { STEP_MS } from '../constants';
import { isContinuous, weaponReach, type GameConfig, type HullConfig, type WeaponConfig } from './types';

/**
 * Balance analytics as pure functions (the admin panel draws them; formulas
 * live only here). A tiny per-weapon model replays the weapon state machine
 * of sim/weapon.ts at the real 30 Hz step against one target that is always
 * hit: reload / charge timing, energy drain / regen / overheat, afterburn.
 * Not modeled: travel time, misses, AOE falloff, piercing several tanks,
 * healing. Damage that goes beyond the target's HP still counts in DPS.
 */

/** Longest fight the model plays out, seconds (TTK above this = never). */
export const ANALYTICS_HORIZON_S = 120;
/** Window of the sustained DPS average, seconds. */
export const SUSTAINED_WINDOW_S = 60;

const DT = STEP_MS / 1000;

interface FireModel {
  reloadMs: number;
  chargeMs: number;
  energy: number;
  overheated: boolean;
  burnDps: number;
  burnDecay: number;
  dealt: number;
}

function applyHit(m: FireModel, w: WeaponConfig, scale: number): void {
  for (const e of w.onHit) {
    if ('damage' in e) m.dealt += e.damage * scale;
    else if ('slow' in e) m.burnDps = 0;
    else if ('burn' in e) {
      m.burnDps = Math.min(e.max, m.burnDps + e.burn * scale);
      m.burnDecay = e.decay;
    }
  }
}

/** One tick of holding the trigger, mirroring updateWeapon + updateBurn. */
function stepModel(m: FireModel, w: WeaponConfig): void {
  if (m.reloadMs > 0) m.reloadMs -= STEP_MS;
  if (isContinuous(w)) {
    const max = w.energyMax ?? 100;
    if (m.overheated && m.energy >= max * (w.energyRestart ?? 0.25)) m.overheated = false;
    if (m.overheated || m.energy <= 0) {
      m.energy = Math.min(max, m.energy + (w.energyRegen ?? 20) * DT);
    } else {
      applyHit(m, w, DT);
      m.energy -= (w.energyDrain ?? 20) * DT;
      if (m.energy <= 0) {
        m.energy = 0;
        m.overheated = true;
      }
    }
  } else if (m.chargeMs > 0) {
    m.chargeMs -= STEP_MS;
    if (m.chargeMs <= 0) {
      m.chargeMs = 0;
      applyHit(m, w, 1);
      m.reloadMs = w.reloadMs;
    }
  } else if (m.reloadMs <= 0) {
    if ((w.chargeMs ?? 0) > 0) m.chargeMs = w.chargeMs!;
    else {
      applyHit(m, w, 1);
      m.reloadMs = w.fire === 'projectile' ? Math.max(0, m.reloadMs + w.reloadMs) : w.reloadMs;
    }
  }
  if (m.burnDps > 0) {
    m.dealt += m.burnDps * DT;
    m.burnDps = Math.max(0, m.burnDps - m.burnDecay * DT);
  }
}

function newModel(w: WeaponConfig): FireModel {
  return { reloadMs: 0, chargeMs: 0, energy: w.energyMax ?? 0, overheated: false, burnDps: 0, burnDecay: 0, dealt: 0 };
}

/** Direct damage per hit (discrete) or per second of contact (continuous), without afterburn. */
export function directDamage(w: WeaponConfig): number {
  let d = 0;
  for (const e of w.onHit) if ('damage' in e) d += e.damage;
  return d;
}

/** Time between two discrete shots, ms (charge + reload for charged hitscan). */
export function shotCycleMs(w: WeaponConfig): number {
  return w.reloadMs + (w.fire === 'hitscan' ? (w.chargeMs ?? 0) : 0);
}

/**
 * Damage per second while the weapon can fire non-stop: per hit / cycle for
 * discrete weapons, contact DPS + full afterburn for continuous ones.
 */
export function burstDps(w: WeaponConfig): number {
  if (!isContinuous(w)) return (directDamage(w) * 1000) / Math.max(1, shotCycleMs(w));
  let burn = 0;
  // Under constant contact afterburn climbs to its cap if it grows faster than it decays.
  for (const e of w.onHit) if ('burn' in e && e.burn > e.decay) burn += e.max;
  return directDamage(w) + burn;
}

/** Average DPS over SUSTAINED_WINDOW_S of holding the trigger (energy cycles and afterburn included). */
export function sustainedDps(w: WeaponConfig): number {
  const m = newModel(w);
  const ticks = Math.round(SUSTAINED_WINDOW_S / DT);
  for (let i = 0; i < ticks; i++) stepModel(m, w);
  return m.dealt / SUSTAINED_WINDOW_S;
}

/**
 * Seconds from pulling the trigger until `hp` damage is dealt (the first
 * discrete shot lands at 0 s, a charged one after its charge). Infinity if
 * the weapon never gets there within ANALYTICS_HORIZON_S.
 */
export function timeToKill(w: WeaponConfig, hp: number): number {
  const m = newModel(w);
  const ticks = Math.round(ANALYTICS_HORIZON_S / DT);
  for (let i = 0; i < ticks; i++) {
    stepModel(m, w);
    if (m.dealt >= hp - 1e-9) return i * DT;
  }
  return Infinity;
}

/** Shots to kill for discrete weapons (direct damage only), null for continuous ones. */
export function shotsToKill(w: WeaponConfig, hp: number): number | null {
  if (isContinuous(w)) return null;
  const d = directDamage(w);
  return d > 0 ? Math.ceil(hp / d - 1e-9) : null;
}

export interface WeaponStats {
  id: string;
  name: string;
  fire: WeaponConfig['fire'];
  burstDps: number;
  sustainedDps: number;
  /** Max distance from the hull center, meters. */
  reach: number;
}

export function weaponStats(config: GameConfig): WeaponStats[] {
  return Object.values(config.weapons).map((w) => ({
    id: w.id,
    name: w.name,
    fire: w.fire,
    burstDps: burstDps(w),
    sustainedDps: sustainedDps(w),
    reach: weaponReach(w),
  }));
}

export interface TtkMatrix {
  weapons: string[];
  hulls: string[];
  /** seconds[weapon][hull]. */
  seconds: number[][];
  /**
   * seconds / median of its hull column: 1 = typical, < 1 kills faster than
   * the other turrets, > 1 slower. Highlight cells far from 1.
   */
  skew: number[][];
}

function median(xs: number[]): number {
  const s = xs.filter(Number.isFinite).sort((a, b) => a - b);
  if (s.length === 0) return Infinity;
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** TTK "turret x hull" (full HP, all hits land). */
export function ttkMatrix(config: GameConfig, hullIds: readonly string[] = Object.keys(config.hulls)): TtkMatrix {
  const weapons = Object.keys(config.weapons);
  const hulls: HullConfig[] = hullIds.map((id) => config.hulls[id]!).filter(Boolean);
  const seconds = weapons.map((wid) => hulls.map((h) => timeToKill(config.weapons[wid]!, h.maxHp)));
  const medians = hulls.map((_, j) => median(seconds.map((row) => row[j]!)));
  const skew = seconds.map((row) => row.map((s, j) => (Number.isFinite(s) && medians[j]! > 0 ? s / medians[j]! : Infinity)));
  return { weapons, hulls: hulls.map((h) => h.id), seconds, skew };
}

/** True when a TTK cell is `factor` times faster or slower than its column median. */
export function isTtkOutlier(skew: number, factor = 1.5): boolean {
  return !Number.isFinite(skew) || skew >= factor || skew <= 1 / factor;
}

export interface DpsRangePoint {
  distance: number;
  /** Sustained DPS per weapon id at this distance (0 beyond its reach). */
  [weaponId: string]: number;
}

/** Sustained DPS against distance, for a line chart (step = meters between samples). */
export function dpsByRange(config: GameConfig, step = 5): DpsRangePoint[] {
  const stats = weaponStats(config);
  const max = Math.ceil(Math.max(...stats.map((s) => s.reach)) / step) * step + step;
  const out: DpsRangePoint[] = [];
  for (let d = 0; d <= max; d += step) {
    const p: DpsRangePoint = { distance: d };
    for (const s of stats) p[s.id] = d <= s.reach ? s.sustainedDps : 0;
    out.push(p);
  }
  return out;
}
