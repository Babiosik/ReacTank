import { z } from 'zod';
import { SOUND_IDS, soundDef } from '../audio/sounds';
import { PAINT_PATTERNS } from '../paint/patterns';
import { isTimeZone } from '../progression/firstwin';
import { RANK_ICONS } from '../progression/icons';
import { resolveItem } from './mods';

/**
 * Zod schemas of the balance data: the single source of truth. The config
 * types (WeaponConfig, HullConfig, GameConfig) are inferred from
 * them, so the admin panel, the server's hot reload and the simulation can
 * never disagree about the shape. Bounds are sanity limits (a typo like
 * `reloadMs: 0` on a cannon or 50 bounces is rejected), not balance advice.
 */

const TAU = Math.PI * 2;
const MAX_ID = 32;

const id = z
  .string()
  .min(1)
  .max(MAX_ID)
  .regex(/^[a-z][a-z0-9_-]*$/, 'lowercase id');
const name = z.string().trim().min(1).max(32);
const ms = (max: number) => z.number().int().min(0).max(max);
const num = (min: number, max: number) => z.number().min(min).max(max);
const positive = (max: number) => z.number().positive().max(max);
/** Radians, 0..max. */
const angle = (max: number) => z.number().min(0).max(max);

/** Rank count limit (ranks are 1-based everywhere a player sees them). */
export const MAX_RANKS = 32;
const rankNo = z.number().int().min(1).max(MAX_RANKS);

export const SoundIdSchema = z.enum(SOUND_IDS);

export const FIRE_KINDS = ['hitscan', 'projectile', 'cone', 'beam'] as const;
export const FireKindSchema = z.enum(FIRE_KINDS);

/**
 * Amounts are per hit for discrete weapons (projectile, hitscan) and
 * PER SECOND of contact for continuous ones (cone, beam).
 */
export const OnHitEffectSchema = z.union([
  z.object({ damage: num(0, 10_000) }).strict(),
  /** Heals allies (never the shooter). */
  z.object({ heal: num(0, 10_000) }).strict(),
  /** Multiplies target speed/turn rates by `slow` (0..1) for `ms`. Extinguishes burning. */
  z.object({ slow: num(0, 1), ms: ms(60_000) }).strict(),
  /**
   * Sets the target on fire: adds `burn` damage-per-second of afterburn
   * (capped at `max`), which then decays by `decay` DPS each second.
   * Burning deals damage on its own until it fades. Thaws slow.
   */
  z.object({ burn: num(0, 1000), max: num(0, 1000), decay: num(0, 1000) }).strict(),
]);

const WeaponFields = z
  .object({
    id,
    name,
    /** One line under the name in the garage. */
    description: z.string().trim().max(120),
    /** Unlock: the rank (1-based) a player needs to buy it. */
    rankRequired: rankNo,
    /** Unlock: price in crystals (0 = free once the rank is reached; rank 1 + 0 = starter kit). */
    price: z.number().int().min(0).max(1_000_000),
    fire: FireKindSchema,
    /** Time between shots (discrete weapons). */
    reloadMs: ms(60_000),
    /** Turret rotation speed, rad/s. Turret = weapon. */
    turretTurnRate: positive(4 * Math.PI),
    /** Max reach of a shot / cone / beam, meters. */
    range: positive(300),
    /** Distance from turret pivot to the muzzle, meters (must match the model). */
    muzzleLength: num(0, 10),

    // projectile
    projectileSpeed: positive(2000).optional(),
    projectileRadius: positive(3).optional(),

    /** Hitscan: delay between trigger and the shot; the shot cannot be cancelled. */
    chargeMs: ms(10_000).optional(),
    /** Hitscan passes through enemies; each next one gets `pierceFalloff` x the effect. */
    pierce: z.boolean().optional(),
    pierceFalloff: num(0, 1).optional(),

    /** Multi-barrel: fired alternately. */
    barrels: z.number().int().min(1).max(8).optional(),
    /** Lateral distance between outer barrels, meters. */
    barrelSpacing: num(0, 4).optional(),
    /** Blud: wall bounces before the shell dies. */
    bounces: z.number().int().min(0).max(10).optional(),
    /**
     * Terrain-hugging shells: unless auto-aim locked onto a target, the shell
     * flies this many meters above the ground: it climbs ramps, drops off
     * ledges and reflects off vertical faces (walls, cliffs higher than
     * CLIMB_HEIGHT). After a bounce it always hugs. Meant for `bounces > 0`.
     */
    groundHug: num(0, 10).optional(),
    /** Explosion radius, meters. */
    aoeRadius: num(0, 30).optional(),
    /** Effect multiplier at the edge of the AOE (1 = no falloff). */
    aoeEdgeScale: num(0, 1).optional(),

    /**
     * Vertical auto-aim, radians: the shot pitches UP by at most this much
     * toward an enemy under the crosshair (e.g. at a tank on a plateau), and down
     * by this much unless `autoAimPitchDown` says otherwise. Cone and beam
     * weapons accept targets within max(this, coneAngle / 2) vertically.
     */
    autoAimPitch: angle(Math.PI / 2).optional(),
    /** Max downward auto-aim pitch, radians (default: autoAimPitch). Shooting off a plateau needs more. */
    autoAimPitchDown: angle(Math.PI / 2).optional(),
    /**
     * Horizontal auto-aim, radians (discrete weapons): if an enemy's center is
     * within this angle of the turret and reachable with nothing in the way, the
     * shot goes to its center instead. Smallest angular offset wins, then the
     * nearest. The turret itself does not move.
     */
    autoAimYaw: angle(Math.PI / 4).optional(),

    /**
     * Push given to a tank hit by this weapon, m/s for a hull of mass 1
     * (velocity change = impulse / mass), away from the shooter; explosions
     * push away from the blast center and fade like `aoeEdgeScale`. Default 0.
     * Continuous weapons: per second of contact.
     */
    impulse: num(0, 30).optional(),
    /** Push given to the shooter, backwards along the barrel, per shot (m/s at mass 1). Default 0. */
    recoil: num(0, 30).optional(),

    /** Cone: full opening angle. Beam: lock-on angle. Radians. */
    coneAngle: z.number().positive().max(Math.PI).optional(),

    // continuous weapons (cone/beam) spend energy instead of reloading
    energyMax: positive(1000).optional(),
    /** Energy per second while firing. */
    energyDrain: num(0, 1000).optional(),
    /** Energy per second while not firing. */
    energyRegen: num(0, 1000).optional(),
    /** After running dry, firing resumes only at this fraction of energyMax. */
    energyRestart: num(0, 1).optional(),

    onHit: z.array(OnHitEffectSchema).min(1).max(8),
    /** Render hint: projectile/tracer/particle color (0xRRGGBB). */
    color: z.number().int().min(0).max(0xffffff),
    /** Sound registry id: the shot (discrete) or the stream loop (cone / beam). */
    sound: SoundIdSchema,
    /** Charged weapons: looping hum while charging (pitch rises). */
    chargeSound: SoundIdSchema.optional(),
  })
  .strict();

/** Modification levels per item (M1..M3; M0 = the base values). */
export const MAX_MOD = 3;

/** Weapon fields a modification level may set (absolute values). */
export const WEAPON_MOD_FIELDS = [
  'reloadMs', 'turretTurnRate', 'range', 'projectileSpeed', 'chargeMs', 'pierceFalloff', 'aoeRadius', 'aoeEdgeScale',
  'autoAimYaw', 'impulse', 'recoil', 'coneAngle', 'energyMax', 'energyDrain', 'energyRegen', 'onHit',
] as const;

/** Hull fields a modification level may set (absolute values). */
export const HULL_MOD_FIELDS = [
  'maxHp', 'maxSpeed', 'reverseSpeed', 'accel', 'brake', 'turnRate', 'mass', 'grip', 'turnAccel', 'suspensionStiffness', 'suspensionDamping',
] as const;

const pickMask = <K extends string>(keys: readonly K[]) => Object.fromEntries(keys.map((k) => [k, true])) as { [P in K]: true };

/**
 * One modification level: unlock (rank + price, bought in order M1 -> M2 -> M3)
 * and the NEW absolute values of some fields. Levels stack: M2 = base + M1.set + M2.set.
 */
const modLevel = <T extends z.ZodType>(set: T) =>
  z
    .object({
      rankRequired: rankNo,
      price: z.number().int().min(0).max(1_000_000),
      set,
    })
    .strict();

export const WeaponModSchema = modLevel(WeaponFields.pick(pickMask(WEAPON_MOD_FIELDS)).partial().strict());

const WeaponShape = WeaponFields.extend({
  /** M1..M3 (empty = no modifications). Resolved once per config (resolveConfig), never per tick. */
  mods: z.array(WeaponModSchema).max(MAX_MOD),
}).strict();

/** Sounds for balance versions saved before weapons had them, by fire kind. */
const LEGACY_SOUND = { hitscan: 'pierce_shot', projectile: 'cannon', cone: 'flame_loop', beam: 'heal_beam_loop' } as const;

function withLegacySound(v: unknown): unknown {
  if (typeof v !== 'object' || v === null || 'sound' in v) return v;
  const w = v as { fire?: string; chargeMs?: number };
  const sound = LEGACY_SOUND[w.fire as keyof typeof LEGACY_SOUND];
  if (!sound) return v;
  return { ...w, sound, ...(w.chargeMs ? { chargeSound: 'pierce_charge' } : {}) };
}

const WeaponChecked = WeaponShape.superRefine((w, ctx) => {
  const need = (key: keyof typeof w, why: string) => {
    if (w[key] === undefined) ctx.addIssue({ code: 'custom', path: [key], message: `required for ${why}` });
  };
  if (w.fire === 'projectile') {
    need('projectileSpeed', 'projectile weapons');
    need('projectileRadius', 'projectile weapons');
  }
  if (w.fire === 'cone' || w.fire === 'beam') {
    need('coneAngle', `${w.fire} weapons`);
    need('energyMax', `${w.fire} weapons`);
  } else if (w.reloadMs < 50) {
    ctx.addIssue({ code: 'custom', path: ['reloadMs'], message: 'discrete weapons need reloadMs >= 50' });
  }
  if ((w.barrels ?? 1) > 1) need('barrelSpacing', 'multi-barrel weapons');
  const continuous = w.fire === 'cone' || w.fire === 'beam';
  if (!!soundDef(w.sound)?.loop !== continuous) {
    ctx.addIssue({ code: 'custom', path: ['sound'], message: continuous ? 'stream weapons need a looping sound' : 'shots need a one-shot sound' });
  }
  if ((w.chargeMs ?? 0) > 0 && !w.chargeSound) need('chargeSound', 'charged weapons');
  if (w.chargeSound && !soundDef(w.chargeSound)?.loop) {
    ctx.addIssue({ code: 'custom', path: ['chargeSound'], message: 'charge sound must loop' });
  }
});

export const WeaponConfigSchema = z.preprocess(withLegacySound, WeaponChecked);

const HullFields = z
  .object({
    id,
    name,
    /** Unlock: the rank (1-based) a player needs to buy it. */
    rankRequired: rankNo,
    /** Unlock: price in crystals (0 = free once the rank is reached; rank 1 + 0 = starter kit). */
    price: z.number().int().min(0).max(1_000_000),
    maxHp: z.number().int().min(1).max(100_000),
    /** m/s */
    maxSpeed: num(0, 100),
    reverseSpeed: num(0, 100),
    /** m/s^2 */
    accel: num(0, 500),
    brake: num(0, 500),
    /** rad/s */
    turnRate: angle(TAU),
    /** Collision box (OBB) along the hull's heading, meters. Also the hit box. */
    length: positive(20),
    width: positive(20),
    /** Hit box height (hull + turret), meters. */
    height: positive(10),
    /** Turret pivot along the hull from its center, meters (+ = forward). Shots, sight and the model use it. */
    turretMountX: num(-10, 10),
    /** Turret pivot height above the hull's ground point, meters (must match the model). */
    turretMountHeight: positive(10),
    /** Approximate body radius for soft checks (cone edges, AOE falloff, bots). */
    radius: positive(10),
    /** Relative mass (medium = 1): pushes and suspension sway divide by it. Default 1. */
    mass: num(0.2, 10).optional(),
    /** Track grip: how fast sideways sliding (after a push) dies out, m/s^2. Default 16. */
    grip: num(1, 500).optional(),
    /** Turn acceleration / braking, rad/s^2 (inertia of turning). Default turnRate * 10. */
    turnAccel: num(0.1, 200).optional(),
    /** Suspension spring (sway back to level), 1/s^2. Default 90. */
    suspensionStiffness: num(1, 2000).optional(),
    /** Suspension damping, 1/s. Default 11. */
    suspensionDamping: num(0, 200).optional(),
    /** Static bodies never move and are not pushed (practice dummies). */
    static: z.boolean().optional(),
  })
  .strict();

export const HullModSchema = modLevel(HullFields.pick(pickMask(HULL_MOD_FIELDS)).partial().strict());

export const HullConfigSchema = HullFields.extend({
  /** M1..M3 (empty = no modifications, e.g. practice dummies). */
  mods: z.array(HullModSchema).max(MAX_MOD),
}).strict();

/**
 * Bot skill (stage 15a): how well a bot plays comes from ITS rank, never
 * from a battle setting. Pure data (admin Bots page); resolved per bot by
 * bots/skill.ts (resolveBotSkill). Bot behavior never depends on a turret
 * id: preferred distance, leading and firing rules come from WeaponConfig.
 */
const skillRange = (min: number, max: number) =>
  z.object({ /** At rank 1. */ novice: num(min, max), /** At the top rank. */ expert: num(min, max) }).strict();

/** Continuous skill parameters, in the order the admin shows them. */
export const BOT_SKILL_PARAMS = ['reactionMs', 'aimErrorRad', 'turretSpeed', 'sightRange', 'memoryMs', 'thinkHz', 'cornerCut'] as const;
export type BotSkillParam = (typeof BOT_SKILL_PARAMS)[number];

/** Behavior features in unlock order (base = rank 1, always on). Ids are fixed. */
export const BOT_FEATURES = [
  'tracking', // keeps a target that left sight, chases its last-seen spot, pre-aims there
  'distance', // fights at the distance its weapon likes, circles / backs off
  'ramming', // pushes a target off a ledge / into the void: weapon push or hull ram
  'retreat', // backs off at low HP (threshold from aggression)
  'buffs', // picks up buff / medkit boxes nearby (never crystals)
  'lead', // leads moving targets, waits for the barrel to stop swaying
  'support', // heal weapons heal allies, answer "heal me"
  'targeting', // finishes weak enemies, focuses the allies' target
  'grouping', // keeps near allies, a blast radius apart
  'dodge', // sidesteps slow shells
  'cover', // hides while reloading, peeks out to shoot
  'charge', // charges a shot only when it will land (from cover with `cover`) + pre-fires corners
  'flank', // high ground and flanks
  // capture the flag (stage 16a): only count (sawtooth, unlock list) in battles of that mode
  'ctfRecover', // races to its own dropped flag to return it
  'ctfDefend', // defenders guard the own base instead of roaming
  'ctfIntercept', // the enemy flag carrier is the top target, cut off on its way home
  'ctfEscort', // attackers ride along with the own flag carrier
  'ctfRoute', // the carrier takes a way home away from the enemies
  // control points (stage 16b): only in battles of that mode
  'cpValue', // picks the point worth most: neutral / weakly held, not just the nearest
  'cpRetake', // rushes back to an own point the enemy is taking
  'cpDefend', // defenders (cautious bots) guard the own points
  'cpSpread', // spreads over the points instead of all going to one
  'cpCover', // holds the circle from a spot with cover next to it
] as const;
export type BotFeature = (typeof BOT_FEATURES)[number];

/** Mode a feature belongs to (absent = every mode): mode features open only in battles of their mode. */
export const BOT_FEATURE_MODE: Partial<Record<BotFeature, string>> = {
  ctfRecover: 'ctf',
  ctfDefend: 'ctf',
  ctfIntercept: 'ctf',
  ctfEscort: 'ctf',
  ctfRoute: 'ctf',
  cpValue: 'cp',
  cpRetake: 'cp',
  cpDefend: 'cp',
  cpSpread: 'cp',
  cpCover: 'cp',
};

export const BotSkillSchema = z
  .object({
    params: z
      .object({
        /** Delay between spotting a target and the first shot, ms (shrinks geometrically with the rank, like the aim error). */
        reactionMs: skillRange(0, 10_000),
        /** Typical aim error, radians (drifts smoothly, re-rolled about once a second). */
        aimErrorRad: skillRange(0, Math.PI / 4),
        /** Turret turn speed, fraction of the weapon's turretTurnRate. */
        turretSpeed: skillRange(0.05, 1),
        /** How far the bot notices enemies (with line of sight), meters. */
        sightRange: skillRange(1, 300),
        /** How long a target that left sight is remembered (needs tracking), ms; x aggression factor. */
        memoryMs: skillRange(0, 60_000),
        /** Decision rate. Input is still applied every tick, so steering stays smooth. */
        thinkHz: skillRange(0.5, 30),
        /** 0..1: how early it turns for the next waypoint (1 = snags corners, the stuck fallback frees it). */
        cornerCut: skillRange(0, 1),
      })
      .strict(),
    /** Rank each feature opens at. */
    features: z.object(Object.fromEntries(BOT_FEATURES.map((f) => [f, rankNo])) as { [K in BotFeature]: typeof rankNo }).strict(),
    /**
     * Sawtooth: when a feature opens, this share of what the parameters gained
     * since the previous feature is taken back (the feature itself makes up
     * for it), so the effective difficulty keeps rising without jumps.
     */
    resetFraction: num(0, 1),
    /** Retreat HP fraction at aggression 0 (cautious) and 1 (reckless), once retreat is open. */
    retreatHp: z.object({ cautious: num(0, 1), reckless: num(0, 1) }).strict(),
    /** Holds a discrete shot while the hull sways more than this, radians (with `lead`). */
    swayToFire: angle(0.5),
  })
  .strict();

const rgb = z.number().int().min(0).max(0xffffff);

/**
 * Paint (stage 9c): cosmetics only. Nothing in the simulation reads it; the
 * client colors the tank with it (vertex colors on low, + the pattern from
 * the shared atlas on medium+). Bought / picked like a hull or turret.
 */
export const PaintConfigSchema = z
  .object({
    id,
    name,
    /** Hull top / turret (0xRRGGBB). */
    primary: rgb,
    /** Lower hull; second pattern color. */
    secondary: rgb,
    /** Third pattern color (ornament, stars, snow…). */
    accent: rgb,
    /** Pattern mask from the atlas ('none' = plain colors on every preset). */
    pattern: z.enum(PAINT_PATTERNS),
    /** Pattern tiles per meter of the model (bigger = finer pattern). */
    patternScale: num(0.1, 4),
    rankRequired: rankNo,
    price: z.number().int().min(0).max(1_000_000),
  })
  .strict();

/** A record whose keys equal each entry's `id`. */
function idRecord<T extends z.ZodType<{ id: string }>>(entry: T) {
  return z.record(id, entry).superRefine((rec, ctx) => {
    for (const [key, v] of Object.entries(rec)) {
      if (v.id !== key) ctx.addIssue({ code: 'custom', path: [key, 'id'], message: `id must equal its key '${key}'` });
    }
  });
}

/**
 * Player score weights (round ranking). Damage / healing are counted as HP
 * actually removed / restored, so overkill and overheal earn nothing.
 */
export const ScoringSchema = z
  .object({
    /** Points per kill. */
    kill: num(0, 1000),
    /** Points per HP of damage dealt to enemies. */
    damage: num(0, 100),
    /** Points per HP healed on allies (a bit above damage: support must not rank last). */
    heal: num(0, 100),
  })
  .strict();

export const DEFAULT_SCORING = { kill: 10, damage: 0.1, heal: 0.15 } as const;

/**
 * Capture the flag (stage 16a): flag rules (sim/flags.ts) and points
 * (mode/ctf.ts). A capture pays `capturePool` points: `stealShare` to whoever
 * took the flag off the enemy base, `captureShare` to whoever brought it home,
 * the rest split among carriers by how much each shortened the flag's way home.
 */
export const CtfSchema = z
  .object({
    /** A tank picks up / returns a flag within this distance of its center, meters. */
    pickupRadius: num(0.5, 10),
    /** A dropped flag nobody touches goes back to its base after this long. */
    autoReturnMs: z.number().int().min(1000).max(300_000),
    /** Points one capture pays out in total. */
    capturePool: num(0, 1000),
    stealShare: num(0, 1),
    captureShare: num(0, 1),
    /** Points for returning the own dropped flag by touch. */
    returnScore: num(0, 1000),
    /** Extra points for destroying the enemy flag carrier (on top of the kill). */
    carrierKillBonus: num(0, 1000),
  })
  .strict()
  .refine((c) => c.stealShare + c.captureShare <= 1, { message: 'stealShare + captureShare must be at most 1' });

export const DEFAULT_CTF = {
  pickupRadius: 2.5,
  autoReturnMs: 30_000,
  capturePool: 50,
  stealShare: 0.1,
  captureShare: 0.2,
  returnScore: 10,
  carrierKillBonus: 5,
} as const;

/**
 * Control points (stage 16b): capture rules (sim/points.ts), score, respawn
 * near points (sim/spawn.ts) and personal points (mode/cp.ts).
 */
export const CpSchema = z
  .object({
    /** One tank takes a neutral point in this long (neutralizing an enemy point takes as long again). */
    captureMs: z.number().int().min(1000).max(120_000),
    /** Each extra tank of the team in the circle adds this share of speed... */
    extraCapperSpeed: num(0, 4),
    /** ...counting at most this many tanks. */
    maxCappers: z.number().int().min(1).max(10),
    /** Every held point pays its team this much team score... */
    holdScore: z.number().int().min(0).max(100),
    /** ...every this many ms. */
    scoreIntervalMs: z.number().int().min(100).max(60_000),
    /** An enemy within this many meters outside the circle makes a point "attacked" (no respawn there). */
    attackMargin: num(0, 50),
    /** Respawn in control points takes this much longer than `respawnMs` (time to pick a place). */
    respawnExtraMs: ms(30_000),
    /** Respawn spots: a ring this wide around the circle, meters. */
    spawnRing: num(1, 30),
    /** Points one capture of an enemy point pays out (split by time in the circle). */
    capturePool: num(0, 1000),
    /** Share of the pool paid when the point is neutralized (the rest on the capture). */
    neutralizeShare: num(0, 1),
    /** Extra points for a kill in (or from) the circle of an own point. */
    defenseBonus: num(0, 1000),
  })
  .strict();

export const DEFAULT_CP = {
  captureMs: 8000,
  extraCapperSpeed: 0.5,
  maxCappers: 3,
  holdScore: 1,
  scoreIntervalMs: 1000,
  attackMargin: 8,
  respawnExtraMs: 1500,
  spawnRing: 6,
  capturePool: 20,
  neutralizeShare: 0.3,
  defenseBonus: 5,
} as const;

const callout = z.string().trim().min(1).max(40);

/** Kill streak milestone: announced when a tank reaches exactly `kills` kills in a row without dying. */
export const StreakTierSchema = z.object({ kills: z.number().int().min(2).max(99), text: callout }).strict();

/** Kill streak callouts (announcements + kill feed tags). Only texts / thresholds: counting is in mode/streaks.ts. */
export const StreaksSchema = z
  .object({
    /** Thresholds must grow. */
    tiers: z.array(StreakTierSchema).min(1).max(10),
    /** The first credited kill of the round. */
    firstBlood: callout,
    /** Killing a tank whose streak was at least `endedMin`. */
    ended: callout,
    endedMin: z.number().int().min(2).max(99),
  })
  .strict()
  .superRefine((s, ctx) => {
    for (let i = 1; i < s.tiers.length; i++) {
      if (s.tiers[i]!.kills <= s.tiers[i - 1]!.kills) ctx.addIssue({ code: 'custom', path: ['tiers', i, 'kills'], message: 'thresholds must grow' });
    }
  });

export const DEFAULT_STREAKS = {
  tiers: [
    { kills: 3, text: 'Розгін!' },
    { kills: 5, text: 'Нестримний!' },
    { kills: 7, text: 'Лють!' },
    { kills: 10, text: 'Легенда степу!' },
  ],
  firstBlood: 'Перша кров!',
  ended: 'Обірвав серію!',
  endedMin: 5,
};

/** Team quick chat phrase. `request: 'heal'` = allied healer bots come to the author (bots/index.ts requestHealing). */
export const QuickPhraseSchema = z.object({ text: callout, request: z.enum(['heal']).optional() }).strict();

/** Team quick chat keys 1..4 send phrases 0..3 (S/controls.ts QUICK_CHAT_KEYS). */
export const MAX_QUICK_PHRASES = 4;

/** Team quick chat (keys 1..4). Phrases are sent by index, so order matters to clients of the same config. */
export const QuickChatSchema = z
  .object({
    /** Older versions allowed 9 phrases (hold T + 1..9): the extra ones are dropped. */
    phrases: z.preprocess((v) => (Array.isArray(v) ? v.slice(0, MAX_QUICK_PHRASES) : v), z.array(QuickPhraseSchema).min(1).max(MAX_QUICK_PHRASES)),
    /** Server rate limit per player. */
    cooldownMs: ms(60_000),
  })
  .strict();

export const DEFAULT_QUICK_CHAT = {
  phrases: [{ text: 'За мною!' }, { text: 'Потрібне лікування!', request: 'heal' as const }, { text: 'Відступаємо!' }, { text: 'Дякую!' }],
  cooldownMs: 2000,
};

export const RankSchema = z
  .object({
    name,
    /** Total XP needed (the first rank: 0). */
    xp: z.number().int().min(0).max(100_000_000),
    /** Insignia picture (progression/icons.ts). */
    icon: z.enum(RANK_ICONS),
    /** Grade I..III = 1..3 marks on the insignia (the numeral is in the name); 0 = a unique rank. */
    grade: z.number().int().min(0).max(3).default(0),
    /**
     * Crystals paid once when an account reaches this rank (stage 12a; the
     * first rank pays nothing). Missing in older versions: the built-in
     * reward of the same rank number (fillConfigDefaults), else 0.
     */
    crystals: z.number().int().min(0).max(1_000_000).default(0),
  })
  .strict();

/**
 * Bot gear (see progression/botgear.ts): each bot's rank = the battle
 * creator's rank +- rankSpread (world rng, fixed for the battle); hull,
 * turret and paint any open at that rank; modification = the highest open
 * at it, one level lower with modDropChance. Difficulty profiles stay
 * separate (behavior).
 */
export const BotGearSchema = z
  .object({
    rankSpread: z.number().int().min(0).max(5),
    modDropChance: num(0, 1),
  })
  .strict();

export const DEFAULT_BOT_GEAR = { rankSpread: 2, modDropChance: 0.25 } as const;

/**
 * Progression economy (stage 9a). Per round:
 *   XP       = (score * xpPerScore + win / draw XP) * participation
 *   crystals = (baseCrystals + score * crystalsPerScore + win / draw crystals) * participation
 * participation = share of the round the player was in it (0..1). A player
 * whose score is below `minScore` (AFK) gets nothing.
 */
export const ProgressionSchema = z
  .object({
    xpPerScore: num(0, 1000),
    winXp: z.number().int().min(0).max(100_000),
    drawXp: z.number().int().min(0).max(100_000),
    baseCrystals: z.number().int().min(0).max(100_000),
    crystalsPerScore: num(0, 1000),
    winCrystals: z.number().int().min(0).max(100_000),
    drawCrystals: z.number().int().min(0).max(100_000),
    /** Below this round score nothing is awarded (AFK / farm guard). */
    minScore: num(0, 100_000),
    /** First won round of a day pays this × XP and crystals (1 = off). Missing in older versions: 2. */
    firstWinMultiplier: num(1, 10).default(2),
    /** IANA zone whose midnight starts a new bonus day. Missing in older versions: Europe/Kyiv. */
    dayTimeZone: z
      .string()
      .min(1)
      .max(64)
      .refine((tz) => isTimeZone(tz), 'unknown time zone (IANA name, e.g. Europe/Kyiv)')
      .default('Europe/Kyiv'),
    ranks: z.array(RankSchema).min(2).max(MAX_RANKS),
    /** Missing before 9b / old battle-level fields: the defaults apply (fillConfigDefaults). */
    botGear: BotGearSchema.default({ ...DEFAULT_BOT_GEAR }),
  })
  .strict()
  .superRefine((p, ctx) => {
    if (p.ranks[0]!.xp !== 0) ctx.addIssue({ code: 'custom', path: ['ranks', 0, 'xp'], message: 'the first rank starts at 0 XP' });
    for (let i = 1; i < p.ranks.length; i++) {
      if (p.ranks[i]!.xp <= p.ranks[i - 1]!.xp) ctx.addIssue({ code: 'custom', path: ['ranks', i, 'xp'], message: 'XP thresholds must grow' });
    }
    if (p.drawXp > p.winXp) ctx.addIssue({ code: 'custom', path: ['drawXp'], message: 'draw bonus must not exceed the win bonus' });
    if (p.drawCrystals > p.winCrystals) ctx.addIssue({ code: 'custom', path: ['drawCrystals'], message: 'draw bonus must not exceed the win bonus' });
  });

/**
 * Tank stats a buff can multiply (stage 12c). A new buff on an existing stat
 * is a config entry; a new stat extends this list + its use in the sim
 * (sim/buffs.ts BUFF_STAT index order is the wire / TankState slot order).
 * damage: outgoing damage and healing; armor: incoming damage (burn too);
 * speed: hull max speed, acceleration and turning.
 */
export const BuffStatSchema = z.enum(['damage', 'armor', 'speed']);

/** A temporary multiplier on a tank stat; picking the same stat again restarts the timer. */
export const BuffSchema = z
  .object({
    stat: BuffStatSchema,
    multiplier: num(0.05, 10),
    durationMs: z.number().int().min(1000).max(600_000),
  })
  .strict();

/**
 * What a drop gives (stage 12b; buff / heal stage 12c). New kinds of content
 * are new optional fields here (+ their handling in sim/drops.ts pickup).
 */
export const DropContentSchema = z
  .object({
    /** Crystals credited to a signed-in account (guests / bots: nothing, the box just disappears). */
    crystals: z.number().int().min(0).max(100_000),
    /** Temporary stat multiplier for the taker. */
    buff: BuffSchema.optional(),
    /** Instant repair: this share of the taker's max HP (capped at max; a tank at full HP can't take the box). */
    heal: z.object({ fraction: num(0.01, 1) }).strict().optional(),
  })
  .strict();

/** Emblem on the box sides (stage 12c). */
export const DropSymbolSchema = z.enum(['none', 'power', 'shield', 'speed', 'cross']);

/**
 * A supply drop type: falls from the sky on a parachute to a safe reachable
 * spot (shown on the ground in advance), lies there `lifeMs`, picked up by
 * driving over it (any tank). `event` types are rare events with their own
 * timer (DropsSchema.eventIntervalMs); the rest share the regular timer and
 * are picked by `weight`.
 */
export const DropTypeSchema = z
  .object({
    id,
    name,
    content: DropContentSchema,
    /** false: regular drop; true: rare event (own timer, never more than one at a time). */
    event: z.boolean(),
    /** Relative frequency among the drops of the same timer (0 = never). */
    weight: num(0, 1000),
    /** Warning before it starts falling (marker + «Скоро впаде…» if `announce`), ms. */
    announceMs: ms(60_000),
    /** Kill feed / banner announcement (event drops); off = only the ground marker. */
    announce: z.boolean(),
    /** Parachute descent time, ms. */
    fallMs: z.number().int().min(500).max(60_000),
    /** On the ground until it vanishes, ms. */
    lifeMs: z.number().int().min(1000).max(600_000),
    /** Box edge, meters (pickup radius follows it). */
    size: num(0.3, 3),
    /** Box tint (0xRRGGBB). */
    color: rgb,
    /** Emissive glow (medium+; low draws it without glow). */
    glow: z.boolean(),
    /** Emblem on the sides (buff drops). Missing in older versions: none. */
    symbol: DropSymbolSchema.default('none'),
  })
  .strict();

/**
 * Supply drops (stage 12b), server only (offline has none). Regular drops
 * arrive every `intervalMs` (±50 %, world rng) while a round is played,
 * events every `eventIntervalMs` (±50 %).
 */
export const DropsSchema = z
  .object({
    enabled: z.boolean(),
    intervalMs: z.number().int().min(1000).max(3_600_000),
    /** Mean time between event drops (a treasure ~ once per 2–3 h of play). */
    eventIntervalMs: z.number().int().min(10_000).max(86_400_000),
    /** Regular drops waiting / falling / lying at once (more are skipped until one goes). */
    maxActive: z.number().int().min(1).max(16),
    /** Minimal distance from walls / tanks to a landing spot, meters. */
    clearance: num(0.5, 10),
    types: z.record(id, DropTypeSchema).superRefine((rec, ctx) => {
      for (const [key, v] of Object.entries(rec)) {
        if (v.id !== key) ctx.addIssue({ code: 'custom', path: [key, 'id'], message: `id must equal its key '${key}'` });
      }
    }),
  })
  .strict();

export const GameConfigSchema = z
  .object({
    hulls: idRecord(HullConfigSchema),
    weapons: idRecord(WeaponConfigSchema),
    /** Bot skill by rank (stage 15a). Older versions (easy / normal / hard profiles) get the built-in one (fillConfigDefaults). */
    botSkill: BotSkillSchema,
    respawnMs: ms(60_000),
    /** After a (re)spawn: no damage, pushes or statuses; the first shot ends it. Missing in older versions: 2 s. */
    spawnProtectionMs: ms(10_000).default(2000),
    /** A fall (hole / off the map) credits the kill to the last enemy that damaged or pushed the tank within this window (stage 14). Older versions: 3 s. */
    fallCreditMs: ms(30_000).default(3000),
    /** Missing in balance versions saved before scoring existed: the defaults apply. */
    scoring: ScoringSchema.default({ ...DEFAULT_SCORING }),
    /** Kill streak callouts. Missing in versions saved before them: the defaults apply. */
    streaks: StreaksSchema.default(() => JSON.parse(JSON.stringify(DEFAULT_STREAKS)) as typeof DEFAULT_STREAKS),
    /** Team quick chat phrases. Missing in older versions: the defaults apply. */
    quickChat: QuickChatSchema.default(() => JSON.parse(JSON.stringify(DEFAULT_QUICK_CHAT)) as typeof DEFAULT_QUICK_CHAT),
    /** Older versions get it (and item rankRequired / price, bot rank) from the built-in config (fillConfigDefaults). */
    progression: ProgressionSchema,
    /** Cosmetic paints (stage 9c). Older versions get the built-in ones (fillConfigDefaults). */
    paints: idRecord(PaintConfigSchema),
    /** Supply drops (stage 12b). Older versions get the built-in ones (fillConfigDefaults). */
    drops: DropsSchema,
    /** Capture the flag (stage 16a). Missing in older versions: the defaults apply. */
    ctf: CtfSchema.default({ ...DEFAULT_CTF }),
    /** Control points (stage 16b). Missing in older versions: the defaults apply. */
    cp: CpSchema.default({ ...DEFAULT_CP }),
  })
  .strict()
  .superRefine((c, ctx) => {
    const n = c.progression.ranks.length;
    for (const group of ['hulls', 'weapons', 'paints'] as const) {
      for (const [key, v] of Object.entries(c[group])) {
        if (v.rankRequired > n) ctx.addIssue({ code: 'custom', path: [group, key, 'rankRequired'], message: `only ${n} ranks exist` });
      }
    }
    for (const f of BOT_FEATURES) {
      if (c.botSkill.features[f] > n) ctx.addIssue({ code: 'custom', path: ['botSkill', 'features', f], message: `only ${n} ranks exist` });
    }
    // modifications: unlock order, and every resolved level must be a valid item on its own
    for (const group of ['hulls', 'weapons'] as const) {
      const check = group === 'hulls' ? HullConfigSchema : WeaponConfigSchema;
      for (const [key, v] of Object.entries(c[group])) {
        if (v.rankRequired > n) continue; // reported above
        let prev = v.rankRequired;
        const item = v as { rankRequired: number; mods: readonly { rankRequired: number; set: object }[] };
        item.mods.forEach((m, i) => {
          const at = [group, key, 'mods', i];
          if (m.rankRequired < prev) ctx.addIssue({ code: 'custom', path: [...at, 'rankRequired'], message: 'mod ranks must not go below the item / previous level' });
          if (m.rankRequired > n) ctx.addIssue({ code: 'custom', path: [...at, 'rankRequired'], message: `only ${n} ranks exist` });
          prev = m.rankRequired;
          const r = check.safeParse(resolveItem(item, i + 1));
          if (!r.success) for (const is of r.error.issues) ctx.addIssue({ code: 'custom', path: [...at, 'set', ...is.path.map(String)], message: `M${i + 1}: ${is.message}` });
        });
      }
    }
    const starter = (r: Record<string, { rankRequired: number; price: number; static?: boolean }>) =>
      Object.values(r).some((v) => !v.static && v.rankRequired === 1 && v.price === 0);
    if (!starter(c.weapons)) ctx.addIssue({ code: 'custom', path: ['weapons'], message: 'at least one turret must be free at rank 1 (starter kit)' });
    if (!starter(c.hulls)) ctx.addIssue({ code: 'custom', path: ['hulls'], message: 'at least one playable hull must be free at rank 1 (starter kit)' });
    if (!starter(c.paints)) ctx.addIssue({ code: 'custom', path: ['paints'], message: 'at least one paint must be free at rank 1 (default paint)' });
  });
