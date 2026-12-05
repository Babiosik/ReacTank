import { muzzleHeight, type GameConfig, type HullConfig } from '../config';
import { DT, GRAVITY } from '../constants';
import { groundHeight, type GridMap, type Spawn } from '../map';
import { createRng } from '../rng';
import { resolveTankAgainst, resolveTankPairs, resolveTankVsGrid } from './collision';
import { updateBurn } from './combat';
import { createEventPool, emitEvent } from './events';
import { createProjectilePool, updateProjectiles } from './projectile';
import { updateHull, updateSlow, updateTurret } from './tank';
import { createInput, EventType, type TankInput, type TankState, type World } from './types';
import { resetWeaponState, updateWeapon } from './weapon';

/** `seed` drives world.rng; same config + map + seed + inputs => identical worlds. */
export function createWorld(config: GameConfig, map: GridMap, seed = 1): World {
  return {
    tick: 0,
    config,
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
  };
}

export interface AddTankOptions {
  team: number;
  hullId: string;
  weaponId: string;
  spawn: Spawn;
}

export function addTank(world: World, opts: AddTankOptions): TankState {
  const hull = world.config.hulls[opts.hullId];
  if (!hull) throw new Error(`Unknown hull '${opts.hullId}'`);
  const weapon = world.config.weapons[opts.weaponId];
  if (!weapon) throw new Error(`Unknown weapon '${opts.weaponId}'`);
  const { x, y, angle } = opts.spawn;
  const z = groundHeight(world.map, x, y);
  const tank: TankState = {
    id: world.nextTankId++,
    team: opts.team,
    hullId: opts.hullId,
    weaponId: opts.weaponId,
    x,
    y,
    z,
    vz: 0,
    angle,
    turretAngle: 0,
    speed: 0,
    prevX: x,
    prevY: y,
    prevZ: z,
    prevAngle: angle,
    prevTurretAngle: 0,
    halfLength: hull.length / 2,
    halfWidth: hull.width / 2,
    bodyHeight: hull.height,
    muzzleHeight: muzzleHeight(hull),
    radius: hull.radius,
    hp: hull.maxHp,
    maxHp: hull.maxHp,
    alive: true,
    respawnMs: 0,
    reloadMs: 0,
    chargeMs: 0,
    barrelIndex: 0,
    centering: false,
    slowFactor: 1,
    slowMs: 0,
    burnDps: 0,
    burnDecay: 0,
    burnSourceId: -1,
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
  };
  resetWeaponState(tank, weapon);
  world.tanks.push(tank);
  return tank;
}

function applyHullShape(tank: TankState, hull: HullConfig): void {
  tank.halfLength = hull.length / 2;
  tank.halfWidth = hull.width / 2;
  tank.bodyHeight = hull.height;
  tank.muzzleHeight = muzzleHeight(hull);
  tank.radius = hull.radius;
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
 * Brings a tank back at its spawn with full HP, applying a queued garage
 * choice first. Also used to seat a human in a tank right away.
 */
export function respawnTank(world: World, tank: TankState): void {
  if (tank.nextHullId || tank.nextWeaponId) {
    setLoadout(world, tank, tank.nextHullId || tank.hullId, tank.nextWeaponId || tank.weaponId);
    tank.nextHullId = tank.nextWeaponId = '';
  }
  tank.alive = true;
  tank.respawnMs = 0;
  tank.hp = tank.maxHp;
  tank.x = tank.prevX = tank.spawn.x;
  tank.y = tank.prevY = tank.spawn.y;
  tank.z = tank.prevZ = groundHeight(world.map, tank.x, tank.y);
  tank.vz = 0;
  tank.angle = tank.prevAngle = tank.spawn.angle;
  tank.turretAngle = tank.prevTurretAngle = 0;
  tank.speed = 0;
  tank.slowFactor = 1;
  tank.slowMs = 0;
  tank.burnDps = 0;
  tank.centering = false;
  resetWeaponState(tank, world.config.weapons[tank.weaponId]!);
  emitEvent(world, EventType.Respawn, tank.x, tank.y, tank.id, -1, 0, '', tank.z);
}

/**
 * Swaps hull and/or turret (garage). HP keeps its ratio; weapon state resets.
 * Overlaps with walls are resolved on the next tick.
 */
export function setLoadout(world: World, tank: TankState, hullId: string, weaponId: string): void {
  const hull = world.config.hulls[hullId];
  const weapon = world.config.weapons[weaponId];
  if (!hull || !weapon) throw new Error(`Unknown loadout ${hullId}/${weaponId}`);
  if (hullId !== tank.hullId) {
    const ratio = tank.maxHp > 0 ? tank.hp / tank.maxHp : 1;
    tank.hullId = hullId;
    tank.maxHp = hull.maxHp;
    tank.hp = Math.max(1, Math.round(hull.maxHp * ratio));
    applyHullShape(tank, hull);
    tank.isStatic = !!hull.static;
    tank.speed = 0;
  }
  if (weaponId !== tank.weaponId) {
    tank.weaponId = weaponId;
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
  for (const tank of world.tanks) {
    const hull = config.hulls[tank.hullId];
    const weapon = config.weapons[tank.weaponId];
    if (!hull || !weapon) throw new Error(`applyConfig: config lacks ${tank.hullId}/${tank.weaponId}`);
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

/** Follows the ground up ramps; falls with gravity off ledges. */
function updateVertical(world: World, t: TankState, dt: number): void {
  const g = groundHeight(world.map, t.x, t.y);
  if (t.z > g + 1e-3) {
    t.vz -= GRAVITY * dt;
    t.z += t.vz * dt;
    if (t.z <= g) {
      t.z = g;
      t.vz = 0;
    }
  } else {
    t.z = g;
    t.vz = 0;
  }
}

/** Walls / cliffs, then gravity: the part of movement that runs after tank-vs-tank separation. */
function settleTank(world: World, t: TankState, dt: number): void {
  if (resolveTankVsGrid(world.map, t)) {
    // Don't keep full speed while pressed against a wall.
    const fwd = ((t.x - t.prevX) * Math.cos(t.angle) + (t.y - t.prevY) * Math.sin(t.angle)) / dt;
    if (Math.abs(fwd) < Math.abs(t.speed)) t.speed = fwd;
  }
  updateVertical(world, t, dt);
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
  t.prevX = t.x;
  t.prevY = t.y;
  t.prevZ = t.z;
  t.prevAngle = t.angle;
  t.prevTurretAngle = t.turretAngle;
  if (!t.alive) return;
  updateSlow(t, dt * 1000);
  updateTurret(t, world.config.weapons[t.weaponId]!, dt);
  updateHull(t, world.config.hulls[t.hullId]!, dt);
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
  const { tanks, config } = world;
  world.eventCount = 0;

  for (let i = 0; i < tanks.length; i++) {
    const t = tanks[i]!;
    t.prevX = t.x;
    t.prevY = t.y;
    t.prevZ = t.z;
    t.prevAngle = t.angle;
    t.prevTurretAngle = t.turretAngle;
  }

  for (let i = 0; i < tanks.length; i++) {
    const t = tanks[i]!;
    if (!t.alive) {
      t.respawnMs -= dtMs;
      if (t.respawnMs <= 0) respawnTank(world, t);
      continue;
    }
    const hull = config.hulls[t.hullId]!;
    const weapon = config.weapons[t.weaponId]!;
    updateSlow(t, dtMs);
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
  }

  // Fire after movement so the muzzle matches the rendered pose.
  for (let i = 0; i < tanks.length; i++) {
    const t = tanks[i]!;
    if (!t.alive) continue;
    updateWeapon(world, t, config.weapons[t.weaponId]!, dt);
  }

  updateProjectiles(world, dt);
  world.tick++;
}
