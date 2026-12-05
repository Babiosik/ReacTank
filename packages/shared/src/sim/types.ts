import type { GameConfig } from '../config';
import type { GridMap, Spawn } from '../map';
import type { Rng } from '../rng';

export interface TankInput {
  /** -1 reverse .. 1 forward */
  throttle: number;
  /** -1 left .. 1 right (right = increasing angle) */
  steer: number;
  /** -1 left .. 1 right, relative to hull */
  turret: number;
  /** Edge-triggered: starts auto-centering the turret on the hull. */
  centerTurret: boolean;
  fire: boolean;
  /**
   * Mouse aim: the turret turns toward `aimAngle` (absolute target angle
   * relative to the hull, radians) by the shortest way, limited by
   * turretTurnRate; `turret` is ignored. Hull-relative, so steering turns the
   * turret (and the camera behind it) with the hull, like the keyboard schemes.
   */
  aimTurret: boolean;
  aimAngle: number;
}

export function createInput(): TankInput {
  return { throttle: 0, steer: 0, turret: 0, centerTurret: false, fire: false, aimTurret: false, aimAngle: 0 };
}

export interface TankState {
  id: number;
  team: number;
  hullId: string;
  weaponId: string;

  x: number;
  y: number;
  /** Height of the hull's ground point (follows the terrain, falls off ledges). */
  z: number;
  /** Vertical speed while falling, m/s (negative = down). */
  vz: number;
  /** Hull heading, radians. Forward = (cos, sin). */
  angle: number;
  /** Turret angle relative to the hull, radians. */
  turretAngle: number;
  /** Signed forward speed, m/s. */
  speed: number;

  /** Pose at the start of the last tick, for render interpolation / lag compensation. */
  prevX: number;
  prevY: number;
  prevZ: number;
  prevAngle: number;
  prevTurretAngle: number;

  /** Collision / hit box: half extents along and across the heading, and height. */
  halfLength: number;
  halfWidth: number;
  bodyHeight: number;
  /** Shots leave at z + muzzleHeight. */
  muzzleHeight: number;
  /** Approximate body radius for soft checks (see HullConfig.radius). */
  radius: number;
  hp: number;
  maxHp: number;
  alive: boolean;
  respawnMs: number;

  reloadMs: number;
  /** >0 while a charged shot is pending (Vii). */
  chargeMs: number;
  barrelIndex: number;
  centering: boolean;

  slowFactor: number;
  slowMs: number;

  /** Afterburn damage per second (decays over time). */
  burnDps: number;
  burnDecay: number;
  burnSourceId: number;

  /** Continuous weapons: current energy, and lockout after running dry. */
  energy: number;
  overheated: boolean;
  /** True on ticks when a continuous weapon is actually emitting. */
  firing: boolean;
  /** Beam weapons: locked tank id (or -1) and beam end point. */
  beamTargetId: number;
  beamEndX: number;
  beamEndY: number;

  isStatic: boolean;
  spawn: Spawn;
  input: TankInput;
  /** Garage choice waiting for the next respawn ('' = none). */
  nextHullId: string;
  nextWeaponId: string;
}

export interface Projectile {
  active: boolean;
  x: number;
  y: number;
  z: number;
  prevX: number;
  prevY: number;
  prevZ: number;
  /** Climb per horizontal meter (tan of the auto-aim pitch). */
  slope: number;
  /** >0: terrain-hugging flight at this height above the ground (slope unused). */
  hug: number;
  vx: number;
  vy: number;
  ownerId: number;
  ownerTeam: number;
  weaponId: string;
  bouncesLeft: number;
  distLeft: number;
  /** Bumped every time the pool slot is reused (lets the network layer tell shells apart). */
  gen: number;
  /** World.shotSeq of the shot that fired it (accuracy stats). */
  shot: number;
}

export const EventType = {
  Fire: 1,
  Hit: 2,
  Explode: 3,
  Bounce: 4,
  Kill: 5,
  Respawn: 6,
  /** Hitscan shot: (x, y) muzzle -> (x2, y2) end. */
  Pierce: 7,
  /** Charged weapon started charging. */
  Charge: 8,
} as const;
export type EventTypeId = (typeof EventType)[keyof typeof EventType];

/** Pooled event record; read by the renderer / network layer after each tick. */
export interface GameEvent {
  type: EventTypeId;
  x: number;
  y: number;
  z: number;
  /** Second point for line events (Pierce). */
  x2: number;
  y2: number;
  z2: number;
  /** Affected tank (or -1). */
  tankId: number;
  /** Shooter (or -1). */
  sourceId: number;
  value: number;
  weaponId: string;
}

/**
 * Optional lag compensation for hitscan shots (server only): `begin` moves
 * the other tanks back to where the shooter saw them, `end` restores them.
 */
export interface LagCompHook {
  begin(world: World, shooter: TankState): void;
  end(world: World): void;
}

/**
 * Optional stats sink (match rules): actual HP removed / restored, credited
 * to the source tank id. Called from inside the step, must not allocate.
 */
export interface StatsHook {
  damage(sourceId: number, target: TankState, amount: number): void;
  heal(sourceId: number, target: TankState, amount: number): void;
  /** A shot left the barrel (continuous weapons: one per firing tick). */
  shot(sourceId: number): void;
  /** Shot `shot` damaged or healed `target`; called once per affected tank (dedupe per shot is the sink's job). */
  hit(sourceId: number, target: TankState, shot: number): void;
}

export interface World {
  tick: number;
  config: GameConfig;
  map: GridMap;
  tanks: TankState[];
  projectiles: Projectile[];
  events: GameEvent[];
  eventCount: number;
  nextTankId: number;
  /** The only source of randomness for the sim and bots (seeded, deterministic). */
  rng: Rng;
  /** Hitscan lag compensation (null offline and on clients). */
  lagComp: LagCompHook | null;
  /** Damage / healing counters (null when nobody keeps stats). */
  stats: StatsHook | null;
  /** Last shot id handed out (accuracy stats). */
  shotSeq: number;
  /** Shot whose effects are being applied right now (-1: none, e.g. burn ticks). */
  activeShot: number;
}
