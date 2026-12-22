/**
 * Legacy aliases: turret ids, names and sound ids from before stage 8.0 (the
 * folklore rename) and hull ids from before stage 10b. The ONLY place where the old ids live; used exclusively by
 * data migrations (admin DB, client localStorage) and their tests. Runtime
 * code (sim, server, protocol) never maps old ids: they are rejected.
 */
import { HULLS, WEAPONS } from './index';
import { LEGACY_HULL_IDS, LEGACY_SOUND_IDS, LEGACY_WEAPON_IDS } from './legacy-ids';

// The id / name tables and the "no traces" check live in a dependency-free module (also read by plain Node).
export * from './legacy-ids';

/** New id for an old turret id; a current id passes through; anything else -> undefined. */
export function migrateWeaponId(id: unknown): string | undefined {
  if (typeof id !== 'string') return undefined;
  if (Object.hasOwn(LEGACY_WEAPON_IDS, id)) return LEGACY_WEAPON_IDS[id];
  return Object.hasOwn(WEAPONS, id) ? id : undefined;
}

/** Like `migrateWeaponId`, but keeps unknown ids as they are (stored history). */
export function renameWeaponId(id: string): string {
  return Object.hasOwn(LEGACY_WEAPON_IDS, id) ? LEGACY_WEAPON_IDS[id]! : id;
}

/** New id for an old hull id; a current id passes through; anything else -> undefined. */
export function migrateHullId(id: unknown): string | undefined {
  if (typeof id !== 'string') return undefined;
  if (Object.hasOwn(LEGACY_HULL_IDS, id)) return LEGACY_HULL_IDS[id];
  return Object.hasOwn(HULLS, id) ? id : undefined;
}

/** Like `migrateHullId`, but keeps unknown ids as they are (stored history). */
export function renameHullId(id: string): string {
  return Object.hasOwn(LEGACY_HULL_IDS, id) ? LEGACY_HULL_IDS[id]! : id;
}

/**
 * A stored garage choice (client localStorage) -> a valid loadout: old turret
 * and hull ids are moved to the new ones, unknown or corrupt values fall back to the
 * defaults. `migrated` = the stored value should be rewritten.
 */
export function parseStoredLoadout(
  raw: string | null,
  hullIds: readonly string[],
  weaponIds: readonly string[],
  defaults: { hullId: string; weaponId: string },
): { hullId: string; weaponId: string; migrated: boolean } {
  let v: { hullId?: unknown; weaponId?: unknown } = {};
  try {
    const parsed: unknown = JSON.parse(raw ?? '{}');
    if (typeof parsed === 'object' && parsed !== null) v = parsed as typeof v;
  } catch {
    /* corrupt value */
  }
  const hullRenamed = migrateHullId(v.hullId);
  const hullId = hullRenamed !== undefined && hullIds.includes(hullRenamed) ? hullRenamed : defaults.hullId;
  const renamed = migrateWeaponId(v.weaponId);
  const weaponId = renamed !== undefined && weaponIds.includes(renamed) ? renamed : defaults.weaponId;
  return { hullId, weaponId, migrated: raw !== null && (weaponId !== v.weaponId || hullId !== v.hullId) };
}

function renameSound(v: unknown): unknown {
  return typeof v === 'string' && Object.hasOwn(LEGACY_SOUND_IDS, v) ? LEGACY_SOUND_IDS[v] : v;
}

/**
 * Rewrites a stored balance config (any version, old or new) to the current
 * turret ids: keys renamed in place (order kept, `parseGameConfig` checks it),
 * `id`, `name` and `description` taken from the built-in turret, sound ids
 * renamed. Values (balance numbers) are untouched. Idempotent; returns the
 * input object itself when nothing changes.
 */
export function migrateConfigJson<T>(json: T): T {
  return migrateHulls(migrateWeapons(json));
}

/**
 * Stage 10b hulls: old keys renamed (id / name from the built-in hull, values
 * kept), the new hulls added from the built-in config, all in the built-in
 * order (`parseGameConfig` checks it); unknown keys stay at the end so the
 * schema reports them. Idempotent; same object when nothing changes.
 */
function migrateHulls<T>(json: T): T {
  if (typeof json !== 'object' || json === null) return json;
  const hulls = (json as { hulls?: unknown }).hulls;
  if (typeof hulls !== 'object' || hulls === null) return json;
  const renamed: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(hulls as Record<string, unknown>)) {
    const id = renameHullId(key);
    if (id !== key && typeof value === 'object' && value !== null) renamed[id] = { ...(value as object), id, name: HULLS[id]!.name };
    else renamed[id] = value;
  }
  const out: Record<string, unknown> = {};
  for (const id of Object.keys(HULLS)) out[id] = renamed[id] ?? JSON.parse(JSON.stringify(HULLS[id]));
  for (const [id, v] of Object.entries(renamed)) if (!(id in out)) out[id] = v;
  return JSON.stringify(out) === JSON.stringify(hulls) ? json : ({ ...json, hulls: out } as T);
}

function migrateWeapons<T>(json: T): T {
  if (typeof json !== 'object' || json === null) return json;
  const weapons = (json as { weapons?: unknown }).weapons;
  if (typeof weapons !== 'object' || weapons === null) return json;
  let changed = false;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(weapons as Record<string, unknown>)) {
    const id = renameWeaponId(key);
    const def = WEAPONS[id];
    if (!def || typeof value !== 'object' || value === null) {
      out[id] = value;
      changed ||= id !== key;
      continue;
    }
    const w = value as Record<string, unknown>;
    const next: Record<string, unknown> = { ...w, id, name: def.name, description: def.description };
    if ('sound' in w) next.sound = renameSound(w.sound);
    if ('chargeSound' in w) next.chargeSound = renameSound(w.chargeSound);
    // keep the field order of the stored object, `description` right after `name`
    const ordered: Record<string, unknown> = {};
    for (const k of Object.keys(w)) {
      ordered[k] = next[k];
      if (k === 'name') ordered.description = next.description;
    }
    for (const k of Object.keys(next)) if (!(k in ordered)) ordered[k] = next[k];
    out[id] = ordered;
    changed ||= id !== key || JSON.stringify(ordered) !== JSON.stringify(w);
  }
  return changed ? ({ ...json, weapons: out } as T) : json;
}
