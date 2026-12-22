import { isContinuous, type DropsConfig, type DropTypeConfig, type BotFeature, type BotGearConfig, type BotSkillParam, type CpConfig, type CtfConfig, type HullConfig, type PaintConfig, type ProgressionConfig, type ScoringConfig, type StreaksConfig, type WeaponConfig } from '@tanks/shared';

/**
 * How the balance forms present each config field. Validation is NOT here:
 * the shared Zod schema decides what is valid; this only adds labels, units
 * and the degree <-> radian display conversion.
 *
 *   number / int  stored and shown as is
 *   angle         stored in radians, edited in degrees
 *   rate          stored in rad/s, edited in °/s
 */
export type FieldKind = 'number' | 'int' | 'angle' | 'rate' | 'bool' | 'text' | 'color' | 'fire' | 'sound' | 'pattern';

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

const unlockGroup = <T extends { rankRequired: number; price: number }>(): FieldGroup<T> => ({
  title: 'Unlock (garage)',
  fields: [
    { key: 'rankRequired', label: 'Rank required', kind: 'int', hint: '1 = from the start. Rank names: Economy tab' },
    { key: 'price', label: 'Price', kind: 'int', unit: 'crystals', step: 10, hint: 'Rank 1 + price 0 = starter kit (free for everyone)' },
  ],
});

export const WEAPON_GROUPS: FieldGroup<WeaponConfig>[] = [
  unlockGroup<WeaponConfig>(),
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
    title: 'Push',
    fields: [
      { key: 'impulse', label: 'Impulse on hit', kind: 'number', unit: 'm/s', optional: true, step: 0.1, hint: 'Push given to the target, at hull mass 1 (divided by mass). Streams: per second' },
      { key: 'recoil', label: 'Recoil', kind: 'number', unit: 'm/s', optional: true, step: 0.1, hint: 'Push given to the shooter, backwards along the barrel' },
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

/** Paints (stage 9c): cosmetics only, nothing here changes how a tank plays. */
export const PAINT_GROUPS: FieldGroup<PaintConfig>[] = [
  unlockGroup<PaintConfig>(),
  {
    title: 'Look',
    fields: [
      { key: 'name', label: 'Name', kind: 'text' },
      { key: 'primary', label: 'Primary', kind: 'color', hint: 'Hull top and turret' },
      { key: 'secondary', label: 'Secondary', kind: 'color', hint: 'Lower hull; 2nd pattern color' },
      { key: 'accent', label: 'Accent', kind: 'color', hint: '3rd pattern color' },
      { key: 'pattern', label: 'Pattern', kind: 'pattern', hint: 'Medium+ graphics; low shows plain colors' },
      { key: 'patternScale', label: 'Pattern scale', kind: 'number', unit: 'tiles/m', step: 0.05, hint: 'Bigger = finer pattern' },
    ],
  },
];

export const HULL_GROUPS: FieldGroup<HullConfig>[] = [
  unlockGroup<HullConfig>(),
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
      { key: 'turnAccel', label: 'Turn acceleration', kind: 'rate', unit: '°/s²', optional: true, hint: 'Turn inertia. Default: 10 × turn rate' },
      { key: 'grip', label: 'Track grip', kind: 'number', unit: 'm/s²', optional: true, hint: 'How fast sideways sliding after a push dies out. Default 16' },
    ],
  },
  {
    title: 'Physics',
    fields: [
      { key: 'mass', label: 'Mass', kind: 'number', unit: '× medium', optional: true, step: 0.05, hint: 'Pushes and sway divide by it. Default 1' },
      { key: 'suspensionStiffness', label: 'Suspension stiffness', kind: 'number', unit: '1/s²', optional: true, step: 5, hint: 'Higher = faster, smaller sway. Default 90' },
      { key: 'suspensionDamping', label: 'Suspension damping', kind: 'number', unit: '1/s', optional: true, step: 0.5, hint: 'Higher = settles sooner. Default 11' },
    ],
  },
  {
    title: 'Body (hit box)',
    fields: [
      { key: 'length', label: 'Length', kind: 'number', unit: 'm', step: 0.05 },
      { key: 'width', label: 'Width', kind: 'number', unit: 'm', step: 0.05 },
      { key: 'height', label: 'Height', kind: 'number', unit: 'm', step: 0.05 },
      { key: 'radius', label: 'Soft radius', kind: 'number', unit: 'm', step: 0.05 },
      { key: 'turretMountX', label: 'Turret mount offset', kind: 'number', unit: 'm', step: 0.05, hint: 'Pivot along the hull from its center (+ forward). Must match the 3D model' },
      { key: 'turretMountHeight', label: 'Turret mount height', kind: 'number', unit: 'm', step: 0.05, hint: 'Pivot above the ground; shots leave 0.25 m higher' },
    ],
  },
];

/** Bot skill parameters (stage 15a, botSkill.params): a rank 1 value and a top rank value each. */
export interface BotParamDef {
  key: BotSkillParam;
  label: string;
  kind: FieldKind;
  unit: string;
  step?: number;
  hint: string;
}

export const BOT_PARAM_DEFS: BotParamDef[] = [
  { key: 'reactionMs', label: 'Reaction', kind: 'int', unit: 'ms', step: 10, hint: 'From spotting a target to the first shot. Shrinks geometrically with the rank' },
  { key: 'aimErrorRad', label: 'Aim error', kind: 'angle', unit: '°', step: 0.1, hint: 'Typical drift of the aim point. Shrinks geometrically with the rank' },
  { key: 'turretSpeed', label: 'Turret speed', kind: 'number', unit: '× turret rate', step: 0.05, hint: 'How fast it brings the turret onto a target' },
  { key: 'sightRange', label: 'Notices from', kind: 'number', unit: 'm', step: 1, hint: 'Enemies in line of sight closer than this' },
  { key: 'memoryMs', label: 'Remembers a lost target', kind: 'int', unit: 'ms', step: 100, hint: 'Needs the tracking feature; aggressive bots ×1.4, cautious ×0.6' },
  { key: 'thinkHz', label: 'Decisions', kind: 'number', unit: 'Hz', step: 0.5, hint: 'Driving and aiming still run every tick' },
  { key: 'cornerCut', label: 'Corner cutting', kind: 'number', unit: '0..1', step: 0.05, hint: '1 = turns early and snags corners (backs up and drives on)' },
];

/** Bot behavior features (botSkill.features): what each one does. */
export const BOT_FEATURE_INFO: Record<BotFeature, { label: string; hint: string }> = {
  tracking: { label: 'Tracking', hint: 'Keeps a target that left sight, chases its last spot, pre-aims there' },
  distance: { label: 'Fighting distance', hint: 'Keeps the distance its weapon likes, circles, backs off. Before: charges straight in' },
  ramming: { label: 'Ramming', hint: 'Pushes a target off a ledge: weapon push or hull ram' },
  retreat: { label: 'Retreat at low HP', hint: 'Threshold from aggression (below)' },
  buffs: { label: 'Picks up drops', hint: 'Buffs and medkits nearby (medkit first when hurt)' },
  lead: { label: 'Leading', hint: 'Leads moving targets; waits for the hull to stop swaying' },
  support: { label: 'Smart support', hint: 'Heal weapons heal allies and answer "heal me"' },
  targeting: { label: 'Target choice', hint: 'Finishes weak enemies in reach, focuses what allies fight' },
  grouping: { label: 'Grouping', hint: 'Keeps near allies, a blast radius apart' },
  dodge: { label: 'Dodging', hint: 'Sidesteps slow shells' },
  cover: { label: 'Cover', hint: 'Hides while reloading, peeks out to shoot' },
  charge: { label: 'Charge + pre-fire', hint: 'Charges a shot only when it will land; pre-fires corners' },
  flank: { label: 'High ground, flanks', hint: 'Takes high ground; aggressive bots flank' },
  ctfRecover: { label: 'CTF: returns own flag', hint: 'Capture the flag only: races to its dropped flag to return it' },
  ctfDefend: { label: 'CTF: base defence', hint: 'Capture the flag only: defenders (cautious bots) guard the own base' },
  ctfIntercept: { label: 'CTF: intercepts carrier', hint: 'Capture the flag only: the enemy carrier is the top target, cut off on its way home' },
  ctfEscort: { label: 'CTF: escorts carrier', hint: 'Capture the flag only: attackers ride along with the own carrier' },
  ctfRoute: { label: 'CTF: safe route', hint: 'Capture the flag only: the carrier drives home away from the enemies' },
  cpValue: { label: 'CP: point value', hint: 'Control points only: picks a neutral / weakly held point, not just the nearest' },
  cpRetake: { label: 'CP: retakes', hint: 'Control points only: rushes back to an own point the enemy is taking' },
  cpDefend: { label: 'CP: defends points', hint: 'Control points only: defenders (cautious bots) guard the own points' },
  cpSpread: { label: 'CP: spreads out', hint: 'Control points only: spreads over the points instead of all on one' },
  cpCover: { label: 'CP: holds from cover', hint: 'Control points only: holds the circle from a spot with cover next to it' },
};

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

/** Capture the flag rules and points (Rules tab). Bounds come from CtfSchema. */
export const CTF_GROUPS: FieldGroup<CtfConfig>[] = [
  {
    title: 'Capture the flag',
    fields: [
      { key: 'pickupRadius', label: 'Pick-up radius', kind: 'number', unit: 'm', step: 0.1, hint: 'Taking / returning / capturing a flag: tank center this close' },
      { key: 'autoReturnMs', label: 'Auto return', kind: 'int', unit: 'ms', step: 1000, hint: 'A dropped flag nobody touches goes home after this' },
      { key: 'capturePool', label: 'Capture pool', kind: 'number', unit: 'pts', step: 1, hint: 'Points one capture pays out in total' },
      { key: 'stealShare', label: 'Steal share', kind: 'number', unit: '0..1', step: 0.05, hint: 'Of the pool, to who took the flag off the enemy base' },
      { key: 'captureShare', label: 'Capture share', kind: 'number', unit: '0..1', step: 0.05, hint: 'Of the pool, to who brought it home; the rest by the way each carrier won' },
      { key: 'returnScore', label: 'Return', kind: 'number', unit: 'pts', step: 1, hint: 'Returning the own dropped flag by touch' },
      { key: 'carrierKillBonus', label: 'Carrier kill bonus', kind: 'number', unit: 'pts', step: 1, hint: 'On top of the kill' },
    ],
  },
];

/** Control points rules, respawn and points (Rules tab). Bounds come from CpSchema. */
export const CP_GROUPS: FieldGroup<CpConfig>[] = [
  {
    title: 'Control points',
    fields: [
      { key: 'captureMs', label: 'Capture time', kind: 'int', unit: 'ms', step: 500, hint: 'One tank takes a neutral point in this long; neutralizing an enemy point takes as long again' },
      { key: 'extraCapperSpeed', label: 'Extra tank speed', kind: 'number', unit: '×', step: 0.1, hint: 'Each extra tank of the team in the circle adds this share of capture speed' },
      { key: 'maxCappers', label: 'Max cappers', kind: 'int', step: 1, hint: 'Tanks counted for the speed-up' },
      { key: 'holdScore', label: 'Hold score', kind: 'int', unit: 'pts', step: 1, hint: 'Team score each held point pays per interval' },
      { key: 'scoreIntervalMs', label: 'Hold interval', kind: 'int', unit: 'ms', step: 100, hint: 'How often held points pay' },
      { key: 'attackMargin', label: 'Attacked margin', kind: 'number', unit: 'm', step: 1, hint: 'An enemy this far outside the circle makes the point attacked (no respawn there)' },
      { key: 'respawnExtraMs', label: 'Extra respawn time', kind: 'int', unit: 'ms', step: 100, hint: 'On top of the respawn time: time to pick a place' },
      { key: 'spawnRing', label: 'Respawn ring', kind: 'number', unit: 'm', step: 0.5, hint: 'Respawn spots on a ring this wide around the circle' },
      { key: 'capturePool', label: 'Capture pool', kind: 'number', unit: 'pts', step: 1, hint: 'Points taking an enemy point pays out, split by time in the circle' },
      { key: 'neutralizeShare', label: 'Neutralize share', kind: 'number', unit: '0..1', step: 0.05, hint: 'Of the pool, paid on neutralizing; the rest on the capture' },
      { key: 'defenseBonus', label: 'Defence bonus', kind: 'number', unit: 'pts', step: 1, hint: 'On top of a kill in (or from) the circle of an own point' },
    ],
  },
];

export type StreakFields = Omit<StreaksConfig, 'tiers'>;

/** Kill streak callouts (Rules tab); the milestone list is its own table. */
export const STREAK_GROUPS: FieldGroup<StreakFields>[] = [
  {
    title: 'Kill streak callouts',
    fields: [
      { key: 'firstBlood', label: 'First blood', kind: 'text', hint: 'First credited kill of the round' },
      { key: 'ended', label: 'Ended streak', kind: 'text', hint: 'Killing a tank on a streak' },
      { key: 'endedMin', label: 'Ended streak from', kind: 'int', unit: 'kills', hint: 'Victim streak needed for the callout' },
    ],
  },
];

export type EconomyFields = Omit<ProgressionConfig, 'ranks' | 'botGear'>;

/** Round rewards (Economy tab). Formula: see ProgressionSchema in @tanks/shared. */
export const PROGRESSION_GROUPS: FieldGroup<EconomyFields>[] = [
  {
    title: 'XP per round',
    fields: [
      { key: 'xpPerScore', label: 'XP per score point', kind: 'number', unit: '×', step: 0.1 },
      { key: 'winXp', label: 'Win bonus', kind: 'int', unit: 'XP' },
      { key: 'drawXp', label: 'Draw bonus', kind: 'int', unit: 'XP', hint: 'Not above the win bonus' },
    ],
  },
  {
    title: 'Crystals per round',
    fields: [
      { key: 'baseCrystals', label: 'Base', kind: 'int', unit: 'crystals' },
      { key: 'crystalsPerScore', label: 'Per score point', kind: 'number', unit: '×', step: 0.05 },
      { key: 'winCrystals', label: 'Win bonus', kind: 'int', unit: 'crystals' },
      { key: 'drawCrystals', label: 'Draw bonus', kind: 'int', unit: 'crystals', hint: 'Not above the win bonus' },
    ],
  },
  {
    title: 'Farm guard',
    fields: [
      { key: 'minScore', label: 'Minimum score', kind: 'number', unit: 'pts', hint: 'Below it the round pays nothing (AFK). Everything scales with the share of the round played' },
    ],
  },
  {
    title: 'First win of the day',
    fields: [
      { key: 'firstWinMultiplier', label: 'Multiplier', kind: 'number', unit: '×', step: 0.5, hint: 'First WON round of a day: XP and crystals × this (1 = off). Draws, losses and AFK rounds keep the bonus' },
      { key: 'dayTimeZone', label: 'Day time zone', kind: 'text', hint: 'IANA name; the bonus day starts at its midnight (Europe/Kyiv)' },
    ],
  },
];

/** Bot ranks and gear (Economy tab). Formula: see BotGearSchema in @tanks/shared. */
export const BOT_GEAR_GROUPS: FieldGroup<BotGearConfig>[] = [
  {
    title: 'Bot ranks and gear',
    fields: [
      { key: 'rankSpread', label: 'Rank spread', kind: 'int', unit: '± ranks', hint: "Each bot's rank = the battle creator's rank ± this (fixed for the battle)" },
      { key: 'modDropChance', label: 'Lower M chance', kind: 'number', step: 0.05, hint: 'Bots take the highest M open at their rank; with this chance one level lower' },
    ],
  },
];

export type DropsFields = Omit<DropsConfig, 'types'>;

/** Supply drops (Economy tab, stage 12b). Frequencies: tune with the Simulator (boxes ≈ 10 % of a player's crystals). */
export const DROPS_GROUPS: FieldGroup<DropsFields>[] = [
  {
    title: 'Supply drops',
    fields: [
      { key: 'enabled', label: 'Enabled', kind: 'bool', hint: 'Online battles only; offline has none' },
      { key: 'intervalMs', label: 'Regular every', kind: 'int', unit: 'ms', step: 1000, hint: 'Mean time between regular drops in a battle (±50 %)' },
      { key: 'eventIntervalMs', label: 'Event every', kind: 'int', unit: 'ms', step: 600_000, hint: 'Mean time between event drops (treasure), ±50 %. 9 000 000 ms = 2.5 h' },
      { key: 'maxActive', label: 'Max at once', kind: 'int', hint: 'Regular drops waiting / falling / lying at the same time' },
      { key: 'clearance', label: 'Clearance', kind: 'number', unit: 'm', step: 0.5, hint: 'Room around a landing spot (walls, tanks)' },
    ],
  },
];

/**
 * A drop type in the form: `content` flattened (crystals; buff multiplier /
 * duration and heal share only for types that have them, stage 12c). The
 * buffed stat and the emblem are fixed per type (not edited here).
 */
export type DropTypeFields = Omit<DropTypeConfig, 'id' | 'content' | 'symbol'> & {
  crystals: number;
  buffMultiplier?: number;
  buffMs?: number;
  healFraction?: number;
};

export function dropTypeFields(t: DropTypeConfig): DropTypeFields {
  const { id: _id, content, symbol: _symbol, ...rest } = t;
  return {
    ...rest,
    crystals: content.crystals,
    ...(content.buff ? { buffMultiplier: content.buff.multiplier, buffMs: content.buff.durationMs } : {}),
    ...(content.heal ? { healFraction: content.heal.fraction } : {}),
  };
}

/** Writes a flattened form field back into a drop type. */
export function setDropTypeField(t: DropTypeConfig, key: keyof DropTypeFields, v: unknown): DropTypeConfig {
  const c = t.content;
  if (key === 'crystals') return { ...t, content: { ...c, crystals: v as number } };
  if (key === 'buffMultiplier') return c.buff ? { ...t, content: { ...c, buff: { ...c.buff, multiplier: v as number } } } : t;
  if (key === 'buffMs') return c.buff ? { ...t, content: { ...c, buff: { ...c.buff, durationMs: v as number } } } : t;
  if (key === 'healFraction') return c.heal ? { ...t, content: { ...c, heal: { fraction: v as number } } } : t;
  return { ...t, [key]: v };
}

export const DROP_TYPE_GROUPS: FieldGroup<DropTypeFields>[] = [
  {
    title: 'Content and frequency',
    fields: [
      { key: 'name', label: 'Name', kind: 'text' },
      { key: 'crystals', label: 'Crystals', kind: 'int', hint: 'Signed-in accounts only; guests / bots get nothing' },
      { key: 'event', label: 'Event', kind: 'bool', hint: 'Own timer (Event every), one at a time' },
      { key: 'weight', label: 'Weight', kind: 'number', step: 0.1, hint: 'Share among the drops of the same timer (0 = never)' },
    ],
  },
  {
    title: 'Buff',
    when: (v) => v.buffMultiplier !== undefined,
    fields: [
      { key: 'buffMultiplier', label: 'Multiplier', kind: 'number', step: 0.05, hint: 'Damage / speed: > 1 stronger; armor: incoming damage × this (< 1 = less)' },
      { key: 'buffMs', label: 'Duration', kind: 'int', unit: 'ms', step: 1000, hint: 'Picking the same buff again restarts the timer (no stacking)' },
    ],
  },
  {
    title: 'Repair',
    when: (v) => v.healFraction !== undefined,
    fields: [{ key: 'healFraction', label: 'Share of max HP', kind: 'number', step: 0.05, hint: 'Instant; not taken at full HP; statuses stay' }],
  },
  {
    title: 'Timing',
    fields: [
      { key: 'announceMs', label: 'Warning', kind: 'int', unit: 'ms', step: 500, hint: 'Marker on the ground before it falls' },
      { key: 'announce', label: 'Announce', kind: 'bool', hint: '«Скоро впаде …» banner + kill feed line' },
      { key: 'fallMs', label: 'Fall', kind: 'int', unit: 'ms', step: 500 },
      { key: 'lifeMs', label: 'On the ground', kind: 'int', unit: 'ms', step: 5000 },
    ],
  },
  {
    title: 'Look',
    fields: [
      { key: 'size', label: 'Box size', kind: 'number', unit: 'm', step: 0.1 },
      { key: 'color', label: 'Color', kind: 'color' },
      { key: 'glow', label: 'Glow', kind: 'bool', hint: 'Medium+ graphics' },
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
    ...(path.startsWith('ctf.') ? CTF_GROUPS.flatMap((g) => g.fields) : []),
    ...(path.startsWith('cp.') ? CP_GROUPS.flatMap((g) => g.fields) : []),
    ...(path.startsWith('streaks.') ? STREAK_GROUPS.flatMap((g) => g.fields) : []),
    ...(path.startsWith('progression.') ? PROGRESSION_GROUPS.flatMap((g) => g.fields) : []),
    ...(path.startsWith('paints.') ? PAINT_GROUPS.flatMap((g) => g.fields) : []),
    ...(path.startsWith('drops.') ? [...DROPS_GROUPS.flatMap((g) => g.fields as FieldDef<object>[]), ...DROP_TYPE_GROUPS.flatMap((g) => g.fields as FieldDef<object>[])] : []),
    ...WEAPON_GROUPS.flatMap((g) => g.fields),
    ...HULL_GROUPS.flatMap((g) => g.fields),
  ] as FieldDef<object>[];
  const param = path.startsWith('botSkill.params.') ? BOT_PARAM_DEFS.find((p) => p.key === path.split('.')[2]) : undefined;
  const def = param ? { kind: param.kind, unit: param.unit } : path === 'botSkill.swayToFire' ? { kind: 'angle' as const, unit: '°' } : all.find((f) => f.key === key);
  if (!def) return String(v);
  if (def.kind === 'color') return `#${v.toString(16).padStart(6, '0')}`;
  const shown = toDisplay(def.kind, v);
  return `${Number(shown.toFixed(4))}${def.unit ? ` ${def.unit}` : ''}`;
}
