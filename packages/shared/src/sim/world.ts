import { clampModLevel, muzzleHeight, resolveConfig, turretMountOffset, type GameConfig, type HullConfig } from '../config';
import { DT, GRAVITY } from '../constants';
import { hullMass, hullPitch, hullRoll, updateTilt, updateVertical } from './physics';
import { groundHeight, type GridMap, type Spawn } from '../map';
import { createRng } from '../rng';
import { resolveTankAgainst, resolveTankPairs, resolveTankVsGrid } from './collision';
import { clearBuffs, createBuffState, updateBuffs } from './buffs';
import { fallKill, updateBurn } from './combat';
import { createEventPool, emitEvent } from './events';
import { createDropSystem, updateDrops } from './drops';
import { createFlagSystem, updateFlags } from './flags';
import { createPointSystem, updatePoints } from './points';
import { createProjectilePool, updateProjectiles } from './projectile';
import { updateHull, updateSlow, updateTurret } from './tank';
import { tankHull, tankWeapon } from './gear';
import { createInput, EventType, type TankInput, type TankState, type World } from './types';
import { pickRespawn } from './spawn';
import { resetWeaponState, updateWeapon } from './weapon';

/** `seed` drives world.rng; same config + map + seed + inputs => identical worlds. */
export function createWorld(config: GameConfig, map: GridMap, seed = 1): World {
  return {
    tick: 0,
    config,
    res: resolveConfig(config),
    map,
    tanks: [],
    projectiles: createProjectilePool(),
    events: createEventPool(),
    eventCount: 0,
    nextTankId: 1,
    rng: createRng(seed),
    lagComp: null,
    stats: null,
    shotSeq: 0,
    activeShot: -1,
    drops: createDropSystem(),
    flags: createFlagSystem(),
    points: createPointSystem(),
  };
}

export interface AddTankOptions {
  team: number;
  hullId: string;
  weaponId: string;
  /** Modification levels (default 0 = M0; clamped to what the item has). */
  hullLevel?: number;
  weaponLevel?: number;
  spawn: Spawn;
}

export function addTank(world: World, opts: AddTankOptions): TankState {
  const baseHull = world.config.hulls[opts.hullId];
  if (!baseHull) throw new Error(`Unknown hull '${opts.hullId}'`);
  const baseWeapon = world.config.weapons[opts.weaponId];
  if (!baseWeapon) throw new Error(`Unknown weapon '${opts.weaponId}'`);
  const hullLevel = clampModLevel(baseHull, opts.hullLevel ?? 0);
  const weaponLevel = clampModLevel(baseWeapon, opts.weaponLevel ?? 0);
  const hull = world.res.hulls[opts.hullId]![hullLevel]!;
  const weapon = world.res.weapons[opts.weaponId]![weaponLevel]!;
  const { x, y, angle } = opts.spawn;
  const z = groundHeight(world.map, x, y);
  const tank: TankState = {
    id: world.nextTankId++,
    team: opts.team,
    hullId: opts.hullId,
    weaponId: opts.weaponId,
    hullLevel,
    weaponLevel,
    x,
    y,
    z,
    vz: 0,
    angle,
    turretAngle: 0,
    speed: 0,
    sideSpeed: 0,
    angVel: 0,
    grounded: true,
    tiltPitch: 0,
    tiltRoll: 0,
    swayPitch: 0,
    swayRoll: 0,
    swayPitchVel: 0,
    swayRollVel: 0,
    prevX: x,
    prevY: y,
    prevZ: z,
    prevAngle: angle,
    prevTurretAngle: 0,
    prevPitch: 0,
    prevRoll: 0,
    halfLength: hull.length / 2,
    halfWidth: hull.width / 2,
    bodyHeight: hull.height,
    muzzleHeight: muzzleHeight(hull),
    mountOffset: turretMountOffset(hull),
    radius: hull.radius,
    mass: hullMass(hull),
    hp: hull.maxHp,
    maxHp: hull.maxHp,
    alive: true,
    respawnMs: 0,
    spawnChoice: -1,
    protectMs: 0,
    reloadMs: 0,
    chargeMs: 0,
    barrelIndex: 0,
    centering: false,
    slowFactor: 1,
    slowMs: 0,
    burnDps: 0,
    burnDecay: 0,
    burnSourceId: -1,
    blameId: -1,
    blameMs: 0,
    ...createBuffState(),
    energy: 0,
    overheated: false,
    firing: false,
    beamTargetId: -1,
    beamEndX: x,
    beamEndY: y,
    isStatic: !!hull.static,
    spawn: { ...opts.spawn },
    input: createInput(),
    nextHullId: '',
    nextWeaponId: '',
    nextHullLevel: 0,
    nextWeaponLevel: 0,
  };
  resetWeaponState(tank, weapon);
  if (!tank.isStatic) {
    updateTilt(world.map, tank, true);
    tank.prevPitch = tank.tiltPitch;
    tank.prevRoll = tank.tiltRoll;
  }
  world.tanks.push(tank);
  return tank;
}

function applyHullShape(tank: TankState, hull: HullConfig): void {
  tank.halfLength = hull.length / 2;
  tank.halfWidth = hull.width / 2;
  tank.bodyHeight = hull.height;
  tank.muzzleHeight = muzzleHeight(hull);
  tank.mountOffset = turretMountOffset(hull);
  tank.radius = hull.radius;
  tank.mass = hullMass(hull);
}

/** Copies an input snapshot into the tank (no allocation). */
export function setInput(tank: TankState, input: Readonly<TankInput>): void {
  const t = tank.input;
  t.throttle = input.throttle;
  t.steer = input.steer;
  t.turret = input.turret;
  t.centerTurret = input.centerTurret;
  t.fire = input.fire;
  t.aimTurret = input.aimTurret;
  t.aimAngle = input.aimAngle;
}

/**
 * Brings a tank back with full HP and spawn protection, applying a queued
 * garage choice first. Team tanks get a fresh point in their zone
 * (pickSpawn), or a spot by a control point (pickRespawn); dummies go back to their fixed spawn. Also used to seat a
 * human in a tank right away.
 */
export function respawnTank(world: World, tank: TankState): void {
  if (tank.nextHullId || tank.nextWeaponId) {
    setLoadout(
      world,
      tank,
      tank.nextHullId || tank.hullId,
      tank.nextWeaponId || tank.weaponId,
      tank.nextHullId ? tank.nextHullLevel : tank.hullLevel,
      tank.nextWeaponId ? tank.nextWeaponLevel : tank.weaponLevel,
    );
    tank.nextHullId = tank.nextWeaponId = '';
    tank.nextHullLevel = tank.nextWeaponLevel = 0;
  }
  if (!tank.isStatic) pickRespawn(world, tank);
  // a control points pick holds for one respawn: next death starts from the default again
  tank.spawnChoice = -1;
  tank.alive = true;
  tank.respawnMs = 0;
  tank.protectMs = tank.isStatic ? 0 : world.config.spawnProtectionMs;
  tank.hp = tank.maxHp;
  tank.x = tank.prevX = tank.spawn.x;
  tank.y = tank.prevY = tank.spawn.y;
  tank.z = tank.prevZ = groundHeight(world.map, tank.x, tank.y);
  tank.vz = 0;
  tank.angle = tank.prevAngle = tank.spawn.angle;
  tank.turretAngle = tank.prevTurretAngle = 0;
  tank.speed = 0;
  resetHullMotion(tank);
  if (!tank.isStatic) updateTilt(world.map, tank, true);
  tank.prevPitch = hullPitch(tank);
  tank.prevRoll = hullRoll(tank);
  tank.slowFactor = 1;
  tank.slowMs = 0;
  tank.burnDps = 0;
  tank.blameId = -1;
  tank.blameMs = 0;
  clearBuffs(tank);
  tank.centering = false;
  resetWeaponState(tank, tankWeapon(world, tank));
  emitEvent(world, EventType.Respawn, tank.x, tank.y, tank.id, -1, 0, '', tank.z);
}

/**
 * Swaps hull and/or turret (garage), or their modification levels. HP keeps
 * its ratio; weapon state resets. Overlaps with walls are resolved on the next tick.
 */
export function setLoadout(world: World, tank: TankState, hullId: string, weaponId: string, hullLevel = 0, weaponLevel = 0): void {
  const baseHull = world.config.hulls[hullId];
  const baseWeapon = world.config.weapons[weaponId];
  if (!baseHull || !baseWeapon) throw new Error(`Unknown loadout ${hullId}/${weaponId}`);
  hullLevel = clampModLevel(baseHull, hullLevel);
  weaponLevel = clampModLevel(baseWeapon, weaponLevel);
  const hull = world.res.hulls[hullId]![hullLevel]!;
  const weapon = world.res.weapons[weaponId]![weaponLevel]!;
  if (hullId !== tank.hullId || hullLevel !== tank.hullLevel) {
    const ratio = tank.maxHp > 0 ? tank.hp / tank.maxHp : 1;
    tank.hullId = hullId;
    tank.hullLevel = hullLevel;
    tank.maxHp = hull.maxHp;
    tank.hp = Math.max(1, Math.round(hull.maxHp * ratio));
    applyHullShape(tank, hull);
    tank.isStatic = !!hull.static;
    tank.speed = 0;
    resetHullMotion(tank);
  }
  if (weaponId !== tank.weaponId || weaponLevel !== tank.weaponLevel) {
    tank.weaponId = weaponId;
    tank.weaponLevel = weaponLevel;
    resetWeaponState(tank, weapon);
  }
}

/**
 * Hot balance reload between two ticks (server and client predictor run it
 * at the same tick). Ids must match the current config (parseGameConfig).
 * Like a garage swap: HP keeps its ratio, hull shape follows the new numbers
 * (overlaps are resolved by collisions on the next tick), weapon state
 * resets. Shells in flight read their weapon from the config each tick.
 * Bot profiles are swapped by the owner of the BotSystem (Match).
 */
export function applyConfig(world: World, config: GameConfig): void {
  world.config = config;
  world.res = resolveConfig(config);
  for (const tank of world.tanks) {
    const baseHull = config.hulls[tank.hullId];
    const baseWeapon = config.weapons[tank.weaponId];
    if (!baseHull || !baseWeapon) throw new Error(`applyConfig: config lacks ${tank.hullId}/${tank.weaponId}`);
    // an item may have lost levels in the new config
    tank.hullLevel = clampModLevel(baseHull, tank.hullLevel);
    tank.weaponLevel = clampModLevel(baseWeapon, tank.weaponLevel);
    const hull = tankHull(world, tank);
    const weapon = tankWeapon(world, tank);
    if (hull.maxHp !== tank.maxHp) {
      const ratio = tank.maxHp > 0 ? tank.hp / tank.maxHp : 1;
      tank.maxHp = hull.maxHp;
      if (tank.alive) tank.hp = Math.max(1, Math.round(hull.maxHp * ratio));
    }
    applyHullShape(tank, hull);
    tank.isStatic = !!hull.static;
    resetWeaponState(tank, weapon);
  }
}

/** Zeroes inertia and sway (respawn, hull swap). Tilt is recomputed by the caller / next tick. */
function resetHullMotion(t: TankState): void {
  t.sideSpeed = 0;
  t.angVel = 0;
  t.grounded = true;
  t.tiltPitch = t.tiltRoll = 0;
  t.swayPitch = t.swayRoll = t.swayPitchVel = t.swayRollVel = 0;
}


/** Walls / cliffs, then ground contact and terrain tilt: the part of movement after tank-vs-tank separation. */
function settleTank(world: World, t: TankState, dt: number): void {
  if (resolveTankVsGrid(world.map, t)) {
    // Don't keep full speed while pressed against a wall (forward or sideways).
    const mx = t.x - t.prevX;
    const my = t.y - t.prevY;
    const c = Math.cos(t.angle);
    const s = Math.sin(t.angle);
    const fwd = (mx * c + my * s) / dt;
    if (Math.abs(fwd) < Math.abs(t.speed)) t.speed = fwd;
    const side = (-mx * s + my * c) / dt;
    if (Math.abs(side) < Math.abs(t.sideSpeed)) t.sideSpeed = side;
  }
  updateVertical(world.map, t, GRAVITY, dt);
  updateTilt(world.map, t);
}

function savePrevPose(t: TankState): void {
  t.prevX = t.x;
  t.prevY = t.y;
  t.prevZ = t.z;
  t.prevAngle = t.angle;
  t.prevTurretAngle = t.turretAngle;
  t.prevPitch = t.tiltPitch + t.swayPitch;
  t.prevRoll = t.tiltRoll + t.swayRoll;
}

/**
 * Movement-only tick for one tank: client-side prediction of the local
 * player. Runs exactly the movement steps stepWorld runs for that tank, in
 * the same order (slow timer, turret, hull, tank separation, walls, gravity),
 * so with the same start state and input it lands on the same pose bit for
 * bit. Other tanks are obstacles that don't move; weapons, damage and
 * respawns stay on the server.
 */
export function stepTankMotion(world: World, t: TankState): void {
  const dt = DT;
  savePrevPose(t);
  if (!t.alive) return;
  updateSlow(t, dt * 1000);
  updateBuffs(t, dt * 1000);
  updateTurret(t, tankWeapon(world, t), dt);
  updateHull(t, tankHull(world, t), dt);
  resolveTankAgainst(world.tanks, t);
  if (!t.isStatic) settleTank(world, t, dt);
}

/**
 * Advances the world by one fixed tick (DT). Pure simulation: no rendering,
 * no wall-clock time, randomness only from the seeded world.rng — runs
 * identically on client and server.
 * Events produced during the tick are in world.events[0..eventCount).
 */
export function stepWorld(world: World): void {
  const dt = DT;
  const dtMs = dt * 1000;
  const { tanks } = world;
  world.eventCount = 0;

  for (let i = 0; i < tanks.length; i++) savePrevPose(tanks[i]!);

  for (let i = 0; i < tanks.length; i++) {
    const t = tanks[i]!;
    if (!t.alive) {
      t.respawnMs -= dtMs;
      if (t.respawnMs <= 0) respawnTank(world, t);
      continue;
    }
    const hull = tankHull(world, t);
    const weapon = tankWeapon(world, t);
    if (t.protectMs > 0) t.protectMs = Math.max(0, t.protectMs - dtMs);
    if (t.blameMs > 0) t.blameMs = Math.max(0, t.blameMs - dtMs);
    updateSlow(t, dtMs);
    updateBuffs(t, dtMs);
    updateBurn(world, t, dt);
    if (!t.alive) continue;
    updateTurret(t, weapon, dt);
    updateHull(t, hull, dt);
  }

  resolveTankPairs(tanks);

  for (let i = 0; i < tanks.length; i++) {
    const t = tanks[i]!;
    if (!t.alive || t.isStatic) continue;
    settleTank(world, t, dt);
    if (t.z < world.map.killZ) fallKill(world, t);
  }

  // Fire after movement so the muzzle matches the rendered pose.
  for (let i = 0; i < tanks.length; i++) {
    const t = tanks[i]!;
    if (!t.alive) continue;
    updateWeapon(world, t, tankWeapon(world, t), dt);
  }

  updateProjectiles(world, dt);
  updateDrops(world);
  updateFlags(world, dtMs);
  updatePoints(world, dtMs);
  world.tick++;
}
