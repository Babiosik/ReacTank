import type { GameConfig, ResolvedConfig } from '../config';
import type { GridMap, Spawn } from '../map';
import type { Rng } from '../rng';
import type { DropSystem } from './drops';
import type { FlagSystem } from './flags';
import type { PointSystem } from './points';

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
  /** Modification levels 0..3 (M0..M3): index into world.res (see gear.ts). */
  hullLevel: number;
  weaponLevel: number;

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
  /** Sideways speed (after a push), m/s, along the hull's right (-sin, cos); track grip kills it. */
  sideSpeed: number;
  /** Turn speed, rad/s (turn inertia: accelerates toward steer * turnRate). */
  angVel: number;
  /** On the ground (follows ramps up and down); false only while falling off a ledge. */
  grounded: boolean;
  /** Terrain tilt under the hull (smoothed): pitch > 0 = nose up, roll > 0 = left side up. */
  tiltPitch: number;
  tiltRoll: number;
  /** Suspension sway on top of the terrain tilt (spring-damper), radians, and its rates. */
  swayPitch: number;
  swayRoll: number;
  swayPitchVel: number;
  swayRollVel: number;

  /** Pose at the start of the last tick, for render interpolation / lag compensation. */
  prevX: number;
  prevY: number;
  prevZ: number;
  prevAngle: number;
  prevTurretAngle: number;
  /** Hull pitch / roll (tilt + sway) at the start of the last tick. */
  prevPitch: number;
  prevRoll: number;

  /** Collision / hit box: half extents along and across the heading, and height. */
  halfLength: number;
  halfWidth: number;
  bodyHeight: number;
  /** Height shots leave from above the ground point, along the hull's up axis (see barrelPose). */
  muzzleHeight: number;
  /** Turret pivot offset along the heading from the hull center, meters (HullConfig.turretMountX). */
  mountOffset: number;
  /** Approximate body radius for soft checks (see HullConfig.radius). */
  radius: number;
  /** HullConfig.mass (pushes and sway divide by it). */
  mass: number;
  hp: number;
  maxHp: number;
  alive: boolean;
  respawnMs: number;
  /** Control points: where to respawn (SPAWN_AUTO -1, SPAWN_BASE -2, or a point index; sim/spawn.ts). */
  spawnChoice: number;
  /** Spawn protection left, ms (> 0: no damage, pushes or statuses from enemies; ends on the first shot). */
  protectMs: number;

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

  /**
   * Last enemy that damaged or pushed this tank (stage 14, -1 = none) and the
   * time left (ms) during which a fall still counts as its kill. Server-only.
   */
  blameId: number;
  blameMs: number;

  /**
   * Supply drop buffs (stage 12c, sim/buffs.ts), one slot per stat (BUFF_STATS
   * order): time left (ms, 0 = off), multiplier, drop type index (-1 = none).
   */
  buffMs: number[];
  buffMul: number[];
  buffType: number[];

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
  /** Levels of the queued choice (used only when the matching id is queued). */
  nextHullLevel: number;
  nextWeaponLevel: number;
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
  /** Modification level of the weapon at the moment of the shot. */
  weaponLevel: number;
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
  /**
   * Supply drops (sim/drops.ts): sourceId = drop type index + 1, (x, y, z) =
   * landing spot. Announce: value = the crystals inside. Pickup: tankId = the
   * taker, value = crystals credited (0 for guests / bots), or HP restored
   * for a heal box (stage 12c).
   */
  DropAnnounce: 9,
  DropLand: 10,
  DropPickup: 11,
  /** Capture the flag (sim/flags.ts): value = flag team | FLAG_* bits. */
  FlagTake: 12,
  FlagDrop: 13,
  FlagReturn: 14,
  FlagCapture: 15,
  /** Control points (sim/points.ts): value = point index | team << POINT_TEAM_SHIFT (team = who did it). */
  PointNeutralize: 16,
  PointCapture: 17,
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
  /** `tank` picked up a drop of type `type` holding `crystals`; returns the crystals actually credited (accounts only). */
  pickup(tank: TankState, type: number, crystals: number): number;
  /** A drop of type `type` lay its whole life untouched. */
  dropExpired(type: number): void;
}

export interface World {
  tick: number;
  config: GameConfig;
  /** Resolved (item, level) table of `config`, rebuilt with it (applyConfig). */
  res: ResolvedConfig;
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
  /** Supply drops (off unless Match turns them on: server only). */
  drops: DropSystem;
  /** Capture the flag (off unless Match turns it on for a ctf round). */
  flags: FlagSystem;
  /** Control points (off unless Match turns them on for a cp round). */
  points: PointSystem;
}
