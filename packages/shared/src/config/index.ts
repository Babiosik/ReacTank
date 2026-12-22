import { buildMods, type ModSpec, type ModUnlocks } from './mods';
import { DEFAULT_DROPS } from './drops';
import { DEFAULT_PAINTS } from './paints';
import { DEFAULT_PROGRESSION } from './progression';
import { DEFAULT_CP, DEFAULT_CTF, DEFAULT_QUICK_CHAT, DEFAULT_SCORING, DEFAULT_STREAKS, GameConfigSchema } from './schema';
import type { BotSkillConfig, GameConfig, HullConfig, WeaponConfig } from './types';

export * from './types';
export * from './schema';
export * from './analytics';
export * from './diff';
export * from './progression';
export * from './mods';
export * from './paints';
export * from './drops';
export * from '../paint/patterns';

const DEG = Math.PI / 180;

type Unmodded<T> = Omit<T, 'mods'>;

/** Order here = number keys 1..8 in the client. */
const WEAPON_BASE: Record<string, Unmodded<WeaponConfig>> = {
  kotyhoroshko: {
    id: 'kotyhoroshko',
    name: 'Котигорошко',
    description: 'Надійний богатир: швидкий точний снаряд.',
    rankRequired: 1,
    price: 0,
    fire: 'projectile',
    reloadMs: 1000,
    turretTurnRate: 100 * DEG,
    range: 90,
    muzzleLength: 2.5,
    autoAimPitch: 15 * DEG,
    autoAimPitchDown: 30 * DEG,
    autoAimYaw: 3 * DEG,
    impulse: 2.5,
    recoil: 1,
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
    rankRequired: 6,
    price: 300,
    fire: 'projectile',
    reloadMs: 1500,
    turretTurnRate: 80 * DEG,
    range: 80,
    muzzleLength: 2.4,
    autoAimPitch: 15 * DEG,
    autoAimPitchDown: 30 * DEG,
    autoAimYaw: 3 * DEG,
    impulse: 5,
    recoil: 2,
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
    rankRequired: 2,
    price: 100,
    fire: 'projectile',
    reloadMs: 650,
    turretTurnRate: 110 * DEG,
    range: 110,
    muzzleLength: 2.3,
    autoAimPitch: 15 * DEG,
    autoAimPitchDown: 30 * DEG,
    autoAimYaw: 2 * DEG,
    impulse: 1,
    recoil: 0.3,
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
    rankRequired: 4,
    price: 200,
    fire: 'projectile',
    reloadMs: 255,
    turretTurnRate: 120 * DEG,
    range: 70,
    muzzleLength: 2.3,
    autoAimPitch: 15 * DEG,
    autoAimPitchDown: 30 * DEG,
    autoAimYaw: 3 * DEG,
    impulse: 0.4,
    recoil: 0.15,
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
    rankRequired: 8,
    price: 450,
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
    rankRequired: 5,
    price: 250,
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
    rankRequired: 10,
    price: 550,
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
    rankRequired: 12,
    price: 650,
    fire: 'hitscan',
    reloadMs: 2667,
    turretTurnRate: 70 * DEG,
    range: 120,
    muzzleLength: 2.9,
    autoAimPitch: 12 * DEG,
    autoAimPitchDown: 30 * DEG,
    autoAimYaw: 1.5 * DEG,
    impulse: 6,
    recoil: 3,
    chargeMs: 855,
    pierce: true,
    pierceFalloff: 0.5,
    onHit: [{ damage: 80 }],
    color: 0x9a7bff,
    sound: 'pierce_shot',
    chargeSound: 'pierce_charge',
  },
};

/**
 * Built-in modifications: per-level change of the key stats (+8..12% per
 * level, linear, so M3 is about +30%: noticeable, not a "kills everything").
 * Stored as absolute values (buildMods); the admin edits the numbers.
 */
const WEAPON_MODS: Record<string, ModSpec> = {
  kotyhoroshko: { damage: 0.1, reloadMs: -0.06, turretTurnRate: 0.04 },
  perun: { damage: 0.1, aoeRadius: 0.05, turretTurnRate: 0.04 },
  blud: { damage: 0.1, projectileSpeed: 0.05, turretTurnRate: 0.04 },
  didky: { damage: 0.1, reloadMs: -0.04, turretTurnRate: 0.04 },
  karachun: { damage: 0.1, range: 0.04, energyMax: 0.05 },
  mavka: { damage: 0.08, heal: 0.1, range: 0.04 },
  zmii: { damage: 0.08, burn: 0.1, range: 0.04 },
  vii: { damage: 0.1, chargeMs: -0.06, turretTurnRate: 0.04 },
};

const HULL_MODS: Record<string, ModSpec> = {
  pereleshnyk: { maxHp: 0.1, maxSpeed: 0.04, accel: 0.05, turnRate: 0.03 },
  vovkulaka: { maxHp: 0.1, maxSpeed: 0.04, accel: 0.05, turnRate: 0.03 },
  kharakternyk: { maxHp: 0.1, maxSpeed: 0.04, accel: 0.05, turnRate: 0.03 },
  chumak: { maxHp: 0.1, maxSpeed: 0.04, accel: 0.05, turnRate: 0.03, mass: 0.03 },
  velet: { maxHp: 0.1, maxSpeed: 0.04, accel: 0.05, turnRate: 0.03, mass: 0.03 },
  tur: { maxHp: 0.1, maxSpeed: 0.05, accel: 0.06, turnRate: 0.04, mass: 0.03 },
  otaman: { maxHp: 0.1, maxSpeed: 0.04, accel: 0.05, turnRate: 0.03, mass: 0.03 },
};

/**
 * When M1..M3 open (ranks are 1-based: rank 1 = Новобранець) and what they
 * cost (stage 12a): items open by rank 12, modifications staggered (earlier
 * items get theirs earlier): M1 at ranks 8-14, M2 at 13-19, M3 at 18-25, so
 * everything is open by rank 25. M1 ~380-730, M2 ~1000-1490, M3 ~2250-3230
 * crystals: buying everything takes ~10 h of play past the hetman.
 */
const MOD_ORDER = [
  'kotyhoroshko', 'kharakternyk', 'blud', 'vovkulaka', 'didky', 'mavka', 'chumak', 'perun', 'velet',
  'karachun', 'pereleshnyk', 'zmii', 'otaman', 'tur', 'vii',
] as const;
const M1_RANKS = [8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13, 14, 14, 14];
const M2_RANKS = [13, 13, 14, 14, 15, 15, 16, 16, 17, 17, 18, 18, 19, 19, 19];
const M3_RANKS = [18, 18, 19, 19, 20, 20, 21, 21, 22, 22, 23, 23, 24, 24, 25];

/** M1 never opens before the item itself (Вій: rank 12). */
function modUnlocks(id: string, itemRank: number): ModUnlocks {
  const i = Math.max(0, MOD_ORDER.indexOf(id as (typeof MOD_ORDER)[number]));
  return { ranks: [Math.max(itemRank, M1_RANKS[i]!), M2_RANKS[i]!, M3_RANKS[i]!], prices: [375 + 25 * i, 1000 + 35 * i, 2250 + 70 * i] };
}

function withMods<T extends { rankRequired: number; price: number }>(items: Record<string, T>, specs: Record<string, ModSpec>) {
  const out: Record<string, T & { mods: never[] }> = {};
  for (const [id, item] of Object.entries(items)) {
    const spec = specs[id];
    out[id] = { ...item, mods: (spec ? buildMods(item as never, spec, modUnlocks(id, item.rankRequired)) : []) as never[] };
  }
  return out;
}

export const WEAPONS: Record<string, WeaponConfig> = withMods(WEAPON_BASE, WEAPON_MODS) as Record<string, WeaponConfig>;

const HULL_BASE: Record<string, Unmodded<HullConfig>> = {
  pereleshnyk: {
    id: 'pereleshnyk',
    name: 'Перелесник',
    rankRequired: 9,
    price: 500,
    maxHp: 120,
    maxSpeed: 13.5,
    reverseSpeed: 8,
    accel: 19,
    brake: 34,
    turnRate: 135 * DEG,
    length: 3.1,
    width: 2.4,
    height: 1.35,
    turretMountX: -0.15,
    turretMountHeight: 0.9,
    radius: 1.35,
    mass: 0.55,
    grip: 33,
    turnAccel: 1350 * DEG,
    suspensionStiffness: 125,
    suspensionDamping: 11,
  },
  vovkulaka: {
    id: 'vovkulaka',
    name: 'Вовкулака',
    rankRequired: 3,
    price: 150,
    maxHp: 140,
    maxSpeed: 12,
    reverseSpeed: 7,
    accel: 16,
    brake: 30,
    turnRate: 120 * DEG,
    length: 3.36,
    width: 2.58,
    height: 1.65,
    turretMountX: 0,
    turretMountHeight: 1.0725,
    radius: 1.5,
    mass: 0.7,
    grip: 32,
    turnAccel: 1200 * DEG,
    suspensionStiffness: 110,
    suspensionDamping: 11,
  },
  kharakternyk: {
    id: 'kharakternyk',
    name: 'Характерник',
    rankRequired: 1,
    price: 0,
    maxHp: 200,
    maxSpeed: 9,
    reverseSpeed: 5,
    accel: 12,
    brake: 24,
    turnRate: 95 * DEG,
    length: 4.0,
    width: 3.0,
    height: 2.0,
    turretMountX: 0,
    turretMountHeight: 1.3,
    radius: 1.75,
    mass: 1,
    grip: 30,
    turnAccel: 950 * DEG,
    suspensionStiffness: 90,
    suspensionDamping: 11,
  },
  chumak: {
    id: 'chumak',
    name: 'Чумак',
    rankRequired: 5,
    price: 250,
    maxHp: 240,
    maxSpeed: 8,
    reverseSpeed: 4.6,
    accel: 10.5,
    brake: 22,
    turnRate: 85 * DEG,
    length: 4.3,
    width: 3.4,
    height: 1.8,
    turretMountX: 0.1,
    turretMountHeight: 1.17,
    radius: 1.95,
    mass: 1.2,
    grip: 29,
    turnAccel: 850 * DEG,
    suspensionStiffness: 82,
    suspensionDamping: 11,
  },
  velet: {
    id: 'velet',
    name: 'Велет',
    rankRequired: 7,
    price: 380,
    maxHp: 300,
    maxSpeed: 6.5,
    reverseSpeed: 4,
    accel: 8,
    brake: 18,
    turnRate: 70 * DEG,
    length: 4.72,
    width: 3.6,
    height: 2.2,
    turretMountX: 0,
    turretMountHeight: 1.43,
    radius: 2.1,
    mass: 1.5,
    grip: 28,
    turnAccel: 700 * DEG,
    suspensionStiffness: 75,
    suspensionDamping: 11,
  },
  tur: {
    id: 'tur',
    name: 'Тур',
    rankRequired: 11,
    price: 620,
    maxHp: 380,
    maxSpeed: 5.2,
    reverseSpeed: 3.2,
    accel: 6,
    brake: 15,
    turnRate: 55 * DEG,
    length: 5.2,
    width: 3.9,
    height: 2.35,
    turretMountX: -0.2,
    turretMountHeight: 1.53,
    radius: 2.3,
    mass: 1.9,
    grip: 27,
    turnAccel: 550 * DEG,
    suspensionStiffness: 65,
    suspensionDamping: 11,
  },
  otaman: {
    id: 'otaman',
    name: 'Отаман',
    rankRequired: 10,
    price: 550,
    maxHp: 280,
    maxSpeed: 7.5,
    reverseSpeed: 4.5,
    accel: 9,
    brake: 20,
    turnRate: 75 * DEG,
    length: 4.6,
    width: 3.2,
    height: 2.6,
    turretMountX: -1.1,
    turretMountHeight: 1.9,
    radius: 2.0,
    mass: 1.4,
    grip: 28,
    turnAccel: 750 * DEG,
    suspensionStiffness: 70,
    suspensionDamping: 11,
  },
  dummy: {
    id: 'dummy',
    name: 'Мішень',
    rankRequired: 1,
    price: 0,
    maxHp: 200,
    maxSpeed: 0,
    reverseSpeed: 0,
    accel: 0,
    brake: 0,
    turnRate: 0,
    length: 4.0,
    width: 3.0,
    height: 2.0,
    turretMountX: 0,
    turretMountHeight: 1.3,
    radius: 1.75,
    static: true,
  },
};

export const HULLS: Record<string, HullConfig> = withMods(HULL_BASE, HULL_MODS) as Record<string, HullConfig>;

/** Hulls a player may pick (excludes practice dummies). */
/** Light to heavy (Отаман last: high and slow-ish, off the line). */
export const PLAYABLE_HULLS = ['pereleshnyk', 'vovkulaka', 'kharakternyk', 'chumak', 'velet', 'tur', 'otaman'] as const;

/**
 * Bot skill by rank (stage 15a, see bots/skill.ts). Features open in the
 * order of BOT_FEATURES; most come after the first third of the ranks, which
 * players pass quickly. resetFraction is tuned with `pnpm bench:bots`.
 */
export const DEFAULT_BOT_SKILL: BotSkillConfig = {
  params: {
    reactionMs: { novice: 1500, expert: 150 },
    aimErrorRad: { novice: 30 * DEG, expert: 0.6 * DEG },
    turretSpeed: { novice: 0.3, expert: 1 },
    sightRange: { novice: 45, expert: 80 },
    memoryMs: { novice: 1500, expert: 8000 },
    thinkHz: { novice: 2.5, expert: 12 },
    cornerCut: { novice: 0.9, expert: 0 },
  },
  features: {
    tracking: 4,
    distance: 8,
    ramming: 11,
    retreat: 13,
    buffs: 15,
    lead: 17,
    support: 19,
    targeting: 21,
    grouping: 23,
    dodge: 25,
    cover: 27,
    charge: 29,
    flank: 31,
    ctfRecover: 3,
    ctfDefend: 6,
    ctfIntercept: 10,
    ctfEscort: 16,
    ctfRoute: 20,
    cpValue: 4,
    cpRetake: 8,
    cpDefend: 12,
    cpSpread: 16,
    cpCover: 22,
  },
  resetFraction: 0.2,
  retreatHp: { cautious: 0.45, reckless: 0.12 },
  swayToFire: 3 * DEG,
};

export function createDefaultConfig(): GameConfig {
  return {
    hulls: JSON.parse(JSON.stringify(HULLS)) as typeof HULLS,
    weapons: JSON.parse(JSON.stringify(WEAPONS)) as typeof WEAPONS,
    botSkill: JSON.parse(JSON.stringify(DEFAULT_BOT_SKILL)) as BotSkillConfig,
    respawnMs: 3000,
    spawnProtectionMs: 2000,
    fallCreditMs: 3000,
    scoring: { ...DEFAULT_SCORING },
    streaks: JSON.parse(JSON.stringify(DEFAULT_STREAKS)) as typeof DEFAULT_STREAKS,
    quickChat: JSON.parse(JSON.stringify(DEFAULT_QUICK_CHAT)) as typeof DEFAULT_QUICK_CHAT,
    progression: JSON.parse(JSON.stringify(DEFAULT_PROGRESSION)) as typeof DEFAULT_PROGRESSION,
    paints: JSON.parse(JSON.stringify(DEFAULT_PAINTS)) as typeof DEFAULT_PAINTS,
    drops: JSON.parse(JSON.stringify(DEFAULT_DROPS)) as typeof DEFAULT_DROPS,
    ctf: { ...DEFAULT_CTF },
    cp: { ...DEFAULT_CP },
  };
}

/** Per-item fields added after balance versions were first stored (taken from the built-in item with the same id). */
const ITEM_DEFAULTS = { hulls: ['rankRequired', 'price', 'mods', 'turretMountX', 'turretMountHeight'], weapons: ['rankRequired', 'price', 'mods'] } as const;

/**
 * Fills fields added to the schema after a config was stored (a balance
 * version saved before `scoring` / `progression` / item prices existed)
 * from the built-in config. Never overwrites a present value; leaves
 * anything that isn't a plain object alone (the schema reports it).
 */
export function fillConfigDefaults(input: unknown, reference: GameConfig = createDefaultConfig()): unknown {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return input;
  const c = { ...(input as Record<string, unknown>) };
  c.scoring ??= { ...reference.scoring };
  c.ctf ??= { ...reference.ctf };
  c.cp ??= { ...reference.cp };
  c.progression ??= JSON.parse(JSON.stringify(reference.progression));
  // the stage 9b "battle level" (rankFactor / rankBonus / spread / modSlack) gave way to bot ranks around the creator's
  if (typeof c.progression === 'object' && c.progression !== null) {
    const p = c.progression as Record<string, unknown>;
    const g = p.botGear as Record<string, unknown> | undefined;
    if (g && typeof g === 'object' && !('rankSpread' in g)) c.progression = { ...p, botGear: { ...reference.progression.botGear } };
    // stage 12a rank rewards: a stored ladder without them takes the built-in reward of the same rank number
    const ranks = (c.progression as Record<string, unknown>).ranks;
    if (Array.isArray(ranks) && ranks.some((r) => typeof r === 'object' && r !== null && !('crystals' in r))) {
      const filled = ranks.map((r, i) =>
        typeof r === 'object' && r !== null && !('crystals' in r) ? { ...(r as object), crystals: i === 0 ? 0 : (reference.progression.ranks[i]?.crystals ?? 0) } : r,
      );
      c.progression = { ...(c.progression as object), ranks: filled };
    }
  }
  // stage 12b supply drops: missing in older versions -> the built-in ones
  c.drops ??= JSON.parse(JSON.stringify(reference.drops));
  // stage 12c buff drops join a stored 12b list in reference order; a stored list still on the 12b
  // built-in timing (one crystal every 25 s) takes the new regular timing so crystals keep their pace
  const drops = c.drops as Record<string, unknown>;
  if (typeof drops === 'object' && drops !== null && typeof drops.types === 'object' && drops.types !== null) {
    const have = drops.types as Record<string, unknown>;
    if (Object.keys(reference.drops.types).some((k) => !(k in have))) {
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(reference.drops.types)) out[key] = have[key] ?? JSON.parse(JSON.stringify(reference.drops.types[key]));
      for (const key of Object.keys(have)) if (!(key in out)) out[key] = have[key];
      const crystal = have.crystal as Record<string, unknown> | undefined;
      const old12b = drops.intervalMs === 25_000 && drops.maxActive === 4 && crystal?.weight === 1;
      c.drops = {
        ...drops,
        ...(old12b ? { intervalMs: reference.drops.intervalMs, maxActive: reference.drops.maxActive } : {}),
        types: old12b && crystal ? { ...out, crystal: { ...crystal, weight: reference.drops.types.crystal!.weight } } : out,
      };
    }
  }
  c.paints ??=JSON.parse(JSON.stringify(reference.paints));
  // paints added later (stage 11) join a stored list in reference order; unknown ids stay for the schema to report
  if (typeof c.paints === 'object' && c.paints !== null && !Array.isArray(c.paints)) {
    const have = c.paints as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(reference.paints)) out[key] = have[key] ?? JSON.parse(JSON.stringify(reference.paints[key]));
    for (const key of Object.keys(have)) if (!(key in out)) out[key] = have[key];
    c.paints = out;
  }
  // stage 15a: bot skill comes from each bot's rank; the easy / normal / hard profiles are gone
  if (c.botSkill === undefined) c.botSkill = JSON.parse(JSON.stringify(reference.botSkill));
  // features added later (stage 16a mode features) take the built-in unlock rank
  const bs = c.botSkill as Record<string, unknown> | null;
  if (bs && typeof bs === 'object' && typeof bs.features === 'object' && bs.features !== null) {
    const have = bs.features as Record<string, unknown>;
    if (Object.keys(reference.botSkill.features).some((k) => !(k in have))) c.botSkill = { ...bs, features: { ...reference.botSkill.features, ...have } };
  }
  delete c.botProfiles;
  for (const group of ['hulls', 'weapons'] as const) {
    const items = c[group];
    if (typeof items !== 'object' || items === null) continue;
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(items)) {
      const ref = reference[group][key] as unknown as Record<string, unknown> | undefined;
      if (typeof v !== 'object' || v === null || !ref) {
        out[key] = v;
        continue;
      }
      const item = { ...(v as Record<string, unknown>) };
      for (const f of ITEM_DEFAULTS[group]) if (item[f] === undefined) item[f] = JSON.parse(JSON.stringify(ref[f] ?? null));
      out[key] = item;
    }
    c[group] = out;
  }
  return c;
}

/** Stored config (trusted shape) with fields added later filled in: see fillConfigDefaults. */
export function withConfigDefaults(c: GameConfig): GameConfig {
  return fillConfigDefaults(c) as GameConfig;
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
  for (const [group, what] of [['weapons', 'turret'], ['hulls', 'hull']] as const) {
    const items = typeof input === 'object' && input !== null ? (input as Record<string, unknown>)[group] : undefined;
    if (typeof items !== 'object' || items === null) continue;
    const want = Object.keys(reference[group]);
    const unknown = Object.keys(items).filter((k) => !want.includes(k));
    if (unknown.length) {
      return { ok: false, errors: [`${group}: unknown ${what} ids [${unknown.join(',')}], expected [${want.join(',')}] (old ids: run the admin DB migration)`] };
    }
  }
  const r = GameConfigSchema.safeParse(fillConfigDefaults(input, reference));
  if (!r.success) {
    return { ok: false, errors: r.error.issues.map((i) => `${i.path.join('.') || 'config'}: ${i.message}`) };
  }
  const errors: string[] = [];
  for (const group of ['hulls', 'weapons', 'paints'] as const) {
    const want = Object.keys(reference[group]).join(',');
    const got = Object.keys(r.data[group]).join(',');
    if (want !== got) errors.push(`${group}: ids must be exactly [${want}] in this order, got [${got}]`);
  }
  const wantDrops = Object.keys(reference.drops.types).join(',');
  const gotDrops = Object.keys(r.data.drops.types).join(',');
  if (wantDrops !== gotDrops) errors.push(`drops.types: ids must be exactly [${wantDrops}] in this order, got [${gotDrops}]`);
  return errors.length ? { ok: false, errors } : { ok: true, config: r.data };
}

/**
 * The built-in economy on top of a config (admin Economy tab, stage 12a):
 * round reward rates, rank rewards (by rank number), unlock ranks and prices
 * of items, modifications and paints come from `reference`; the rank ladder
 * itself (names, XP thresholds, icons), stats and everything else stay.
 */
export function withBuiltInEconomy(c: GameConfig, reference: GameConfig = createDefaultConfig()): GameConfig {
  const rp = reference.progression;
  const unlock = <T extends { rankRequired: number; price: number }>(item: T, ref: { rankRequired: number; price: number } | undefined): T =>
    ref ? { ...item, rankRequired: ref.rankRequired, price: ref.price } : item;
  const items = <T extends { rankRequired: number; price: number; mods: readonly { rankRequired: number; price: number }[] }>(
    own: Record<string, T>,
    ref: Record<string, T>,
  ): Record<string, T> =>
    Object.fromEntries(
      Object.entries(own).map(([id, it]) => {
        const r = ref[id];
        const out = unlock(it, r);
        return [id, { ...out, mods: it.mods.map((m, i) => unlock(m, r?.mods[i])) }];
      }),
    );
  return {
    ...c,
    progression: {
      ...c.progression,
      xpPerScore: rp.xpPerScore,
      winXp: rp.winXp,
      drawXp: rp.drawXp,
      baseCrystals: rp.baseCrystals,
      crystalsPerScore: rp.crystalsPerScore,
      winCrystals: rp.winCrystals,
      drawCrystals: rp.drawCrystals,
      ranks: c.progression.ranks.map((r, i) => ({ ...r, crystals: i === 0 ? 0 : (rp.ranks[i]?.crystals ?? r.crystals) })),
    },
    weapons: items(c.weapons, reference.weapons),
    hulls: items(c.hulls, reference.hulls),
    paints: Object.fromEntries(Object.entries(c.paints).map(([id, p]) => [id, unlock(p, reference.paints[id])])),
  };
}
