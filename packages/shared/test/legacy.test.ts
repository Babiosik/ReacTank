import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  createDefaultConfig,
  HULLS,
  LEGACY_HULL_IDS,
  LEGACY_HULL_NAMES,
  migrateHullId,
  findLegacyTraces,
  LEGACY_SOUND_IDS,
  LEGACY_TRACE_ALLOWED,
  LEGACY_TRACE_EXT,
  LEGACY_WEAPON_IDS,
  LEGACY_WEAPON_NAMES,
  migrateConfigJson,
  migrateWeaponId,
  parseGameConfig,
  parseStoredLoadout,
  PLAYABLE_HULLS,
  WEAPONS,
} from '../src';

const IDS = Object.keys(WEAPONS);
const DEFAULTS = { hullId: 'kharakternyk', weaponId: IDS[0]! };

describe('legacy aliases (stage 8.0 turret rename)', () => {
  it('maps every old id to an existing new one, keeping the key order 1..8', () => {
    expect(Object.values(LEGACY_WEAPON_IDS)).toEqual(IDS);
    expect(LEGACY_WEAPON_NAMES).toHaveLength(IDS.length);
    expect(migrateWeaponId('rail')).toBe('vii');
    expect(migrateWeaponId('vii')).toBe('vii');
    expect(migrateWeaponId('bfg')).toBeUndefined();
    expect(migrateWeaponId(42)).toBeUndefined();
  });

  it('every weapon has a one-line description', () => {
    for (const w of Object.values(WEAPONS)) expect(w.description.length).toBeGreaterThan(10);
  });

  it('migrateConfigJson: renamed keys in order, new names / descriptions / sounds, values kept; idempotent', () => {
    const cur = createDefaultConfig();
    const oldByNew = Object.fromEntries(Object.entries(LEGACY_WEAPON_IDS).map(([o, n]) => [n, o]));
    const oldSound = Object.fromEntries(Object.entries(LEGACY_SOUND_IDS).map(([o, n]) => [n, o]));
    const weapons: Record<string, unknown> = {};
    Object.values(cur.weapons).forEach((w, i) => {
      const { description: _d, ...rest } = w;
      weapons[oldByNew[w.id]!] = {
        ...rest,
        id: oldByNew[w.id],
        name: LEGACY_WEAPON_NAMES[i],
        sound: oldSound[w.sound] ?? w.sound,
        ...(w.chargeSound ? { chargeSound: oldSound[w.chargeSound] } : {}),
        reloadMs: w.reloadMs + 1,
      };
    });
    const old = { ...cur, weapons };
    const rejected = parseGameConfig(old);
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) expect(rejected.errors).toEqual([expect.stringMatching(/^weapons: unknown turret ids \[.*\], expected \[kotyhoroshko,/)]);
    const migrated = migrateConfigJson(old);
    const r = parseGameConfig(migrated);
    expect(r.ok).toBe(true);
    expect(Object.keys(migrated.weapons)).toEqual(IDS);
    for (const id of IDS) {
      const w = (migrated.weapons as Record<string, typeof WEAPONS[string]>)[id]!;
      expect([w.id, w.name, w.description, w.sound, w.reloadMs]).toEqual([id, WEAPONS[id]!.name, WEAPONS[id]!.description, WEAPONS[id]!.sound, WEAPONS[id]!.reloadMs + 1]);
    }
    expect(migrateConfigJson(migrated)).toBe(migrated);
    expect(migrateConfigJson(cur)).toBe(cur);
  });

  it('client loadout: old id migrates, unknown / corrupt -> defaults without a crash', () => {
    const parse = (raw: string | null) => parseStoredLoadout(raw, PLAYABLE_HULLS, IDS, DEFAULTS);
    expect(parse(JSON.stringify({ hullId: 'heavy', weaponId: 'isida' }))).toEqual({ hullId: 'velet', weaponId: 'mavka', migrated: true });
    expect(parse(JSON.stringify({ hullId: 'light', weaponId: 'vii' }))).toEqual({ hullId: 'vovkulaka', weaponId: 'vii', migrated: true });
    expect(parse(JSON.stringify({ hullId: 'tur', weaponId: 'vii' }))).toEqual({ hullId: 'tur', weaponId: 'vii', migrated: false });
    expect(parse(JSON.stringify({ hullId: 'tank9000', weaponId: 'bfg' }))).toEqual({ ...DEFAULTS, migrated: true });
    expect(parse('{not json')).toEqual({ ...DEFAULTS, migrated: true });
    expect(parse('null')).toEqual({ ...DEFAULTS, migrated: true });
    expect(parse(null)).toEqual({ ...DEFAULTS, migrated: false });
  });
});

describe('legacy aliases (stage 10b hull rename)', () => {
  it('maps old hull ids to the matching new ones', () => {
    expect(LEGACY_HULL_IDS).toEqual({ light: 'vovkulaka', medium: 'kharakternyk', heavy: 'velet' });
    expect(migrateHullId('medium')).toBe('kharakternyk');
    expect(migrateHullId('otaman')).toBe('otaman');
    expect(migrateHullId('tank9000')).toBeUndefined();
  });

  it('migrateConfigJson: old hull keys renamed with values kept, new hulls added in order; idempotent', () => {
    const cur = createDefaultConfig();
    const oldByNew = Object.fromEntries(Object.entries(LEGACY_HULL_IDS).map(([o, n]) => [n, o]));
    const hulls: Record<string, unknown> = {};
    // a pre-10b version: only light / medium / heavy + dummy, no turret mount fields
    for (const [id, h] of Object.entries(cur.hulls)) {
      const old = oldByNew[id];
      if (!old && id !== 'dummy') continue;
      const { turretMountX: _x, turretMountHeight: _h, ...rest } = h;
      hulls[old ?? id] = { ...rest, id: old ?? id, name: old ? LEGACY_HULL_NAMES[Object.keys(LEGACY_HULL_IDS).indexOf(old)] : h.name, maxHp: h.maxHp + 5 };
    }
    const old = { ...cur, hulls };
    const rejected = parseGameConfig(old);
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) expect(rejected.errors).toEqual([expect.stringMatching(/^hulls: unknown hull ids \[light,medium,heavy\]/)]);
    const migrated = migrateConfigJson(old);
    const r = parseGameConfig(migrated);
    expect(r.ok, JSON.stringify(r)).toBe(true);
    expect(Object.keys(migrated.hulls)).toEqual(Object.keys(HULLS));
    if (!r.ok) return;
    expect([r.config.hulls.velet!.name, r.config.hulls.velet!.maxHp]).toEqual([HULLS.velet!.name, HULLS.velet!.maxHp + 5]);
    expect(r.config.hulls.velet!.turretMountHeight).toBe(HULLS.velet!.turretMountHeight);
    expect(r.config.hulls.tur).toEqual(HULLS.tur);
    expect(migrateConfigJson(migrated)).toBe(migrated);
  });
});

// ---------------------------------------------------------------- no traces

// Same check as the public-release script (`scripts/publish-public.mjs`), via `findLegacyTraces`.
const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const SCAN = ['apps', 'packages', 'scripts', 'docs'];
const ROOT_FILES = ['README.md', 'CLAUDE.md', 'package.json'];
const SKIP_DIRS = new Set(['node_modules', 'dist', '.next', '.next-e2e', '.vite', 'drizzle', 'data', 'test-results', 'playwright-report']);

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (LEGACY_TRACE_EXT.test(name)) out.push(p);
  }
  return out;
}

describe('no traces of the old turret ids', () => {
  it('the check catches ids, names and Ukrainian names, and skips the allowed files', () => {
    expect(findLegacyTraces('a.ts', `const w = 'isida';\nok\nx.rail = 1\n${LEGACY_WEAPON_NAMES[0]}`).map((p) => p.split(':')[1])).toEqual(['1', '1', '3', '4']); // 'isida' = id + name
    expect(findLegacyTraces('a.md', 'rail tracks, freezing cold, thunderstorm')).toEqual([]);
    expect(findLegacyTraces(LEGACY_TRACE_ALLOWED[0]!, "'isida'")).toEqual([]);
    // hull ids: only where they are hull ids (quality 'medium' is fine)
    const hullHits = findLegacyTraces('a.ts', "addTank(w, { hullId: 'medium' })\nquality: 'medium'\nc.hulls.heavy.maxHp\nownsItem(c, p, 'hull', 'light')\nname: 'Важкий'");
    expect(hullHits.map((p) => p.split(':')[1])).toEqual(['1', '3', '4', '5']);
  });

  it('the repo mentions old ids and names only in aliases and migrations', () => {
    const files = [...SCAN.flatMap((d) => walk(join(ROOT, d))), ...ROOT_FILES.map((f) => join(ROOT, f))];
    expect(files.length).toBeGreaterThan(100);
    const problems = files.flatMap((f) => findLegacyTraces(relative(ROOT, f).replaceAll('\\', '/'), readFileSync(f, 'utf8')));
    expect(problems).toEqual([]);
  });
});
