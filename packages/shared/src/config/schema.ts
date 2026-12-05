import { z } from 'zod';
import { SOUND_IDS, soundDef } from '../audio/sounds';

/**
 * Zod schemas of the balance data: the single source of truth. The config
 * types (WeaponConfig, HullConfig, BotProfile, GameConfig) are inferred from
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

const WeaponShape = z
  .object({
    id,
    name,
    /** One line under the name in the garage. */
    description: z.string().trim().max(120),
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

export const HullConfigSchema = z
  .object({
    id,
    name,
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
    /** Approximate body radius for soft checks (cone edges, AOE falloff, bots). */
    radius: positive(10),
    /** Static bodies never move and are not pushed (practice dummies). */
    static: z.boolean().optional(),
  })
  .strict();

/**
 * Bot difficulty is pure data (edited from the admin panel).
 * Bot behavior never depends on a turret id: preferred distance, leading and
 * firing rules are derived from the WeaponConfig fields.
 */
export const BotProfileSchema = z
  .object({
    id,
    name,
    /** Delay between spotting a new target and the first shot. */
    reactionMs: ms(10_000),
    /** Typical aim error, radians (drifts smoothly, re-rolled about once a second). */
    aimErrorRad: angle(Math.PI / 4),
    /** Decision rate. Input is still applied every tick, so steering stays smooth. */
    thinkHz: num(0.5, 30),
    /** Retreat when HP falls below this fraction (0 = never). */
    retreatHpRatio: num(0, 1),
    /** 0..1: fights closer, chases longer, retreats less often. */
    aggression: num(0, 1),
    /** How far the bot notices enemies (with line of sight), meters. */
    sightRange: num(1, 300),
    /**
     * Fire at the spot where the target was last seen for a moment after it
     * ducks out of sight (pre-firing a corner). Off: the bot shoots only at
     * targets it can actually see.
     */
    prefire: z.boolean(),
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

export const GameConfigSchema = z
  .object({
    hulls: idRecord(HullConfigSchema),
    weapons: idRecord(WeaponConfigSchema),
    botProfiles: idRecord(BotProfileSchema),
    respawnMs: ms(60_000),
    /** Missing in balance versions saved before scoring existed: the defaults apply. */
    scoring: ScoringSchema.default({ ...DEFAULT_SCORING }),
  })
  .strict();
