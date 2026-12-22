import { DEFAULT_PAINTS } from './paints';
import { DEFAULT_PROGRESSION } from './progression';
import { HULLS, WEAPONS } from './index';
import { renameHullId } from './legacy';

/**
 * Stage 10a economy rewrite of a stored balance version (admin data
 * migration): the 32 ranks replace the old 16, and the unlock data of the
 * built-in items follows the new curve: item / modification rankRequired and
 * price, paint rankRequired and price. Stats (and the `set` values of the modifications) are kept. Idempotent: an already
 * migrated version comes back as the same object.
 */
export function migrateEconomy10a<T>(json: T): T {
  if (typeof json !== 'object' || json === null) return json;
  const src = json as Record<string, unknown>;
  const out: Record<string, unknown> = { ...src };

  Object.assign(out, builtInUnlocks(src));

  const paints = src.paints;
  if (typeof paints === 'object' && paints !== null) {
    const next: Record<string, unknown> = {};
    for (const [id, value] of Object.entries(paints as Record<string, unknown>)) {
      const def = DEFAULT_PAINTS[id];
      next[id] = def && typeof value === 'object' && value !== null ? { ...(value as object), rankRequired: def.rankRequired, price: def.price } : value;
    }
    out.paints = next;
  }

  const prog = src.progression;
  if (typeof prog === 'object' && prog !== null) {
    out.progression = { ...(prog as object), ranks: JSON.parse(JSON.stringify(DEFAULT_PROGRESSION.ranks)) };
  }

  return JSON.stringify(out) === JSON.stringify(src) ? json : (out as T);
}

type Unlocks = Record<string, { rankRequired: number; price: number; mods: readonly { rankRequired: number; price: number }[] }>;

/**
 * Built-in unlock data (item and modification rankRequired / price) for the
 * turrets and hulls of a stored version, stats untouched: `{ weapons, hulls }`
 * to spread over the version (only the groups it has). Used by the 10a and
 * 10b data migrations; hulls under their pre-10b keys are matched too.
 */
export function builtInUnlocks(src: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const items = (group: 'weapons' | 'hulls', defaults: Unlocks) => {
    const g = src[group];
    if (typeof g !== 'object' || g === null) return;
    const next: Record<string, unknown> = {};
    for (const [id, value] of Object.entries(g as Record<string, unknown>)) {
      // a version stored before 10b still has the old hull keys (renamed later by 0003_hulls_10b)
      const def = defaults[id] ?? (group === 'hulls' ? defaults[renameHullId(id)] : undefined);
      if (!def || typeof value !== 'object' || value === null) {
        next[id] = value;
        continue;
      }
      const v: Record<string, unknown> = { ...(value as Record<string, unknown>), rankRequired: def.rankRequired, price: def.price };
      if (Array.isArray(v.mods)) {
        v.mods = (v.mods as Record<string, unknown>[]).map((m, i) => (def.mods[i] ? { ...m, rankRequired: def.mods[i]!.rankRequired, price: def.mods[i]!.price } : m));
      }
      next[id] = v;
    }
    out[group] = next;
  };
  items('weapons', WEAPONS);
  items('hulls', HULLS);
  return out;
}

/** Built-in look of the paints that had no pattern before stage 12 (Stable Diffusion patterns kalyna / night / sunflower). */
const PLAIN_PAINTS_11: Record<string, readonly [number, number, number]> = {
  kalyna: [0xa02a26, 0x5e1a18, 0x3e6a30],
  kozatska_nich: [0x22304c, 0x141c30, 0xd8c070],
  sonyashnyk: [0xdcae22, 0x5a3a1a, 0x4a6a20],
};

/**
 * Stage 12: Калина, Козацька ніч, Соняшник get their patterns. A stored paint
 * still on pattern 'none' takes the built-in pattern and scale, and the
 * built-in colors too if they were never edited. Same object if nothing changes.
 */
export function migratePaintPatterns12<T>(json: T): T {
  if (typeof json !== 'object' || json === null) return json;
  const src = json as Record<string, unknown>;
  const paints = src.paints as Record<string, Record<string, unknown>> | undefined;
  if (typeof paints !== 'object' || paints === null) return json;
  let next: Record<string, unknown> | null = null;
  for (const [id, old] of Object.entries(PLAIN_PAINTS_11)) {
    const p = paints[id];
    const def = DEFAULT_PAINTS[id];
    if (!def || typeof p !== 'object' || p === null || p.pattern !== 'none') continue;
    const fresh = p.primary === old[0] && p.secondary === old[1] && p.accent === old[2];
    next ??= { ...paints };
    next[id] = { ...p, pattern: def.pattern, patternScale: def.patternScale, ...(fresh ? { primary: def.primary, secondary: def.secondary, accent: def.accent } : {}) };
  }
  return next ? ({ ...src, paints: next } as T) : json;
}

/** Stage 12 rework: built-in pattern + colors of the paints that borrowed a stripy variant before getting their own. */
const BORROWED_PATTERNS_12: Record<string, { pattern: string; colors: readonly [number, number, number] }> = {
  kovyla: { pattern: 'steppe_3', colors: [0xc4bc8e, 0x8a8458, 0x6a6e4a] },
  burevii: { pattern: 'tiger_2', colors: [0x5e6670, 0x2e343c, 0xb0b8c0] },
  hrim: { pattern: 'tiger_3', colors: [0x3a2e4a, 0x1c1626, 0xe0b040] },
};

/**
 * Stage 12 rework: Ковила, Буревій, Грім get their own non-directional patterns
 * (kovyla / burevii / hrim). A stored paint still on its old borrowed pattern takes
 * the new one, and the built-in colors too if they were never edited. Same object if nothing changes.
 */
export function migrateOwnPatterns12<T>(json: T): T {
  if (typeof json !== 'object' || json === null) return json;
  const src = json as Record<string, unknown>;
  const paints = src.paints as Record<string, Record<string, unknown>> | undefined;
  if (typeof paints !== 'object' || paints === null) return json;
  let next: Record<string, unknown> | null = null;
  for (const [id, old] of Object.entries(BORROWED_PATTERNS_12)) {
    const p = paints[id];
    const def = DEFAULT_PAINTS[id];
    if (!def || typeof p !== 'object' || p === null || p.pattern !== old.pattern) continue;
    const fresh = p.primary === old.colors[0] && p.secondary === old.colors[1] && p.accent === old.colors[2];
    next ??= { ...paints };
    next[id] = { ...p, pattern: def.pattern, ...(fresh ? { primary: def.primary, secondary: def.secondary, accent: def.accent } : {}) };
  }
  return next ? ({ ...src, paints: next } as T) : json;
}
