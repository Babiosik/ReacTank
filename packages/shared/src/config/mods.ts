import type { GameConfig, HullConfig, WeaponConfig } from './types';

/**
 * Modifications M0..M3 (stage 9b). A level stores NEW absolute values of
 * some fields; levels stack (M2 = base + M1.set + M2.set). The simulation
 * never merges them on the fly: `resolveConfig` builds, once per config, a
 * table with a ready WeaponConfig / HullConfig for every (item, level) pair
 * (key `perun@2` in UI terms). A tank keeps its levels; the sim indexes the
 * table (no allocations in the tick). Hot reload = a new config = a new table.
 */

/** Must equal MAX_MOD in schema.ts (kept here to avoid a runtime import cycle). */
const LEVELS = 4;

/** Display / log key of a resolved entry, e.g. `perun@2`. */
export function modKey(id: string, level: number): string {
  return `${id}@${level}`;
}

/** Short level label: 'М0'..'М3' (Cyrillic М, as shown to players). */
export function modLabel(level: number): string {
  return `М${level}`;
}

type Moddable = { mods: readonly { set: object }[] };

/** The item at `level` (clamped to the levels it has). Allocates: config load / UI only. */
export function resolveItem<T extends Moddable>(base: T, level: number): T {
  const n = Math.max(0, Math.min(level | 0, base.mods.length));
  if (n === 0) return base;
  const out = { ...base } as Record<string, unknown>;
  for (let i = 0; i < n; i++) {
    const set = base.mods[i]!.set as Record<string, unknown>;
    for (const k in set) if (set[k] !== undefined) out[k] = set[k];
  }
  return out as T;
}

export interface ResolvedConfig {
  readonly config: GameConfig;
  /** [id][level 0..3]: always 4 entries (levels past an item's mods repeat its top level). */
  readonly weapons: Readonly<Record<string, readonly WeaponConfig[]>>;
  readonly hulls: Readonly<Record<string, readonly HullConfig[]>>;
}

function table<T extends Moddable>(items: Record<string, T>): Record<string, T[]> {
  const out: Record<string, T[]> = {};
  for (const [id, base] of Object.entries(items)) {
    const row: T[] = [];
    for (let l = 0; l < LEVELS; l++) row.push(resolveItem(base, l));
    out[id] = row;
  }
  return out;
}

const cache = new WeakMap<GameConfig, ResolvedConfig>();

/**
 * The resolved table of a config (memoised per config object: configs are
 * replaced, never mutated, once they reach a world).
 */
export function resolveConfig(config: GameConfig): ResolvedConfig {
  let r = cache.get(config);
  if (!r) {
    r = { config, weapons: table(config.weapons), hulls: table(config.hulls) };
    cache.set(config, r);
  }
  return r;
}

/** Highest level an item has (0..3). */
export function maxModLevel(item: Moddable): number {
  return item.mods.length;
}

/** Clamps a level to 0..item's top level. */
export function clampModLevel(item: Moddable | undefined, level: number): number {
  if (!item) return 0;
  return Math.max(0, Math.min(level | 0, item.mods.length));
}

// ---- Built-in defaults ------------------------------------------------------

/**
 * Per-level change of a field as a fraction of the base value (+0.1 = +10%
 * per level, linear: M3 = +30%). `damage` / `heal` / `burn` scale the
 * matching onHit effects (`burn` also its cap).
 */
export type ModSpec = Partial<Record<string, number>>;

const INT_FIELDS = new Set(['reloadMs', 'chargeMs', 'maxHp']);
const ANGLE_FIELDS = new Set(['turretTurnRate', 'turnRate', 'turnAccel', 'autoAimYaw', 'coneAngle']);

function roundField(field: string, v: number): number {
  if (INT_FIELDS.has(field)) return Math.round(v);
  const k = ANGLE_FIELDS.has(field) ? 10_000 : 100;
  return Math.round(v * k) / k;
}

function round10(v: number): number {
  return Math.round(v / 10) * 10;
}

/** Unlock rank and price of M1..M3 (built-in schedule, see config/index.ts). */
export interface ModUnlocks {
  ranks: readonly [number, number, number];
  prices: readonly [number, number, number];
}

/**
 * Builds M1..M3 for a built-in item: unlock ranks / prices from `unlocks`,
 * values = base x (1 + spec x level), rounded. The result is stored as
 * plain absolute numbers (that is what the admin edits).
 */
export function buildMods(
  base: { onHit?: readonly Record<string, number>[] } & Record<string, unknown>,
  spec: ModSpec,
  unlocks: ModUnlocks,
): { rankRequired: number; price: number; set: Record<string, unknown> }[] {
  const out: { rankRequired: number; price: number; set: Record<string, unknown> }[] = [];
  for (let l = 1; l <= 3; l++) {
    const set: Record<string, unknown> = {};
    for (const [field, f] of Object.entries(spec)) {
      if (f === undefined || field === 'damage' || field === 'heal' || field === 'burn') continue;
      const v = base[field];
      if (typeof v === 'number') set[field] = roundField(field, v * (1 + f * l));
    }
    if (base.onHit && (spec.damage || spec.heal || spec.burn)) {
      set.onHit = base.onHit.map((e) => {
        const o = { ...e };
        if ('damage' in o && spec.damage) o.damage = roundField('damage', o.damage! * (1 + spec.damage * l));
        if ('heal' in o && spec.heal) o.heal = roundField('heal', o.heal! * (1 + spec.heal * l));
        if ('burn' in o && spec.burn) {
          o.burn = roundField('burn', o.burn! * (1 + spec.burn * l));
          o.max = roundField('max', o.max! * (1 + spec.burn * l));
        }
        return o;
      });
    }
    out.push({ rankRequired: unlocks.ranks[l - 1]!, price: round10(unlocks.prices[l - 1]!), set });
  }
  return out;
}
