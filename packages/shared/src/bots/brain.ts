import { isContinuous, weaponHeals, weaponReach, type BotProfile, type WeaponConfig } from '../config';
import { DT, STEP_MS, TICK_RATE } from '../constants';
import { clamp, wrapAngle } from '../math';
import { rngNext, rngRange, rngSigned } from '../rng';
import { createInput, type TankInput, type TankState, type World } from '../sim/types';
import { setInput } from '../sim/world';
import { canSee, createAimPoint, lineOfFireClear, predictAim, sightMask, tankSeesPoint, velX, velY } from './aim';
import { findPath, navRadius, pointClear, randomPassablePoint, segmentWalkable, type NavGrid } from './nav';

export type BotStateName = 'patrol' | 'chase' | 'attack' | 'retreat' | 'support';

const MAX_PATH_POINTS = 32;
/** Path is recomputed at most this often while the goal stays put. */
const REPATH_MS = 1500;
/** ...or immediately once the goal moved this far from where the path ends. */
const REPATH_GOAL_SHIFT = 4;
const STUCK_WINDOW_MS = 1200;
const STUCK_MIN_MOVE = 1;
const BACKUP_MS = 700;
const RETREAT_MS = 4500;
const RETREAT_COOLDOWN_MS = 9000;
/** Turret dead zone, radians: no correction below it, so the turret doesn't jitter. */
const TURRET_DEADZONE = 0.004;
/** Continuous weapons: stop at this energy fraction, resume at the second one. */
const ENERGY_STOP = 0.12;
const ENERGY_RESUME = 0.6;
/** Heal allies below this HP fraction. */
const SUPPORT_HP = 0.9;
/** Out of sight longer than this = the next sighting is a new one (reaction delay again). */
const REACQUIRE_MS = 250;
/** Pre-fire (profile.prefire) at the last-seen spot for this long after losing sight. */
const PREFIRE_MS = 1500;
/** Pre-fire only once the turret is this close to the spot, radians. */
const PREFIRE_TOLERANCE = 0.03;

/**
 * Per-bot state. A bot only ever writes `input`; the simulation can't tell it
 * from a human player. Everything here is plain data for the debug overlay.
 */
export interface BotBrain {
  tank: TankState;
  profile: BotProfile;
  state: BotStateName;
  stateMs: number;
  /** Enemy being engaged (null if none). */
  target: TankState | null;
  targetVisible: boolean;
  /** Sight points of the target visible on the last think (bit i = point i, see sightPoint). */
  sightMask: number;
  /** How long the target has been continuously visible, ms (for the F3 overlay). */
  visibleMs: number;
  /** Tick on which the bot (re)gained sight of its target, -1 if never. */
  seenTick: number;
  /** Pre-firing at the last-seen spot (profile.prefire). */
  prefiring: boolean;
  lastSeenX: number;
  lastSeenY: number;
  lastSeenMs: number;
  reactionLeftMs: number;
  /** Ally being healed (support). */
  patient: TankState | null;

  /** Who the turret tracks right now (target or patient). */
  aimAt: TankState | null;
  /** Smoothly drifting aim error, radians. */
  aimErr: number;
  aimErrGoal: number;
  aimErrMs: number;
  /** Aim tolerance for firing, radians. */
  aimTolerance: number;
  /** Turret heading to hold when nobody is tracked (world angle). */
  idleAim: number;
  wantFire: boolean;
  energyHold: boolean;

  path: Float32Array;
  pathLen: number;
  pathIndex: number;
  pathGoalX: number;
  pathGoalY: number;
  repathMs: number;
  /** The last plan found no path (don't retry every think). */
  pathFailed: boolean;
  /** 'path' follows waypoints, 'hold' stays, 'reverse' backs away from the target. */
  moveMode: 'path' | 'hold' | 'reverse';
  orbitSide: number;

  stuckRefX: number;
  stuckRefY: number;
  stuckMs: number;
  backupMs: number;
  backupSteer: number;
  retreatCooldownMs: number;
  patrolX: number;
  patrolY: number;
  hasPatrol: boolean;
  /** Optional standing order: when idle, drive here instead of patrolling randomly. */
  hasOrder: boolean;
  orderX: number;
  orderY: number;

  input: TankInput;
}

export function createBrain(tank: TankState, profile: BotProfile): BotBrain {
  return {
    tank,
    profile,
    state: 'patrol',
    stateMs: 0,
    target: null,
    targetVisible: false,
    sightMask: 0,
    visibleMs: 0,
    seenTick: -1,
    prefiring: false,
    lastSeenX: 0,
    lastSeenY: 0,
    lastSeenMs: 0,
    reactionLeftMs: 0,
    patient: null,
    aimAt: null,
    aimErr: 0,
    aimErrGoal: 0,
    aimErrMs: 0,
    aimTolerance: 0,
    idleAim: tank.angle,
    wantFire: false,
    energyHold: false,
    path: new Float32Array(MAX_PATH_POINTS * 2),
    pathLen: 0,
    pathIndex: 0,
    pathGoalX: 0,
    pathGoalY: 0,
    repathMs: 0,
    pathFailed: false,
    moveMode: 'hold',
    orbitSide: tank.id % 2 === 0 ? 1 : -1,
    stuckRefX: tank.x,
    stuckRefY: tank.y,
    stuckMs: 0,
    backupMs: 0,
    backupSteer: 0,
    retreatCooldownMs: 0,
    patrolX: 0,
    patrolY: 0,
    hasPatrol: false,
    hasOrder: false,
    orderX: 0,
    orderY: 0,
    input: createInput(),
  };
}

/** Standing move order (e.g. a waypoint from a commander or a test). Idle bots drive there. */
export function orderMoveTo(b: BotBrain, x: number, y: number): void {
  b.hasOrder = true;
  b.orderX = x;
  b.orderY = y;
}

export function clearOrder(b: BotBrain): void {
  b.hasOrder = false;
}

/** Think period in ticks for a profile (10 Hz -> every 3rd tick). */
export function thinkInterval(profile: BotProfile): number {
  return Math.max(1, Math.round(TICK_RATE / Math.max(0.1, profile.thinkHz)));
}

function setState(b: BotBrain, s: BotStateName): void {
  if (b.state === s) return;
  b.state = s;
  b.stateMs = 0;
}

function resetBrain(b: BotBrain): void {
  setState(b, 'patrol');
  b.target = null;
  b.patient = null;
  b.aimAt = null;
  b.targetVisible = false;
  b.sightMask = 0;
  b.visibleMs = 0;
  b.prefiring = false;
  b.wantFire = false;
  b.pathLen = 0;
  b.pathIndex = 0;
  b.moveMode = 'hold';
  b.hasPatrol = false;
  b.backupMs = 0;
  b.stuckMs = 0;
  b.energyHold = false;
  b.idleAim = b.tank.spawn.angle;
}

// ===================================================================== think

/** Preferred fighting distance, from weapon data and aggression only. */
export function preferredDistance(weapon: WeaponConfig, profile: BotProfile): number {
  const reach = weaponReach(weapon);
  const a = clamp(profile.aggression, 0, 1);
  let d = isContinuous(weapon) ? reach * (0.75 - 0.25 * a) : reach * (0.5 - 0.25 * a);
  d = Math.max(d, (weapon.aoeRadius ?? 0) * 2 + 2, 5);
  return Math.min(d, profile.sightRange * 0.8, reach * 0.9);
}

/** Nearest visible enemy, weighted toward weak ones; sticky to the current target. */
function selectTarget(world: World, b: BotBrain): TankState | null {
  const me = b.tank;
  const sight = b.profile.sightRange;
  let best: TankState | null = null;
  let bestScore = Infinity;
  const tanks = world.tanks;
  for (let i = 0; i < tanks.length; i++) {
    const o = tanks[i]!;
    if (!o.alive || o === me || o.team === me.team) continue;
    const dist = Math.hypot(o.x - me.x, o.y - me.y);
    if (dist > sight) continue;
    let score = dist * (0.6 + 0.4 * (o.hp / o.maxHp));
    if (o.isStatic) score *= 2; // practice dummies are the least interesting
    if (o === b.target) score *= 0.75;
    if (score >= bestScore) continue;
    if (!canSee(world, me, o)) continue;
    best = o;
    bestScore = score;
  }
  return best;
}

/** Most wounded living ally in range (by HP fraction), or null. */
function selectPatient(world: World, b: BotBrain): TankState | null {
  const me = b.tank;
  const range = b.profile.sightRange * 1.5;
  let best: TankState | null = null;
  let bestRatio = SUPPORT_HP;
  const tanks = world.tanks;
  for (let i = 0; i < tanks.length; i++) {
    const o = tanks[i]!;
    if (!o.alive || o === me || o.team !== me.team) continue;
    const ratio = o.hp / o.maxHp;
    if (ratio >= bestRatio) continue;
    if (Math.hypot(o.x - me.x, o.y - me.y) > range) continue;
    best = o;
    bestRatio = ratio;
  }
  return best;
}

/** Plans a path to (x, y) unless the current one is still good. False if unreachable. */
function goTo(nav: NavGrid, b: BotBrain, x: number, y: number, force = false): boolean {
  const me = b.tank;
  const shifted = Math.hypot(x - b.pathGoalX, y - b.pathGoalY) > REPATH_GOAL_SHIFT;
  // Keep the current plan (or the last failure) until the timer runs out or the goal moves.
  if (!force && !shifted && b.repathMs > 0 && (b.moveMode === 'path' || b.pathFailed)) return !b.pathFailed;
  b.pathLen = findPath(nav, me.x, me.y, x, y, navRadius(me), b.path);
  b.pathIndex = 0;
  b.pathGoalX = x;
  b.pathGoalY = y;
  // Spread replans of different bots over time.
  b.repathMs = REPATH_MS + (me.id % 5) * 100;
  b.pathFailed = b.pathLen === 0;
  if (b.pathFailed) {
    b.moveMode = 'hold';
    b.repathMs = 1000;
    return false;
  }
  b.moveMode = 'path';
  return true;
}

function pathDone(b: BotBrain): boolean {
  return b.moveMode !== 'path' || b.pathIndex >= b.pathLen;
}

/** Picks a spot away from `threat`, preferably out of its sight, and paths there. */
function planRetreat(world: World, nav: NavGrid, b: BotBrain, threat: TankState): boolean {
  const me = b.tank;
  const away = Math.atan2(me.y - threat.y, me.x - threat.x);
  let bestX = 0;
  let bestY = 0;
  let bestScore = -Infinity;
  for (let k = 0; k < 12; k++) {
    const side = k % 2 === 0 ? 1 : -1;
    const ang = away + side * Math.floor((k + 1) / 2) * 0.35 + rngRange(world.rng, -0.15, 0.15);
    const dist = rngRange(world.rng, 14, 26);
    const px = me.x + Math.cos(ang) * dist;
    const py = me.y + Math.sin(ang) * dist;
    if (!pointClear(nav, px, py, navRadius(me) + 0.3)) continue;
    let score = Math.hypot(px - threat.x, py - threat.y);
    if (!tankSeesPoint(world, threat, px, py)) score += 20;
    if (score > bestScore) {
      bestScore = score;
      bestX = px;
      bestY = py;
    }
  }
  if (bestScore === -Infinity) return false;
  return goTo(nav, b, bestX, bestY, true);
}

/** Runs at profile.thinkHz: perception, state machine, planning, fire decision. */
export function think(world: World, nav: NavGrid, b: BotBrain, dtMs: number): void {
  const me = b.tank;
  if (!me.alive) {
    if (b.state !== 'patrol' || b.target) resetBrain(b);
    return;
  }
  const weapon = world.config.weapons[me.weaponId]!;
  const profile = b.profile;
  b.stateMs += dtMs;
  b.reactionLeftMs -= dtMs;
  b.repathMs -= dtMs;
  b.retreatCooldownMs -= dtMs;
  b.lastSeenMs += dtMs;

  // Aim error drifts toward a new random offset about once a second.
  b.aimErrMs -= dtMs;
  if (b.aimErrMs <= 0) {
    b.aimErrGoal = rngSigned(world.rng) * profile.aimErrorRad;
    b.aimErrMs = 700 + rngNext(world.rng) * 600;
  }
  b.aimErr += (b.aimErrGoal - b.aimErr) * Math.min(1, dtMs / 400);

  // --- perception ---
  const seen = selectTarget(world, b);
  if (seen) {
    // The reaction delay applies to every new sighting: a new target, or the
    // same one coming back into view (e.g. driving out of cover).
    if (seen !== b.target || !b.targetVisible && b.lastSeenMs > REACQUIRE_MS) {
      b.reactionLeftMs = profile.reactionMs;
      b.seenTick = world.tick;
      b.visibleMs = 0;
    } else {
      b.visibleMs += dtMs;
    }
    b.target = seen;
    b.targetVisible = true;
    b.lastSeenX = seen.x;
    b.lastSeenY = seen.y;
    b.lastSeenMs = 0;
  } else {
    b.targetVisible = false;
    b.visibleMs = 0;
    const memoryMs = 3000 + 5000 * profile.aggression;
    if (b.target && (!b.target.alive || b.lastSeenMs > memoryMs)) b.target = null;
  }
  b.patient = weaponHeals(weapon) ? selectPatient(world, b) : null;
  b.sightMask = b.target ? sightMask(world, me, b.target) : 0;

  const target = b.target;
  const dist = target ? Math.hypot(target.x - me.x, target.y - me.y) : Infinity;
  const reach = weaponReach(weapon);
  const pref = preferredDistance(weapon, profile);

  // --- state transitions ---
  if (b.state === 'retreat') {
    const over = b.stateMs > RETREAT_MS || (pathDone(b) && b.stateMs > 1500 && !b.targetVisible);
    if (over) {
      b.retreatCooldownMs = RETREAT_COOLDOWN_MS * (1 + profile.aggression);
      setState(b, 'patrol');
    }
  }
  if (b.state !== 'retreat') {
    const hpRatio = me.hp / me.maxHp;
    const patient = b.patient;
    if (
      target &&
      b.targetVisible &&
      hpRatio < profile.retreatHpRatio &&
      b.retreatCooldownMs <= 0 &&
      planRetreat(world, nav, b, target)
    ) {
      setState(b, 'retreat');
    } else if (patient && (!b.targetVisible || dist > reach || patient.hp / patient.maxHp < 0.6)) {
      setState(b, 'support');
    } else if (target && b.targetVisible && dist <= Math.min(reach, profile.sightRange)) {
      setState(b, 'attack');
    } else if (target) {
      setState(b, 'chase');
    } else {
      setState(b, 'patrol');
    }
  }

  // --- movement ---
  switch (b.state) {
    case 'patrol': {
      if (b.hasOrder) {
        if (Math.hypot(b.orderX - me.x, b.orderY - me.y) > 1.5) goTo(nav, b, b.orderX, b.orderY);
        else b.moveMode = 'hold';
        break;
      }
      if (!b.hasPatrol || pathDone(b) || Math.hypot(b.patrolX - me.x, b.patrolY - me.y) < 3) {
        const p = PATROL_TMP;
        b.hasPatrol = randomPassablePoint(nav, world.rng, navRadius(me), p);
        b.patrolX = p[0]!;
        b.patrolY = p[1]!;
        if (b.hasPatrol && !goTo(nav, b, b.patrolX, b.patrolY, true)) b.hasPatrol = false;
      } else {
        goTo(nav, b, b.patrolX, b.patrolY);
      }
      break;
    }
    case 'chase':
      goTo(nav, b, b.lastSeenX, b.lastSeenY);
      if (!b.targetVisible && Math.hypot(b.lastSeenX - me.x, b.lastSeenY - me.y) < 4) b.target = null;
      break;
    case 'attack':
      planAttackMove(world, nav, b, target!, dist, pref, weapon);
      break;
    case 'support': {
      const p = b.patient!;
      const pd = Math.hypot(p.x - me.x, p.y - me.y);
      if (pd > reach * 0.6 || !canSee(world, me, p)) goTo(nav, b, p.x, p.y);
      else b.moveMode = 'hold';
      break;
    }
    case 'retreat':
      break; // path planned on entry
  }

  // --- aim & fire decision ---
  const aimAt = b.state === 'support' ? b.patient : b.targetVisible ? target : null;
  b.aimAt = aimAt;
  b.wantFire = false;
  b.prefiring = false;
  if (aimAt) {
    const aim = predictAim(me, aimAt, weapon, AIM_TMP);
    const d = Math.hypot(aimAt.x - me.x, aimAt.y - me.y);
    b.aimTolerance = aimToleranceFor(weapon, aimAt, d);
    const inRange = isContinuous(weapon) ? d - aimAt.radius <= reach : aim.dist <= reach;
    let ok = inRange && b.reactionLeftMs <= 0 && lineOfFireClear(world, me, aimAt, aim.x, aim.y, weapon);
    if (ok && weapon.fire === 'hitscan' && (weapon.chargeMs ?? 0) > 0 && me.chargeMs <= 0) {
      ok = chargeShotLikely(me, aimAt, weapon, aim.dist);
    }
    if (isContinuous(weapon)) {
      const max = weapon.energyMax ?? 100;
      if (me.overheated || me.energy < max * ENERGY_STOP) b.energyHold = true;
      else if (me.energy >= max * ENERGY_RESUME) b.energyHold = false;
      if (b.energyHold) ok = false;
    }
    b.wantFire = ok;
  } else if (target) {
    b.idleAim = Math.atan2(b.lastSeenY - me.y, b.lastSeenX - me.x); // pre-aim where it was last seen
    // Pre-firing the corner is a profile feature (hard); others wait until they see the target.
    b.prefiring =
      profile.prefire &&
      !isContinuous(weapon) &&
      b.lastSeenMs <= PREFIRE_MS &&
      prefireSpotVisible(world, me, b.lastSeenX, b.lastSeenY, target.radius, reach);
  } else {
    b.idleAim = me.angle;
  }

  // --- stuck detection ---
  const wantsToMove = b.moveMode === 'reverse' || (b.moveMode === 'path' && b.pathIndex < b.pathLen);
  if (wantsToMove && b.backupMs <= 0) {
    b.stuckMs += dtMs;
    if (b.stuckMs >= STUCK_WINDOW_MS) {
      if (Math.hypot(me.x - b.stuckRefX, me.y - b.stuckRefY) < STUCK_MIN_MOVE) {
        b.backupMs = BACKUP_MS;
        b.backupSteer = rngNext(world.rng) < 0.5 ? -1 : 1;
        b.orbitSide = -b.orbitSide;
        b.repathMs = 0;
        b.hasPatrol = b.state === 'patrol' ? false : b.hasPatrol;
      }
      b.stuckMs = 0;
      b.stuckRefX = me.x;
      b.stuckRefY = me.y;
    }
  } else {
    b.stuckMs = 0;
    b.stuckRefX = me.x;
    b.stuckRefY = me.y;
  }
}

/**
 * The near edge of where the target vanished is in the open (it went out of
 * sight right there, so its center usually is not): pre-firing that spot
 * hits it the moment it shows again.
 */
function prefireSpotVisible(world: World, me: TankState, x: number, y: number, radius: number, reach: number): boolean {
  const d = Math.hypot(x - me.x, y - me.y);
  if (d > reach || d < 1e-6) return false;
  const k = Math.max(0, d - radius) / d;
  return tankSeesPoint(world, me, me.x + (x - me.x) * k, me.y + (y - me.y) * k);
}

const PATROL_TMP = new Float32Array(2);
const AVOID_TMP = new Float32Array(2);
/** Extra gap kept between hulls when steering around other tanks, meters. */
const AVOID_GAP = 3;

/**
 * Local avoidance: writes a steering offset away from nearby tanks on the same
 * level into out[0..1] and returns a throttle factor. When two tanks block each
 * other head-on, the one with the higher id yields (slows down), so they never
 * deadlock.
 */
function avoidTanks(world: World, me: TankState, ux: number, uy: number, out: Float32Array): number {
  let ax = 0;
  let ay = 0;
  let throttle = 1;
  const tanks = world.tanks;
  for (let i = 0; i < tanks.length; i++) {
    const o = tanks[i]!;
    if (!o.alive || o === me) continue;
    if (Math.abs(o.z - me.z) > 1.5) continue;
    const rx = me.x - o.x;
    const ry = me.y - o.y;
    const d = Math.hypot(rx, ry);
    const range = me.halfLength + o.halfLength + AVOID_GAP;
    if (d >= range || d < 1e-3) continue;
    const w = (range - d) / range;
    // Is it ahead of us along the desired direction?
    const ahead = -(rx * ux + ry * uy) / d;
    if (ahead > 0.2) {
      // Push sideways (perpendicular to our route), on the side we're already on.
      const side = rx * -uy + ry * ux >= 0 ? 1 : -1;
      ax += -uy * side * w * 1.5;
      ay += ux * side * w * 1.5;
      if (ahead > 0.7 && d < me.halfLength + o.halfLength + 1.5 && me.id > o.id) throttle = Math.min(throttle, 0.25);
    } else {
      ax += (rx / d) * w * 0.5;
      ay += (ry / d) * w * 0.5;
    }
  }
  out[0] = ax;
  out[1] = ay;
  return throttle;
}
const AIM_TMP = createAimPoint();

function aimToleranceFor(weapon: WeaponConfig, target: TankState, dist: number): number {
  const size = Math.atan2(target.radius * 0.7, Math.max(dist, target.radius));
  if (weapon.fire === 'cone') return Math.max(size, (weapon.coneAngle ?? 0.5) * 0.4);
  if (weapon.fire === 'beam') return Math.max(size, (weapon.coneAngle ?? 0.3) * 0.4);
  return size;
}

/**
 * Charged hitscan can't be cancelled: start charging only if the target will
 * most likely still be on the line. The turret keeps tracking during the
 * charge, so allow sideways drift up to what it can follow plus the hull size.
 */
function chargeShotLikely(me: TankState, target: TankState, weapon: WeaponConfig, dist: number): boolean {
  const dx = target.x - me.x;
  const dy = target.y - me.y;
  const d = Math.hypot(dx, dy) || 1;
  const lateral = Math.abs((-dy / d) * velX(target) + (dx / d) * velY(target));
  const chargeSec = (weapon.chargeMs ?? 0) / 1000;
  // Angular speed of the target vs what the turret can track (with margin).
  const angular = lateral / Math.max(dist, 1);
  if (angular > weapon.turretTurnRate * me.slowFactor * 0.6) return false;
  // Worst case it stops or reverses: the drift must stay within the hull.
  return lateral * chargeSec * 0.5 <= target.radius * 1.5;
}

function planAttackMove(
  world: World,
  nav: NavGrid,
  b: BotBrain,
  target: TankState,
  dist: number,
  pref: number,
  weapon: WeaponConfig,
): void {
  const me = b.tank;
  const band = Math.max(3, pref * 0.2);
  if (dist > pref + band) {
    goTo(nav, b, target.x, target.y);
    return;
  }
  const minClose = me.radius + target.radius + 1.5;
  if (dist < pref - band && (!isContinuous(weapon) || dist < minClose)) {
    // Back off if there's room behind (tanks reverse slower than they drive).
    const bx = me.x - Math.cos(me.angle) * 4;
    const by = me.y - Math.sin(me.angle) * 4;
    if (segmentWalkable(nav, me.x, me.y, bx, by, navRadius(me))) {
      b.moveMode = 'reverse';
      return;
    }
  }
  // In the band: circle around the target to be harder to hit.
  const around = Math.atan2(me.y - target.y, me.x - target.x) + b.orbitSide * 0.6;
  const ox = target.x + Math.cos(around) * pref;
  const oy = target.y + Math.sin(around) * pref;
  const nr = navRadius(me);
  if (pointClear(nav, ox, oy, nr + 0.3) && segmentWalkable(nav, me.x, me.y, ox, oy, nr + 0.2)) {
    b.path[0] = ox;
    b.path[1] = oy;
    b.pathLen = 1;
    b.pathIndex = 0;
    b.pathGoalX = ox;
    b.pathGoalY = oy;
    b.pathFailed = false;
    b.moveMode = 'path';
  } else {
    b.orbitSide = -b.orbitSide;
    b.moveMode = 'hold';
  }
}

// ===================================================================== drive

/** Runs every tick: turns the current plan into a TankInput (steering, turret, trigger). */
export function drive(world: World, b: BotBrain): void {
  const me = b.tank;
  const input = b.input;
  input.throttle = 0;
  input.steer = 0;
  input.turret = 0;
  input.centerTurret = false;
  input.fire = false;
  input.aimTurret = false;
  if (!me.alive) {
    setInput(me, input);
    return;
  }
  const hull = world.config.hulls[me.hullId]!;
  const weapon = world.config.weapons[me.weaponId]!;
  const slow = me.slowFactor;
  const turnPerTick = hull.turnRate * slow * DT;

  // Desired turret heading (world angle), recomputed every tick for smooth tracking.
  let aimAngle = b.idleAim;
  const aimAt = b.aimAt;
  if (aimAt && aimAt.alive) {
    const p = predictAim(me, aimAt, weapon, AIM_TMP);
    aimAngle = Math.atan2(p.y - me.y, p.x - me.x) + b.aimErr;
  }

  // --- hull ---
  if (b.backupMs > 0) {
    b.backupMs -= STEP_MS;
    input.throttle = -1;
    input.steer = b.backupSteer;
  } else if (b.moveMode === 'path' && b.pathIndex < b.pathLen) {
    let wx = b.path[b.pathIndex * 2]!;
    let wy = b.path[b.pathIndex * 2 + 1]!;
    let d = Math.hypot(wx - me.x, wy - me.y);
    const last = b.pathIndex === b.pathLen - 1;
    const arrive = last ? 1.2 : Math.max(1.5, me.radius);
    if (d < arrive) {
      b.pathIndex++;
      if (b.pathIndex < b.pathLen) {
        wx = b.path[b.pathIndex * 2]!;
        wy = b.path[b.pathIndex * 2 + 1]!;
        d = Math.hypot(wx - me.x, wy - me.y);
      }
    }
    if (b.pathIndex < b.pathLen) {
      // Desired direction = toward the waypoint, bent away from nearby tanks.
      let ux = (wx - me.x) / (d || 1);
      let uy = (wy - me.y) / (d || 1);
      const yieldK = avoidTanks(world, me, ux, uy, AVOID_TMP);
      ux += AVOID_TMP[0]!;
      uy += AVOID_TMP[1]!;
      const diff = wrapAngle(Math.atan2(uy, ux) - me.angle);
      input.steer = turnPerTick > 0 ? clamp(diff / (turnPerTick * 4), -1, 1) : 0;
      const ad = Math.abs(diff);
      input.throttle = (ad < 0.5 ? 1 : ad < 1.3 ? 0.45 : 0) * yieldK;
      if (b.pathIndex === b.pathLen - 1) input.throttle *= clamp(d / 5, 0.35, 1);
    }
  } else if (b.moveMode === 'reverse') {
    input.throttle = -1;
    if (aimAt) {
      const diff = wrapAngle(Math.atan2(aimAt.y - me.y, aimAt.x - me.x) - me.angle);
      input.steer = turnPerTick > 0 ? clamp(diff / (turnPerTick * 4), -1, 1) : 0;
    }
  } else if (aimAt && b.state !== 'patrol') {
    // Holding: face the hull roughly toward the target (frontal armor, faster turret alignment).
    const diff = wrapAngle(Math.atan2(aimAt.y - me.y, aimAt.x - me.x) - me.angle);
    if (Math.abs(diff) > 0.35) input.steer = turnPerTick > 0 ? clamp(diff / (turnPerTick * 4), -1, 1) : 0;
  }

  // --- turret: rate-controlled, compensating this tick's hull rotation ---
  const hullDelta = input.steer * turnPerTick;
  const turretRate = weapon.turretTurnRate * slow * DT;
  const err = wrapAngle(aimAngle - (me.angle + me.turretAngle) - hullDelta);
  if (Math.abs(err) > TURRET_DEADZONE && turretRate > 0) input.turret = clamp(err / turretRate, -1, 1);

  // --- trigger ---
  if (b.wantFire && aimAt) {
    const after = Math.abs(err - input.turret * turretRate);
    // Continuous streams get a little hysteresis so they don't flicker on/off.
    const tol = me.firing ? b.aimTolerance * 1.5 : b.aimTolerance;
    // Sight is judged at thinkHz; re-check on the tick the trigger is pulled, so a
    // target that just slipped behind cover (or a bot that drove behind it) is not shot at.
    input.fire = after <= tol && canSee(world, me, aimAt);
  } else if (b.prefiring && !aimAt) {
    input.fire = Math.abs(err - input.turret * turretRate) <= PREFIRE_TOLERANCE;
  }

  setInput(me, input);
}
