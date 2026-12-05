import { isContinuous, type BotProfile, type HullConfig, type ScoringConfig, type WeaponConfig } from '@tanks/shared';

/**
 * How the balance forms present each config field. Validation is NOT here:
 * the shared Zod schema decides what is valid; this only adds labels, units
 * and the degree <-> radian display conversion.
 *
 *   number / int  stored and shown as is
 *   angle         stored in radians, edited in degrees
 *   rate          stored in rad/s, edited in °/s
 */
export type FieldKind = 'number' | 'int' | 'angle' | 'rate' | 'bool' | 'text' | 'color' | 'fire' | 'sound';

export interface FieldDef<T> {
  key: keyof T & string;
  label: string;
  kind: FieldKind;
  unit?: string;
  /** Optional in the schema: an empty input removes the field (the sim's default applies). */
  optional?: boolean;
  hint?: string;
  step?: number;
}

export interface FieldGroup<T> {
  title: string;
  when?: (v: T) => boolean;
  fields: FieldDef<T>[];
}

const discrete = (w: WeaponConfig) => !isContinuous(w);

export const WEAPON_GROUPS: FieldGroup<WeaponConfig>[] = [
  {
    title: 'General',
    fields: [
      { key: 'name', label: 'Name', kind: 'text' },
      { key: 'description', label: 'Description', kind: 'text', hint: 'One line under the name in the garage' },
      { key: 'fire', label: 'Fire mode', kind: 'fire', hint: 'Changing it may require the matching fields below' },
      { key: 'turretTurnRate', label: 'Turret turn rate', kind: 'rate', unit: '°/s' },
      { key: 'range', label: 'Range', kind: 'number', unit: 'm' },
      { key: 'muzzleLength', label: 'Muzzle length', kind: 'number', unit: 'm', hint: 'Must match the 3D model' },
      { key: 'color', label: 'Effect color', kind: 'color' },
      { key: 'sound', label: 'Sound', kind: 'sound', hint: 'Shot (one-shot) or stream loop (cone / beam)' },
      { key: 'chargeSound', label: 'Charge sound', kind: 'sound', optional: true, hint: 'Looping; needed with charge' },
    ],
  },
  {
    title: 'Reload',
    when: discrete,
    fields: [
      { key: 'reloadMs', label: 'Reload', kind: 'int', unit: 'ms', step: 10 },
      { key: 'chargeMs', label: 'Charge before shot', kind: 'int', unit: 'ms', optional: true, hint: 'Hitscan only' },
      { key: 'barrels', label: 'Barrels', kind: 'int', optional: true },
      { key: 'barrelSpacing', label: 'Barrel spacing', kind: 'number', unit: 'm', optional: true },
    ],
  },
  {
    title: 'Projectile',
    when: (w) => w.fire === 'projectile',
    fields: [
      { key: 'projectileSpeed', label: 'Speed', kind: 'number', unit: 'm/s' },
      { key: 'projectileRadius', label: 'Radius', kind: 'number', unit: 'm', step: 0.01 },
      { key: 'bounces', label: 'Bounces', kind: 'int', optional: true },
      { key: 'groundHug', label: 'Ground hug height', kind: 'number', unit: 'm', optional: true, step: 0.1 },
      { key: 'aoeRadius', label: 'Explosion radius', kind: 'number', unit: 'm', optional: true },
      { key: 'aoeEdgeScale', label: 'Explosion edge scale', kind: 'number', unit: '×', optional: true, step: 0.05 },
    ],
  },
  {
    title: 'Hitscan',
    when: (w) => w.fire === 'hitscan',
    fields: [
      { key: 'pierce', label: 'Pierces tanks', kind: 'bool', optional: true },
      { key: 'pierceFalloff', label: 'Pierce falloff', kind: 'number', unit: '×', optional: true, step: 0.05 },
    ],
  },
  {
    title: 'Stream (cone / beam)',
    when: isContinuous,
    fields: [
      { key: 'coneAngle', label: 'Cone / lock angle', kind: 'angle', unit: '°' },
      { key: 'energyMax', label: 'Energy', kind: 'number' },
      { key: 'energyDrain', label: 'Drain', kind: 'number', unit: '/s', optional: true },
      { key: 'energyRegen', label: 'Regen', kind: 'number', unit: '/s', optional: true },
      { key: 'energyRestart', label: 'Restart at', kind: 'number', unit: '× max', optional: true, step: 0.05 },
    ],
  },
  {
    title: 'Auto-aim',
    fields: [
      { key: 'autoAimPitch', label: 'Pitch up', kind: 'angle', unit: '°', optional: true },
      { key: 'autoAimPitchDown', label: 'Pitch down', kind: 'angle', unit: '°', optional: true, hint: 'Default: pitch up' },
      { key: 'autoAimYaw', label: 'Yaw snap', kind: 'angle', unit: '°', optional: true, hint: 'Discrete weapons' },
    ],
  },
];

export const HULL_GROUPS: FieldGroup<HullConfig>[] = [
  {
    title: 'Durability',
    fields: [
      { key: 'name', label: 'Name', kind: 'text' },
      { key: 'maxHp', label: 'Max HP', kind: 'int', step: 5 },
    ],
  },
  {
    title: 'Movement',
    fields: [
      { key: 'maxSpeed', label: 'Top speed', kind: 'number', unit: 'm/s', step: 0.5 },
      { key: 'reverseSpeed', label: 'Reverse speed', kind: 'number', unit: 'm/s', step: 0.5 },
      { key: 'accel', label: 'Acceleration', kind: 'number', unit: 'm/s²' },
      { key: 'brake', label: 'Braking', kind: 'number', unit: 'm/s²' },
      { key: 'turnRate', label: 'Turn rate', kind: 'rate', unit: '°/s' },
    ],
  },
  {
    title: 'Body (hit box)',
    fields: [
      { key: 'length', label: 'Length', kind: 'number', unit: 'm', step: 0.05 },
      { key: 'width', label: 'Width', kind: 'number', unit: 'm', step: 0.05 },
      { key: 'height', label: 'Height', kind: 'number', unit: 'm', step: 0.05 },
      { key: 'radius', label: 'Soft radius', kind: 'number', unit: 'm', step: 0.05 },
    ],
  },
];

export const BOT_FIELDS: FieldDef<BotProfile>[] = [
  { key: 'name', label: 'Name', kind: 'text' },
  { key: 'reactionMs', label: 'Reaction', kind: 'int', unit: 'ms', step: 10 },
  { key: 'aimErrorRad', label: 'Aim error', kind: 'angle', unit: '°', step: 0.1 },
  { key: 'thinkHz', label: 'Decisions', kind: 'number', unit: 'Hz' },
  { key: 'retreatHpRatio', label: 'Retreat below', kind: 'number', unit: '× HP', step: 0.05 },
  { key: 'aggression', label: 'Aggression', kind: 'number', unit: '0..1', step: 0.05 },
  { key: 'sightRange', label: 'Sight range', kind: 'number', unit: 'm' },
  { key: 'prefire', label: 'Pre-fire corners', kind: 'bool' },
];

/** Player score weights (Rules tab). Bounds come from ScoringSchema (weights >= 0). */
export const SCORING_GROUPS: FieldGroup<ScoringConfig>[] = [
  {
    title: 'Player score',
    fields: [
      { key: 'kill', label: 'Per kill', kind: 'number', unit: 'pts', step: 1 },
      { key: 'damage', label: 'Per damage HP', kind: 'number', unit: 'pts', step: 0.01, hint: 'HP actually removed (no overkill)' },
      { key: 'heal', label: 'Per healed HP', kind: 'number', unit: 'pts', step: 0.01, hint: 'HP actually restored (no overheal)' },
    ],
  },
];

const RAD = 180 / Math.PI;

/** Stored value -> number shown in the form. */
export function toDisplay(kind: FieldKind, v: number): number {
  return kind === 'angle' || kind === 'rate' ? Math.round(v * RAD * 1e6) / 1e6 : v;
}

/** Number typed in the form -> stored value. */
export function fromDisplay(kind: FieldKind, v: number): number {
  return kind === 'angle' || kind === 'rate' ? v / RAD : v;
}

/** Unit-aware text of a config value at `path` (diffs). */
export function describeValue(path: string, v: unknown): string {
  if (typeof v !== 'number') return v === undefined ? '—' : typeof v === 'string' || typeof v === 'boolean' ? String(v) : JSON.stringify(v);
  const key = path.split('.').pop()!;
  const all: FieldDef<object>[] = [
    ...(path.startsWith('scoring.') ? SCORING_GROUPS.flatMap((g) => g.fields) : []),
    ...WEAPON_GROUPS.flatMap((g) => g.fields),
    ...HULL_GROUPS.flatMap((g) => g.fields),
    ...BOT_FIELDS,
  ] as FieldDef<object>[];
  const def = all.find((f) => f.key === key);
  if (!def) return String(v);
  if (def.kind === 'color') return `#${v.toString(16).padStart(6, '0')}`;
  const shown = toDisplay(def.kind, v);
  return `${Number(shown.toFixed(4))}${def.unit ? ` ${def.unit}` : ''}`;
}
