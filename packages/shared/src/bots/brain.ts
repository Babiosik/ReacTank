import { isContinuous, weaponHeals, weaponReach, type WeaponConfig } from '../config';
import { tankWeapon } from '../sim/gear';
import { TICK_RATE } from '../constants';
import { clamp } from '../math';
import { rngNext, rngRange, rngSigned } from '../rng';
import { createInput, type TankInput, type TankState, type World } from '../sim/types';
import { FlagPhase } from '../sim/flags';
import { canSee, createAimPoint, lineOfFireClear, predictAim, sightMask, tankSeesPoint, velX, velY } from './aim';
import { findPath, navClear, navRadius, pointClear, randomPassablePoint, segmentWalkable, type NavGrid } from './nav';
import { hasFeature, type BotProfile } from './skill';
import {
  allyWithin,
  COVER_CYCLE,
  COVER_HURT_HIDE_MS,
  COVER_HURT_HP,
  COVER_SEARCH_MS,
  COVER_TRAVEL_MS,
  dropStillThere,
  findCover,
  findHighGround,
  flankSpot,
  groupLeader,
  groupSpacing,
  HIGH_SEARCH_MS,
  isFlanker,
  MEDKIT_HP,
  pickDrop,
  planPush,
  senseShell,
  wantsCover,
  type BotTactic,
} from './tactics';
import { tankHull } from '../sim/gear';
import { groundHeight } from '../map';
import { createCtfPlan, planCp, planCtf, type CtfPlan, type CtfRole } from './objective';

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
/** Stuck this many times in a row: drive carefully (no corner cutting) for CAREFUL_MS and replan. */
const STUCK_CAREFUL = 2;
const CAREFUL_MS = 5000;
/** ...this many times: give up the current goal (new patrol point / forget the target's spot). */
const STUCK_GIVE_UP = 4;
/** Stuck events count as "in a row" when this close to the previous one and within STUCK_MEMORY_MS of it. */
const STUCK_SAME_SPOT = 4;
const STUCK_MEMORY_MS = 15_000;
/** Without the distance feature: charges until this close (beyond both hulls), whatever the weapon. */
const NAIVE_GAP = 2;
/** Targeting: allies this close to an enemy count as engaging it (focus fire). */
const FOCUS_RANGE = 25;
const RETREAT_COOLDOWN_MS = 9000;
/** Continuous weapons: stop at this energy fraction, resume at the second one. */
const ENERGY_STOP = 0.12;
const ENERGY_RESUME = 0.6;
/** Heal allies below this HP fraction. */
const SUPPORT_HP = 0.9;
/** A healing request is heard from this far (x sight range). */
const CALLER_RANGE = 3;
/** How long a healer favours an ally who asked for healing. */
export const HEAL_CALL_MS = 6000;
/** Out of sight longer than this = the next sighting is a new one (reaction delay again). */
const REACQUIRE_MS = 250;
/** Pre-fire (profile.prefire) at the last-seen spot for this long after losing sight. */
const PREFIRE_MS = 1500;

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
  /** An ally who asked for healing (quick chat): preferred patient while callMs > 0. */
  caller: TankState | null;
  callMs: number;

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
  /** Stuck events in a row at about the same spot (backing up out of a corner does not reset it). */
  stuckCount: number;
  stuckAtX: number;
  stuckAtY: number;
  /** Time since the last stuck event, ms. */
  sinceStuckMs: number;
  /** Driving carefully (no corner cutting) after getting stuck, ms left. */
  carefulMs: number;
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

  // --- stage 15b tactics (tactics.ts) ---
  /** What overrides the plain state movement right now ('' = nothing; F3 overlay). */
  tactic: BotTactic;
  /** Spot the current tactic drives to. */
  tacticX: number;
  tacticY: number;
  /** Lined up behind the target: drives straight through it toward the edge (ledge guard on). */
  ramming: boolean;
  /** The current one-point path is a short clear hop: drive may back up along it. */
  shortHop: boolean;
  /** The ledge / void the target is being pushed toward. */
  edgeX: number;
  edgeY: number;
  /** Drop the bot is after (Drop.id, -1 = none) and one it gave up (path too long). */
  dropId: number;
  dropSkipId: number;
  /** Dodging a shell: ms left and the unit direction. */
  dodgeMs: number;
  dodgeX: number;
  dodgeY: number;
  /** Cover against coverFor: the hidden spot and the peek spot. */
  hasCover: boolean;
  coverFor: TankState | null;
  coverX: number;
  coverY: number;
  peekX: number;
  peekY: number;
  coverMs: number;
  /** Time spent in the cover spot since the last peek, ms. */
  hiddenMs: number;
  peeking: boolean;
  /** Start a charge now, in cover (Вій from cover): drive pulls the trigger. */
  precharge: boolean;
  /** High ground toward the target (flank feature). */
  hasHigh: boolean;
  highX: number;
  highY: number;
  highMs: number;
  /** Flank around flankFor done (or given up). */
  flankFor: TankState | null;
  flankDone: boolean;
  /** World angle around the target the flank goes to (NaN = not chosen yet). */
  flankAngle: number;

  // --- stage 16a capture the flag (objective.ts) ---
  /** Team role, set per round (assignCtfRoles). */
  role: CtfRole;
  /** The objective of the last think (goal '' = none). */
  ctf: CtfPlan;
  /** Carrier detour waypoint (ctfRoute); NaN = none. */
  detourX: number;
  detourY: number;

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
    caller: null,
    callMs: 0,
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
    stuckCount: 0,
    stuckAtX: 0,
    stuckAtY: 0,
    sinceStuckMs: 0,
    carefulMs: 0,
    backupMs: 0,
    backupSteer: 0,
    retreatCooldownMs: 0,
    patrolX: 0,
    patrolY: 0,
    hasPatrol: false,
    hasOrder: false,
    orderX: 0,
    orderY: 0,
    tactic: '',
    tacticX: 0,
    tacticY: 0,
    ramming: false,
    shortHop: false,
    edgeX: 0,
    edgeY: 0,
    dropId: -1,
    dropSkipId: -1,
    dodgeMs: 0,
    dodgeX: 0,
    dodgeY: 0,
    hasCover: false,
    coverFor: null,
    coverX: 0,
    coverY: 0,
    peekX: 0,
    peekY: 0,
    coverMs: 0,
    hiddenMs: 0,
    peeking: false,
    precharge: false,
    hasHigh: false,
    highX: 0,
    highY: 0,
    highMs: 0,
    flankFor: null,
    flankDone: false,
    flankAngle: NaN,
    role: 'attack',
    ctf: createCtfPlan(),
    detourX: NaN,
    detourY: NaN,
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
  b.stuckCount = 0;
  b.carefulMs = 0;
  b.energyHold = false;
  b.idleAim = b.tank.spawn.angle;
  b.tactic = '';
  b.ramming = false;
  b.dropId = -1;
  b.dodgeMs = 0;
  b.hasCover = false;
  b.coverFor = null;
  b.precharge = false;
  b.hasHigh = false;
  b.flankFor = null;
  b.detourX = NaN;
  b.ctf.goal = '';
}

// ===================================================================== think

/** Preferred fighting distance, from weapon data and aggression only (with the distance feature). */
export function preferredDistance(weapon: WeaponConfig, profile: BotProfile): number {
  const reach = weaponReach(weapon);
  const a = clamp(profile.aggression, 0, 1);
  let d = isContinuous(weapon) ? reach * (0.75 - 0.25 * a) : reach * (0.5 - 0.25 * a);
  d = Math.max(d, (weapon.aoeRadius ?? 0) * 2 + 2, 5);
  return Math.min(d, profile.sightRange * 0.8, reach * 0.9);
}

/**
 * Nearest visible enemy, sticky to the current target; with the targeting
 * feature weighted toward weak ones and ones allies already engage (focus).
 * Spawn-protected tanks are skipped.
 */
function selectTarget(world: World, b: BotBrain): TankState | null {
  const me = b.tank;
  const sight = b.profile.sightRange;
  const smart = hasFeature(b.profile, 'targeting');
  const reach = weaponReach(tankWeapon(world, me));
  // capture the flag: the carrier of our flag first (ctfIntercept)
  const own = world.flags.on && me.team >= 0 && me.team <= 1 ? world.flags.flags[me.team]! : null;
  const hunted = own && own.phase === FlagPhase.Carried && hasFeature(b.profile, 'ctfIntercept') ? own.carrierId : -1;
  let best: TankState | null = null;
  let bestScore = Infinity;
  const tanks = world.tanks;
  for (let i = 0; i < tanks.length; i++) {
    const o = tanks[i]!;
    if (!o.alive || o === me || o.team === me.team || o.protectMs > 0) continue;
    const dist = Math.hypot(o.x - me.x, o.y - me.y);
    if (dist > sight) continue;
    let score = dist;
    // finishing off / focus fire only among enemies already in reach (no turret swings across the map)
    if (smart && dist <= reach) score *= (0.7 + 0.3 * (o.hp / o.maxHp)) / (1 + 0.15 * alliesNear(tanks, me, o));
    if (o.isStatic) score *= 2; // practice dummies are the least interesting
    if (o.id === hunted) score *= 0.35;
    if (o === b.target) score *= 0.75;
    if (score >= bestScore) continue;
    if (!canSee(world, me, o)) continue;
    best = o;
    bestScore = score;
  }
  return best;
}

/** Living allies of `me` (not `me`) within FOCUS_RANGE of enemy `o`. */
function alliesNear(tanks: readonly TankState[], me: TankState, o: TankState): number {
  let n = 0;
  for (let i = 0; i < tanks.length; i++) {
    const a = tanks[i]!;
    if (a === me || !a.alive || a.team !== me.team) continue;
    const dx = a.x - o.x;
    const dy = a.y - o.y;
    if (dx * dx + dy * dy <= FOCUS_RANGE * FOCUS_RANGE) n++;
  }
  return n;
}

/**
 * An ally who asked for healing goes first (for callMs, within CALLER_RANGE x
 * sight range, even at full HP: the healer comes over); else the most wounded
 * living ally in range (by HP fraction), or null.
 */
function selectPatient(world: World, b: BotBrain): TankState | null {
  const me = b.tank;
  const c = b.caller;
  if (c && b.callMs > 0 && c.alive && c !== me && c.team === me.team && Math.hypot(c.x - me.x, c.y - me.y) <= b.profile.sightRange * CALLER_RANGE) return c;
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
  const weapon = tankWeapon(world, me);
  const profile = b.profile;
  b.stateMs += dtMs;
  b.reactionLeftMs -= dtMs;
  b.repathMs -= dtMs;
  b.retreatCooldownMs -= dtMs;
  b.callMs -= dtMs;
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
    // memoryMs = 0 without tracking: a target out of sight is forgotten at once
    if (b.target && (!b.target.alive || b.target.protectMs > 0 || b.lastSeenMs > profile.memoryMs)) b.target = null;
  }
  b.patient = weaponHeals(weapon) && hasFeature(profile, 'support') ? selectPatient(world, b) : null;
  b.sightMask = b.target ? sightMask(world, me, b.target) : 0;

  const target = b.target;
  const dist = target ? Math.hypot(target.x - me.x, target.y - me.y) : Infinity;
  const reach = weaponReach(weapon);
  const pref = hasFeature(profile, 'distance') ? preferredDistance(weapon, profile) : -1;

  // --- state transitions ---
  if (b.state === 'retreat') {
    // aggressive bots come back into the fight sooner
    const over = b.stateMs > RETREAT_MS * (1.3 - 0.6 * profile.aggression) || (pathDone(b) && b.stateMs > 1500 && !b.targetVisible);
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
    } else if (patient && (patient === b.caller || !b.targetVisible || dist > reach || patient.hp / patient.maxHp < 0.6)) {
      setState(b, 'support');
    } else if (target && b.targetVisible && dist <= Math.min(reach, profile.sightRange)) {
      setState(b, 'attack');
    } else if (target) {
      setState(b, 'chase');
    } else {
      setState(b, 'patrol');
    }
  }

  // --- movement: a capture the flag objective, a 15b tactic (tactics.ts) or the state's own ---
  const plan = b.ctf;
  if ((world.points.on ? planCp(world, nav, b, plan) : planCtf(world, nav, b, plan)) && ctfOverrides(world, b, plan, target, dist, reach) && ctfMove(world, nav, b, plan)) {
    b.tactic = '';
    b.ramming = false;
    b.precharge = false;
    b.shortHop = false;
  } else if (!applyTactics(world, nav, b, weapon, target, dist, pref, reach, dtMs)) switch (b.state) {
    case 'patrol': {
      if (b.hasOrder) {
        if (Math.hypot(b.orderX - me.x, b.orderY - me.y) > 1.5) goTo(nav, b, b.orderX, b.orderY);
        else b.moveMode = 'hold';
        break;
      }
      if (hasFeature(profile, 'grouping') && groupPatrol(world, nav, b)) break;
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
    const aim = predictAim(me, aimAt, weapon, AIM_TMP, hasFeature(profile, 'lead'));
    const d = Math.hypot(aimAt.x - me.x, aimAt.y - me.y);
    b.aimTolerance = aimToleranceFor(weapon, aimAt, d);
    const inRange = isContinuous(weapon) ? d - aimAt.radius <= reach : aim.dist <= reach;
    let ok = inRange && b.reactionLeftMs <= 0 && lineOfFireClear(world, me, aimAt, aim.x, aim.y, weapon);
    if (ok && weapon.fire === 'hitscan' && (weapon.chargeMs ?? 0) > 0 && me.chargeMs <= 0 && hasFeature(profile, 'charge')) {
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
    // Pre-firing the corner comes with the charge feature; before it bots wait until they see the target.
    b.prefiring =
      hasFeature(profile, 'charge') &&
      !isContinuous(weapon) &&
      b.lastSeenMs <= PREFIRE_MS &&
      prefireSpotVisible(world, me, b.lastSeenX, b.lastSeenY, target.radius, reach);
  } else {
    b.idleAim = me.angle;
  }

  // --- stuck detection ---
  b.carefulMs -= dtMs;
  b.sinceStuckMs += dtMs;
  const wantsToMove = b.moveMode === 'reverse' || (b.moveMode === 'path' && b.pathIndex < b.pathLen);
  if (wantsToMove && b.backupMs <= 0) {
    b.stuckMs += dtMs;
    if (b.stuckMs >= STUCK_WINDOW_MS) {
      if (Math.hypot(me.x - b.stuckRefX, me.y - b.stuckRefY) < STUCK_MIN_MOVE) {
        // back up and drive on; stuck again here -> careful driving, then a new goal (never stuck for good)
        const again = b.sinceStuckMs < STUCK_MEMORY_MS && Math.hypot(me.x - b.stuckAtX, me.y - b.stuckAtY) < STUCK_SAME_SPOT;
        b.stuckCount = again ? b.stuckCount + 1 : 1;
        b.stuckAtX = me.x;
        b.stuckAtY = me.y;
        b.sinceStuckMs = 0;
        b.backupMs = BACKUP_MS;
        b.backupSteer = rngNext(world.rng) < 0.5 ? -1 : 1;
        b.orbitSide = -b.orbitSide;
        b.repathMs = 0;
        b.hasPatrol = b.state === 'patrol' ? false : b.hasPatrol;
        if (b.stuckCount >= STUCK_CAREFUL) b.carefulMs = CAREFUL_MS;
        if (b.stuckCount >= STUCK_GIVE_UP) {
          b.hasPatrol = false;
          if (b.state === 'chase') b.target = null;
          b.stuckCount = 0;
        }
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
  if (pref < 0) {
    // no distance feature yet (a novice): charges straight at the target, whatever the weapon likes
    if (dist > me.radius + target.radius + NAIVE_GAP) goTo(nav, b, target.x, target.y);
    else b.moveMode = 'hold';
    return;
  }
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
  const crowded = hasFeature(b.profile, 'grouping') && allyWithin(world, me, ox, oy, groupSpacing(world, me));
  if (!crowded && pointClear(nav, ox, oy, nr + 0.3) && segmentWalkable(nav, me.x, me.y, ox, oy, nr + 0.2)) {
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


// ===================================================================== tactics (stage 15b)

/** Straight to (x, y) as a one-point path (the caller knows the way is clear or wants it anyway). */
function driveDirect(b: BotBrain, x: number, y: number): void {
  b.path[0] = x;
  b.path[1] = y;
  b.pathLen = 1;
  b.pathIndex = 0;
  b.pathGoalX = x;
  b.pathGoalY = y;
  b.pathFailed = false;
  b.moveMode = 'path';
}

/** Straight there if the way is short and clear (may back up there), else along an A* path. */
function driveTo(nav: NavGrid, b: BotBrain, x: number, y: number): boolean {
  const me = b.tank;
  if (Math.hypot(x - me.x, y - me.y) < 12 && segmentWalkable(nav, me.x, me.y, x, y, navRadius(me))) {
    driveDirect(b, x, y);
    b.shortHop = true;
    return true;
  }
  return goTo(nav, b, x, y);
}

/** Length of the rest of the current path from the tank, meters. */
function pathLength(b: BotBrain): number {
  let x = b.tank.x;
  let y = b.tank.y;
  let len = 0;
  for (let i = b.pathIndex; i < b.pathLen; i++) {
    const px = b.path[i * 2]!;
    const py = b.path[i * 2 + 1]!;
    len += Math.hypot(px - x, py - y);
    x = px;
    y = py;
  }
  return len;
}

/**
 * Whether the objective drives instead of the fight: always for urgent goals;
 * otherwise the bot shoots on the move and stops to fight only an enemy close
 * by (novices get dragged into fights from farther); defenders fight only
 * near their base. Retreat and support keep their own movement.
 */
function ctfOverrides(world: World, b: BotBrain, plan: CtfPlan, target: TankState | null, dist: number, reach: number): boolean {
  if (plan.urgent) return true;
  if (b.state === 'retreat' || b.state === 'support') return false;
  if (b.state !== 'attack' || !target) return true;
  if (plan.goal === 'defend' || plan.goal === 'guard') return Math.hypot(target.x - plan.ax, target.y - plan.ay) > plan.ar + 10;
  // control points: the circle is what counts, only a close enemy stops the drive there
  const engage = plan.point >= 0 ? clamp(reach * 0.25, 5, 8) : clamp(reach * 0.3, 6, 12) * (1.3 - 0.3 * b.profile.skill);
  return dist > engage;
}

/**
 * Drives toward a capture the flag / control points goal (objective.ts).
 * Defenders roam around their base / point; an escort next to the carrier holds. False = no way
 * there (the usual movement takes over).
 */
function ctfMove(world: World, nav: NavGrid, b: BotBrain, plan: CtfPlan): boolean {
  const me = b.tank;
  if (plan.goal === 'defend' || plan.goal === 'guard') {
    const R = plan.ar;
    const near = Math.hypot(plan.ax - me.x, plan.ay - me.y) <= R;
    if (!near) return goTo(nav, b, plan.ax, plan.ay);
    const goalOk = b.hasPatrol && Math.hypot(b.patrolX - plan.ax, b.patrolY - plan.ay) <= R;
    if (goalOk && !pathDone(b) && Math.hypot(b.patrolX - me.x, b.patrolY - me.y) > 2) return goTo(nav, b, b.patrolX, b.patrolY);
    // a new spot around the base / point now and then (a defender that never moves is an easy target)
    if (goalOk && rngNext(world.rng) < 0.85) {
      b.moveMode = 'hold';
      return true;
    }
    const r = navRadius(me) + 0.3;
    for (let k = 0; k < 6; k++) {
      const a = rngNext(world.rng) * Math.PI * 2;
      const d = 3 + rngNext(world.rng) * Math.max(1, R - 4);
      const x = plan.ax + Math.cos(a) * d;
      const y = plan.ay + Math.sin(a) * d;
      if (!navClear(nav, x, y, r)) continue;
      b.patrolX = x;
      b.patrolY = y;
      b.hasPatrol = goTo(nav, b, x, y, true);
      if (b.hasPatrol) return true;
    }
    b.moveMode = 'hold';
    return true;
  }
  if (Math.hypot(plan.x - me.x, plan.y - me.y) < 1.5) {
    b.moveMode = 'hold';
    return true;
  }
  if (goTo(nav, b, plan.x, plan.y)) return true;
  b.repathMs = 0;
  return false;
}

/**
 * Grouping: a follower patrols around its leader (groupLeader), at least the
 * blast spacing away, at most 10..24 m (aggressive bots roam farther).
 * False = no leader (it leads: patrols on its own).
 */
function groupPatrol(world: World, nav: NavGrid, b: BotBrain): boolean {
  const me = b.tank;
  const lead = groupLeader(world, me);
  if (!lead) return false;
  const gap = 10 + 14 * b.profile.aggression;
  const sp = groupSpacing(world, me);
  b.tactic = 'group';
  const d = Math.hypot(lead.x - me.x, lead.y - me.y);
  const goalOk = b.hasPatrol && Math.hypot(b.patrolX - lead.x, b.patrolY - lead.y) <= gap && !allyWithin(world, me, b.patrolX, b.patrolY, sp * 0.8);
  if (goalOk && !pathDone(b)) {
    goTo(nav, b, b.patrolX, b.patrolY);
    return true;
  }
  if (goalOk && d <= gap) {
    b.moveMode = 'hold'; // in place: wait for the leader to move on
    return true;
  }
  const nr = navRadius(me) + 0.3;
  const base = Math.atan2(me.y - lead.y, me.x - lead.x);
  for (let k = 0; k < 8; k++) {
    const a = base + rngSigned(world.rng) * 1.3;
    const r = sp + rngNext(world.rng) * Math.max(2, gap - sp);
    const x = lead.x + Math.cos(a) * r;
    const y = lead.y + Math.sin(a) * r;
    if (!navClear(nav, x, y, nr) || allyWithin(world, me, x, y, sp * 0.8)) continue;
    b.patrolX = x;
    b.patrolY = y;
    b.hasPatrol = goTo(nav, b, x, y, true);
    if (b.hasPatrol) return true;
  }
  b.hasPatrol = false;
  return false;
}

/**
 * Cover cycle against `target`: hide while reloading, drive out to the peek
 * spot just as the gun is ready, shoot, hide again. A charged weapon (with
 * the charge feature) starts charging in cover and comes out at the end of
 * the charge. False = no cover found (fight in the open).
 */
function coverPlan(world: World, nav: NavGrid, b: BotBrain, target: TankState, weapon: WeaponConfig, reach: number, dtMs: number): boolean {
  const me = b.tank;
  if (b.coverFor !== target) {
    b.coverFor = target;
    b.hasCover = false;
    b.coverMs = 0;
  }
  if (b.coverMs <= 0) {
    const keep = b.hasCover && !tankSeesPoint(world, target, b.coverX, b.coverY) && tankSeesPoint(world, target, b.peekX, b.peekY);
    if (!keep) b.hasCover = findCover(world, nav, b, target, reach);
    b.coverMs = COVER_SEARCH_MS;
  }
  if (!b.hasCover) return false;
  const speed = Math.max(1, tankHull(world, me).maxSpeed * me.slowFactor);
  const travelMs = (Math.hypot(b.peekX - b.coverX, b.peekY - b.coverY) / speed) * 1000 + COVER_TRAVEL_MS;
  const charged = (weapon.chargeMs ?? 0) > 0;
  const hurt = me.hp / me.maxHp < COVER_HURT_HP;
  // a quick gun can't hide between shots (unless hurt: then any cover beats none)
  if (!charged && !hurt && weapon.reloadMs < travelMs * COVER_CYCLE) {
    b.hasCover = false;
    return false;
  }
  const inCover = Math.hypot(me.x - b.coverX, me.y - b.coverY) < 1.5;
  if (inCover) b.hiddenMs += dtMs;
  let peek: boolean;
  if (me.chargeMs > 0) {
    peek = me.chargeMs <= travelMs; // charged in cover: out at the end of the charge
  } else if (charged && hasFeature(b.profile, 'charge')) {
    peek = false;
    if (me.reloadMs <= 0 && inCover) b.precharge = true;
  } else {
    peek = me.reloadMs <= travelMs && (b.peeking || !hurt || b.hiddenMs >= COVER_HURT_HIDE_MS);
  }
  if (peek) b.hiddenMs = 0;
  b.peeking = peek;
  if (peek && !b.targetVisible && me.chargeMs <= 0 && Math.hypot(me.x - b.peekX, me.y - b.peekY) < 1.5) {
    // out at the peek spot and still no sight of it (it moved): find another cover next think
    b.coverMs = 0;
    b.hasCover = false;
    return false;
  }
  b.tactic = peek ? 'peek' : 'cover';
  driveTo(nav, b, peek ? b.peekX : b.coverX, peek ? b.peekY : b.coverY);
  return true;
}

/**
 * Stage 15b features on top of the state movement, each from its own rank:
 * dodge, buffs, ramming (push a target off a ledge), cover, flank / high
 * ground. Runs at think rate, before the state movement: true = a tactic
 * planned the movement (the state's own is skipped). Also sets the dodge /
 * precharge flags drive reads.
 */
function applyTactics(
  world: World,
  nav: NavGrid,
  b: BotBrain,
  weapon: WeaponConfig,
  target: TankState | null,
  dist: number,
  pref: number,
  reach: number,
  dtMs: number,
): boolean {
  const me = b.tank;
  const p = b.profile;
  b.tactic = '';
  b.ramming = false;
  b.precharge = false;
  b.shortHop = false;
  b.coverMs -= dtMs;
  b.highMs -= dtMs;
  if (hasFeature(p, 'dodge') && b.dodgeMs <= 0) senseShell(world, nav, b);

  // buffs nearby (a medkit first at low HP, also while retreating, but not toward the threat)
  if (hasFeature(p, 'buffs') && b.state !== 'support') {
    if (b.dropId >= 0 && !dropStillThere(world, b)) b.dropId = -1;
    if (pickDrop(world, b)) {
      const dd = Math.hypot(b.tacticX - me.x, b.tacticY - me.y);
      const low = me.hp / me.maxHp < MEDKIT_HP;
      let ok = b.state !== 'attack' || dd < 8 || low;
      if (ok && b.state === 'retreat' && target) ok = Math.hypot(b.tacticX - target.x, b.tacticY - target.y) >= dist;
      if (ok) {
        const x = b.tacticX;
        const y = b.tacticY;
        if (!goTo(nav, b, x, y) || pathLength(b) > dd * 1.6 + 4) {
          b.dropSkipId = b.dropId; // the way round is too long: not worth it
          b.dropId = -1;
          b.repathMs = 0;
        } else {
          b.tactic = 'buff';
          return true;
        }
      }
    } else {
      b.dropId = -1;
    }
  }

  if (!target || (b.state !== 'attack' && b.state !== 'chase')) return false;

  // push it off a ledge / into the void
  if (hasFeature(p, 'ramming') && b.targetVisible) {
    const t = planPush(world, nav, b, target, weapon, pref);
    if (t) {
      b.tactic = t;
      if (b.ramming) driveDirect(b, b.tacticX, b.tacticY);
      else driveTo(nav, b, b.tacticX, b.tacticY);
      return true;
    }
  }

  // cover: hide, peek, shoot, hide
  if (hasFeature(p, 'cover') && wantsCover(b, weapon) && (b.targetVisible || (b.hasCover && b.coverFor === target))) {
    if (coverPlan(world, nav, b, target, weapon, reach, dtMs)) return true;
  } else {
    b.hasCover = false;
  }

  if (!hasFeature(p, 'flank')) return false;
  // flankers come in from the side instead of head-on
  const fightAt = pref > 0 ? pref : reach * 0.5;
  if (b.flankFor !== target) {
    b.flankFor = target;
    b.flankDone = false;
    b.flankAngle = NaN;
  }
  if (isFlanker(b) && !b.flankDone && dist > fightAt + 4) {
    if (flankSpot(nav, b, target, Math.max(fightAt, 8)) && Math.hypot(b.tacticX - me.x, b.tacticY - me.y) > 4) {
      if (goTo(nav, b, b.tacticX, b.tacticY)) {
        b.tactic = 'flank';
        return true;
      }
    }
    b.flankDone = true; // there, or no way round: fight as usual
  }
  // high ground in reach of the target (long-range weapons); the climb goes on when it drops out of sight
  if (reach >= 25 && !isContinuous(weapon)) {
    if (b.state === 'attack' && b.highMs <= 0) {
      b.hasHigh = findHighGround(world, nav, b, target, clamp(fightAt, 8, reach * 0.85));
      b.highX = b.tacticX;
      b.highY = b.tacticY;
      b.highMs = HIGH_SEARCH_MS;
    }
    if (b.hasHigh) {
      const hd = Math.hypot(b.highX - me.x, b.highY - me.y);
      if (hd < 3 || (hd < 8 && me.z >= groundHeight(world.map, b.highX, b.highY) - 0.2)) {
        b.hasHigh = false; // up there: fight as usual (orbit points never leave a plateau)
      } else if (goTo(nav, b, b.highX, b.highY)) {
        b.tactic = 'high';
        return true;
      } else {
        b.hasHigh = false; // no way up from here
        b.repathMs = 0;
      }
    }
  }
  return false;
}
