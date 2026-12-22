import { STEP_MS } from '../constants';
import { isContinuous, weaponReach, type GameConfig, type HullConfig, type ProgressionConfig, type WeaponConfig } from './types';
import { resolveConfig } from './mods';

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

/** Modification levels of the TTK matrix: attacker turrets / target hulls (M0..M3). */
export interface TtkLevels {
  weaponLevel?: number;
  hullLevel?: number;
}

/**
 * TTK "turret x hull" (full HP, all hits land), with every turret at
 * `weaponLevel` and every hull at `hullLevel` (resolved table, see mods.ts).
 * `base` = the same cells at M0 vs M0, so the admin can show how much the
 * modifications move the balance.
 */
export function ttkMatrix(config: GameConfig, hullIds: readonly string[] = Object.keys(config.hulls), levels: TtkLevels = {}): TtkMatrix & { base: number[][]; hullHp: number[] } {
  const res = resolveConfig(config);
  const wl = levels.weaponLevel ?? 0;
  const hl = levels.hullLevel ?? 0;
  const weapons = Object.keys(config.weapons);
  const ids = hullIds.filter((id) => config.hulls[id]);
  const hulls: HullConfig[] = ids.map((id) => res.hulls[id]![hl]!);
  const seconds = weapons.map((wid) => hulls.map((h) => timeToKill(res.weapons[wid]![wl]!, h.maxHp)));
  const base = weapons.map((wid) => ids.map((id) => timeToKill(config.weapons[wid]!, config.hulls[id]!.maxHp)));
  const medians = hulls.map((_, j) => median(seconds.map((row) => row[j]!)));
  const skew = seconds.map((row) => row.map((s, j) => (Number.isFinite(s) && medians[j]! > 0 ? s / medians[j]! : Infinity)));
  return { weapons, hulls: ids, seconds, skew, base, hullHp: hulls.map((h) => h.maxHp) };
}

export interface HullBalanceRow {
  id: string;
  /** Median TTK of all turrets against this hull, seconds (survival). */
  ttk: number;
  maxSpeed: number;
  /** rad/s */
  turnRate: number;
  /** Side silhouette (length x height), m² — the target others aim at. */
  area: number;
  /**
   * Overall strength, 1 = the median hull: TTK x speed^0.75 x turn^0.25 x
   * area^-0.25, each relative to the median hull. A tough hull pays with
   * speed and size; > 1.25 or < 0.8 means "imba" / "useless".
   */
  index: number;
  /** A hull that beats this one in HP, top speed AND turn rate (null = none: a real trade-off). */
  dominatedBy: string | null;
}

/** Hull trade-offs at a modification level (admin Analytics: no hull should be an outlier). */
export function hullBalance(config: GameConfig, hullIds: readonly string[], levels: TtkLevels = {}): HullBalanceRow[] {
  const m = ttkMatrix(config, hullIds, levels);
  const res = resolveConfig(config);
  const hulls = m.hulls.map((id) => res.hulls[id]![levels.hullLevel ?? 0]!);
  const ttk = m.hulls.map((_, j) => median(m.seconds.map((row) => row[j]!)));
  const area = hulls.map((h) => h.length * h.height);
  const mt = median(ttk);
  const ms = median(hulls.map((h) => h.maxSpeed));
  const mr = median(hulls.map((h) => h.turnRate));
  const ma = median(area);
  const raw = hulls.map((h, j) => (ttk[j]! / mt) * (h.maxSpeed / ms) ** 0.75 * (h.turnRate / mr) ** 0.25 * (area[j]! / ma) ** -0.25);
  const mi = median(raw);
  return hulls.map((h, j) => {
    const better = hulls.findIndex((o) => o !== h && o.maxHp > h.maxHp && o.maxSpeed > h.maxSpeed && o.turnRate > h.turnRate);
    return { id: m.hulls[j]!, ttk: ttk[j]!, maxSpeed: h.maxSpeed, turnRate: h.turnRate, area: area[j]!, index: raw[j]! / mi, dominatedBy: better < 0 ? null : m.hulls[better]! };
  });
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

// ---- Progression economy (admin Economy tab) ----------------------------------

/** What "a typical round" means for the economy estimates: score, share of rounds won, length. */
export const TYPICAL_ROUND = { score: 90, winShare: 0.5, minutes: 6 } as const; // = TYPICAL_PLAYER (progression/economy.ts)

/** Expected XP / crystals of a typical full round (wins and losses averaged). */
export function typicalRoundReward(p: ProgressionConfig, t: { score: number; winShare: number } = TYPICAL_ROUND): { xp: number; crystals: number } {
  if (t.score < p.minScore) return { xp: 0, crystals: 0 };
  return {
    xp: t.score * p.xpPerScore + t.winShare * p.winXp,
    crystals: p.baseCrystals + t.score * p.crystalsPerScore + t.winShare * p.winCrystals,
  };
}

export interface UnlockRow {
  kind: 'hull' | 'weapon';
  id: string;
  name: string;
  rankRequired: number;
  price: number;
  /** Modification level this row unlocks (0 = the item itself). */
  level: number;
  /** Hours of typical play to reach the rank. */
  hoursToRank: number;
  /** Hours of typical play to afford it after buying every item listed before it. */
  hoursToAfford: number;
}

/**
 * Garage unlock timeline: playable items by rank (then price), with the
 * hours of typical play to reach each rank and to afford each item when
 * everything before it is bought too.
 */
export function unlockTimeline(config: GameConfig, playableHulls: readonly string[], t = TYPICAL_ROUND, withMods = false): UnlockRow[] {
  const per = typicalRoundReward(config.progression, t);
  const perHourXp = (per.xp * 60) / t.minutes;
  const perHourCr = (per.crystals * 60) / t.minutes;
  type Item = { kind: 'hull' | 'weapon'; id: string; name: string; rankRequired: number; price: number; level: number };
  const rows = (kind: Item['kind'], x: { id: string; name: string; rankRequired: number; price: number; mods: readonly { rankRequired: number; price: number }[] }): Item[] => [
    { kind, id: x.id, name: x.name, rankRequired: x.rankRequired, price: x.price, level: 0 },
    ...(withMods ? x.mods.map((m, i) => ({ kind, id: x.id, name: `${x.name} М${i + 1}`, rankRequired: m.rankRequired, price: m.price, level: i + 1 })) : []),
  ];
  const items = [
    ...Object.values(config.weapons).flatMap((w) => rows('weapon', w)),
    ...playableHulls.map((id) => config.hulls[id]!).flatMap((h) => rows('hull', h)),
  ].sort((a, b) => a.rankRequired - b.rankRequired || a.price - b.price);
  let spent = 0;
  return items.map((it) => {
    spent += it.price;
    const rankXp = config.progression.ranks[Math.min(it.rankRequired, config.progression.ranks.length) - 1]!.xp;
    const hoursToRank = perHourXp > 0 ? rankXp / perHourXp : Infinity;
    const hoursToAfford = perHourCr > 0 ? Math.max(hoursToRank, spent / perHourCr) : it.price > 0 ? Infinity : hoursToRank;
    return { ...it, hoursToRank, hoursToAfford };
  });
}

/** Hours of typical play to reach each rank. */
export function rankHours(p: ProgressionConfig, t = TYPICAL_ROUND): number[] {
  const perHour = (typicalRoundReward(p, t).xp * 60) / t.minutes;
  return p.ranks.map((r) => (perHour > 0 ? r.xp / perHour : Infinity));
}
