import { DEFAULT_SCORING, GameConfigSchema } from './schema';
import type { BotProfile, GameConfig, HullConfig, WeaponConfig } from './types';

export * from './types';
export * from './schema';
export * from './analytics';
export * from './diff';

const DEG = Math.PI / 180;

/** Order here = number keys 1..8 in the client. */
export const WEAPONS: Record<string, WeaponConfig> = {
  kotyhoroshko: {
    id: 'kotyhoroshko',
    name: 'Котигорошко',
    description: 'Надійний богатир: швидкий точний снаряд.',
    fire: 'projectile',
    reloadMs: 1000,
    turretTurnRate: 100 * DEG,
    range: 90,
    muzzleLength: 2.5,
    autoAimPitch: 15 * DEG,
    autoAimPitchDown: 30 * DEG,
    autoAimYaw: 3 * DEG,
    projectileSpeed: 500,
    projectileRadius: 0.22,
    onHit: [{ damage: 30 }],
    color: 0xffc040,
    sound: 'cannon',
  },
  perun: {
    id: 'perun',
    name: 'Перун',
    description: "Громовержець: снаряд вибухає і б'є по площі.",
    fire: 'projectile',
    reloadMs: 1500,
    turretTurnRate: 80 * DEG,
    range: 80,
    muzzleLength: 2.4,
    autoAimPitch: 15 * DEG,
    autoAimPitchDown: 30 * DEG,
    autoAimYaw: 3 * DEG,
    projectileSpeed: 400,
    projectileRadius: 0.32,
    aoeRadius: 4,
    aoeEdgeScale: 0.3,
    onHit: [{ damage: 40 }],
    color: 0xff7030,
    sound: 'heavy_cannon',
  },
  blud: {
    id: 'blud',
    name: 'Блуд',
    description: 'Водить манівцями: снаряд відбивається від стін до 5 разів.',
    fire: 'projectile',
    reloadMs: 650,
    turretTurnRate: 110 * DEG,
    range: 110,
    muzzleLength: 2.3,
    autoAimPitch: 15 * DEG,
    autoAimPitchDown: 30 * DEG,
    autoAimYaw: 2 * DEG,
    projectileSpeed: 44,
    projectileRadius: 0.3,
    bounces: 5,
    groundHug: 1.2,
    onHit: [{ damage: 18 }],
    color: 0xff9a20,
    sound: 'plasma',
  },
  didky: {
    id: 'didky',
    name: 'Дідьки',
    description: 'Двоє бешкетників: два стволи стріляють по черзі.',
    fire: 'projectile',
    reloadMs: 255,
    turretTurnRate: 120 * DEG,
    range: 70,
    muzzleLength: 2.3,
    autoAimPitch: 15 * DEG,
    autoAimPitchDown: 30 * DEG,
    autoAimYaw: 3 * DEG,
    projectileSpeed: 47.3,
    projectileRadius: 0.22,
    barrels: 2,
    barrelSpacing: 0.44,
    onHit: [{ damage: 9 }],
    color: 0x60d0ff,
    sound: 'twin_shot',
  },
  karachun: {
    id: 'karachun',
    name: 'Карачун',
    description: 'Дух лютої зими: морозить і сповільнює.',
    fire: 'cone',
    reloadMs: 0,
    turretTurnRate: 120 * DEG,
    range: 14,
    muzzleLength: 2.0,
    autoAimPitch: 20 * DEG,
    coneAngle: 30 * DEG,
    energyMax: 100,
    energyDrain: 25,
    energyRegen: 20,
    energyRestart: 0.25,
    onHit: [{ damage: 30 }, { slow: 0.5, ms: 800 }],
    color: 0xa8e4ff,
    sound: 'frost_loop',
  },
  mavka: {
    id: 'mavka',
    name: 'Мавка',
    description: 'Лісова душа: лікує своїх, виснажує чужих.',
    fire: 'beam',
    reloadMs: 0,
    turretTurnRate: 120 * DEG,
    range: 15,
    muzzleLength: 1.8,
    autoAimPitch: 20 * DEG,
    coneAngle: 16 * DEG,
    energyMax: 100,
    energyDrain: 20,
    energyRegen: 20,
    energyRestart: 0.25,
    onHit: [{ damage: 32 }, { heal: 40 }],
    color: 0x60ff90,
    sound: 'heal_beam_loop',
  },
  zmii: {
    id: 'zmii',
    name: 'Змій',
    description: "Вогняний подих: підпалює, і полум'я ще довго пече.",
    fire: 'cone',
    reloadMs: 0,
    turretTurnRate: 120 * DEG,
    range: 13,
    muzzleLength: 2.0,
    autoAimPitch: 20 * DEG,
    coneAngle: 30 * DEG,
    energyMax: 100,
    energyDrain: 25,
    energyRegen: 20,
    energyRestart: 0.25,
    onHit: [{ damage: 22 }, { burn: 20, max: 20, decay: 5 }],
    color: 0xff6a1a,
    sound: 'flame_loop',
  },
  vii: {
    id: 'vii',
    name: 'Вій',
    description: '«Підніміть мені повіки»: довга зарядка, погляд пронизує наскрізь.',
    fire: 'hitscan',
    reloadMs: 2667,
    turretTurnRate: 70 * DEG,
    range: 120,
    muzzleLength: 2.9,
    autoAimPitch: 12 * DEG,
    autoAimPitchDown: 30 * DEG,
    autoAimYaw: 1.5 * DEG,
    chargeMs: 855,
    pierce: true,
    pierceFalloff: 0.5,
    onHit: [{ damage: 80 }],
    color: 0x9a7bff,
    sound: 'pierce_shot',
    chargeSound: 'pierce_charge',
  },
};

export const HULLS: Record<string, HullConfig> = {
  light: {
    id: 'light',
    name: 'Легкий',
    maxHp: 140,
    maxSpeed: 12,
    reverseSpeed: 7,
    accel: 16,
    brake: 30,
    turnRate: 120 * DEG,
    length: 3.36,
    width: 2.58,
    height: 1.65,
    radius: 1.5,
  },
  medium: {
    id: 'medium',
    name: 'Середній',
    maxHp: 200,
    maxSpeed: 9,
    reverseSpeed: 5,
    accel: 12,
    brake: 24,
    turnRate: 95 * DEG,
    length: 4.0,
    width: 3.0,
    height: 2.0,
    radius: 1.75,
  },
  heavy: {
    id: 'heavy',
    name: 'Важкий',
    maxHp: 300,
    maxSpeed: 6.5,
    reverseSpeed: 4,
    accel: 8,
    brake: 18,
    turnRate: 70 * DEG,
    length: 4.72,
    width: 3.6,
    height: 2.2,
    radius: 2.1,
  },
  dummy: {
    id: 'dummy',
    name: 'Мішень',
    maxHp: 200,
    maxSpeed: 0,
    reverseSpeed: 0,
    accel: 0,
    brake: 0,
    turnRate: 0,
    length: 4.0,
    width: 3.0,
    height: 2.0,
    radius: 1.75,
    static: true,
  },
};

/** Hulls a player may pick (excludes practice dummies). */
export const PLAYABLE_HULLS = ['light', 'medium', 'heavy'] as const;

export const BOT_PROFILES: Record<string, BotProfile> = {
  easy: {
    id: 'easy',
    name: 'Легкі',
    reactionMs: 750,
    aimErrorRad: 6.5 * DEG,
    thinkHz: 5,
    retreatHpRatio: 0.15,
    aggression: 0.3,
    sightRange: 45,
    prefire: false,
  },
  normal: {
    id: 'normal',
    name: 'Звичайні',
    reactionMs: 400,
    aimErrorRad: 2.5 * DEG,
    thinkHz: 10,
    retreatHpRatio: 0.3,
    aggression: 0.5,
    sightRange: 60,
    prefire: false,
  },
  hard: {
    id: 'hard',
    name: 'Складні',
    reactionMs: 180,
    aimErrorRad: 0.8 * DEG,
    thinkHz: 10,
    retreatHpRatio: 0.35,
    aggression: 0.75,
    sightRange: 75,
    prefire: true,
  },
};

/** Difficulty order for UI pickers. */
export const BOT_DIFFICULTIES = ['easy', 'normal', 'hard'] as const;

export function createDefaultConfig(): GameConfig {
  return {
    hulls: JSON.parse(JSON.stringify(HULLS)) as typeof HULLS,
    weapons: JSON.parse(JSON.stringify(WEAPONS)) as typeof WEAPONS,
    botProfiles: JSON.parse(JSON.stringify(BOT_PROFILES)) as typeof BOT_PROFILES,
    respawnMs: 3000,
    scoring: { ...DEFAULT_SCORING },
  };
}

/**
 * Fills fields added to the schema after a config was stored (a saved
 * balance version from before `scoring` existed) with their defaults.
 */
export function withConfigDefaults(c: GameConfig): GameConfig {
  return (c as Partial<GameConfig>).scoring ? c : { ...c, scoring: { ...DEFAULT_SCORING } };
}

export type ConfigResult = { ok: true; config: GameConfig } | { ok: false; errors: string[] };

/**
 * Full validation of an untrusted balance config (admin panel, server hot
 * reload): the Zod schema plus "same ids in the same order as `reference`".
 * Ids are fixed: snapshots encode hulls / weapons by key index (NetIds), and
 * every id has a model and a garage slot in the client. Only values change.
 */
export function parseGameConfig(input: unknown, reference: GameConfig = createDefaultConfig()): ConfigResult {
  // unknown ids first: a config with old / foreign ids gets one clear message, not one per missing field
  const weapons = typeof input === 'object' && input !== null ? (input as { weapons?: unknown }).weapons : undefined;
  if (typeof weapons === 'object' && weapons !== null) {
    const want = Object.keys(reference.weapons);
    const unknown = Object.keys(weapons).filter((k) => !want.includes(k));
    if (unknown.length) {
      return { ok: false, errors: [`weapons: unknown turret ids [${unknown.join(',')}], expected [${want.join(',')}] (old ids: run the admin DB migration)`] };
    }
  }
  const r = GameConfigSchema.safeParse(input);
  if (!r.success) {
    return { ok: false, errors: r.error.issues.map((i) => `${i.path.join('.') || 'config'}: ${i.message}`) };
  }
  const errors: string[] = [];
  for (const group of ['hulls', 'weapons', 'botProfiles'] as const) {
    const want = Object.keys(reference[group]).join(',');
    const got = Object.keys(r.data[group]).join(',');
    if (want !== got) errors.push(`${group}: ids must be exactly [${want}] in this order, got [${got}]`);
  }
  return errors.length ? { ok: false, errors } : { ok: true, config: r.data };
}
