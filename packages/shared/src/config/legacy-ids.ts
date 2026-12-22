/**
 * Old turret ids / names / sound ids from before stage 8.0 (the folklore rename),
 * old hull ids / names from before stage 10b, plus the "no traces" check built on them. Pure data with NO imports and only
 * erasable TypeScript, so plain Node (type stripping) can load it too: the
 * public-release script (`scripts/publish-public.mjs`) runs the same check as
 * `test/legacy.test.ts`. Migrations use these through `./legacy`.
 */

/** Old turret id -> new turret id. */
export const LEGACY_WEAPON_IDS: Readonly<Record<string, string>> = {
  smoky: 'kotyhoroshko',
  thunder: 'perun',
  ricochet: 'blud',
  twins: 'didky',
  freeze: 'karachun',
  isida: 'mavka',
  flamethrower: 'zmii',
  rail: 'vii',
};

/** Old turret display names (for the "no traces" check and docs). */
export const LEGACY_WEAPON_NAMES: readonly string[] = ['Смокі', 'Громобій', 'Рикошет', 'Твінс', 'Фріз', 'Ізида', 'Вогнемет', 'Рельса'];

/** Old hull id -> new hull id (stage 10b). */
export const LEGACY_HULL_IDS: Readonly<Record<string, string>> = {
  light: 'vovkulaka',
  medium: 'kharakternyk',
  heavy: 'velet',
};

/** Old hull display names (for the "no traces" check). */
export const LEGACY_HULL_NAMES: readonly string[] = ['Легкий', 'Середній', 'Важкий'];

/** Old sound registry id -> new one. */
export const LEGACY_SOUND_IDS: Readonly<Record<string, string>> = {
  rail_shot: 'pierce_shot',
  rail_charge: 'pierce_charge',
  freeze_loop: 'frost_loop',
};

/** The only files (repo-relative, `/`) allowed to know the old ids: aliases, migrations and their tests. */
export const LEGACY_TRACE_ALLOWED: readonly string[] = [
  'packages/shared/src/config/legacy-ids.ts',
  'packages/shared/src/config/legacy.ts',
  'packages/shared/test/legacy.test.ts',
  'apps/admin/src/db/data-migrations.ts',
  'apps/admin/test/migration.test.ts',
];

/** File extensions the trace check reads. */
export const LEGACY_TRACE_EXT = /\.(ts|tsx|mjs|js|css|json|md|html|yml|yaml)$/;

const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Line patterns that betray an old id or name, with a label. */
export function legacyTracePatterns(): [RegExp, string][] {
  const oldIds = [...Object.keys(LEGACY_WEAPON_IDS), ...Object.keys(LEGACY_SOUND_IDS)].map(esc).join('|');
  const oldHulls = Object.keys(LEGACY_HULL_IDS).map(esc).join('|');
  return [
    // as a value / key / property: 'rail', "rail", `rail`, rail: , .rail, ['rail']
    [new RegExp(`['"\`](${oldIds})['"\`/]|(^|[\\s{,(])(${oldIds})\\s*:|\\??\\.(${oldIds})\\b`, 'm'), 'old turret / sound id'],
    // words that are names only (rail / freeze / thunder are also common words, checked as ids above)
    [/\b(smoky|isida|twins|flamethrower|ricochets?)\b/i, 'old turret name'],
    [new RegExp(LEGACY_WEAPON_NAMES.map(esc).join('|')), 'old Ukrainian turret name'],
    // hull ids are common words (quality preset 'medium', 'light' themes): only in hull contexts
    [new RegExp(`hull\\w*['"\`]?\\s*[:=,(]\\s*['"\`](${oldHulls})['"\`]|hulls\\??\\.(${oldHulls})\\b|hulls\\??\\.?\\[['"\`](${oldHulls})['"\`]|'hull',\\s*['"\`](${oldHulls})['"\`]`, 'i'), 'old hull id'],
    [new RegExp(`['"\`](${LEGACY_HULL_NAMES.map(esc).join('|')})['"\`]`), 'old Ukrainian hull name'],
  ];
}

/** `path:line: label: text` for every offending line of one file (empty if allowed or clean). */
export function findLegacyTraces(path: string, text: string): string[] {
  if (LEGACY_TRACE_ALLOWED.includes(path)) return [];
  const patterns = legacyTracePatterns();
  const out: string[] = [];
  text.split('\n').forEach((line, i) => {
    for (const [re, what] of patterns) if (re.test(line)) out.push(`${path}:${i + 1}: ${what}: ${line.trim().slice(0, 80)}`);
  });
  return out;
}
