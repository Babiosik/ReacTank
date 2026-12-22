import { isContinuous, type WeaponConfig } from '../config';
import { DT, STEP_MS } from '../constants';
import { clamp, wrapAngle } from '../math';
import { tankHull, tankWeapon } from '../sim/gear';
import type { TankState, World } from '../sim/types';
import { setInput } from '../sim/world';
import { canSee, createAimPoint, predictAim } from './aim';
import { ledgeAhead } from './tactics';
import type { BotBrain } from './brain';
import { hasFeature } from './skill';

// Bot driving: runs every tick and turns the plan made by `think` (brain.ts) into a TankInput.

/** Turret dead zone, radians: no correction below it, so the turret doesn't jitter. */
const TURRET_DEADZONE = 0.004;
/** Pre-fire only once the turret is this close to the spot, radians. */
const PREFIRE_TOLERANCE = 0.03;
const AVOID_TMP = new Float32Array(2);
/** Extra gap kept between hulls when steering around other tanks, meters. */
const AVOID_GAP = 3;
/** cornerCut 1 = turns for the next waypoint this many meters early (snags corners). */
const CORNER_CUT_M = 4;
/** Short hops (b.shortHop) closer than this go in reverse when the spot is behind. */
const SHORT_HOP_M = 9;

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
  const hull = tankHull(world, me);
  const weapon = tankWeapon(world, me);
  const slow = me.slowFactor;
  const turnPerTick = hull.turnRate * slow * DT;

  // Desired turret heading (world angle), recomputed every tick for smooth tracking.
  let aimAngle = b.idleAim;
  const aimAt = b.aimAt;
  if (aimAt && aimAt.alive) {
    const p = predictAim(me, aimAt, weapon, AIM_TMP, hasFeature(b.profile, 'lead'));
    aimAngle = Math.atan2(p.y - me.y, p.x - me.x) + b.aimErr;
  }

  // --- hull ---
  if (b.dodgeMs > 0) b.dodgeMs -= STEP_MS;
  if (b.dodgeMs > 0 && b.backupMs <= 0) {
    // dodge a shell (tactics.senseShell): forward or back, whichever is closer to the dodge direction
    const dot = Math.cos(me.angle) * b.dodgeX + Math.sin(me.angle) * b.dodgeY;
    const dir = dot >= 0 ? 1 : -1;
    const diff = wrapAngle(Math.atan2(b.dodgeY * dir, b.dodgeX * dir) - me.angle);
    input.steer = turnPerTick > 0 ? clamp(diff / (turnPerTick * 4), -1, 1) : 0;
    input.throttle = dir * (Math.abs(diff) < 1 ? 1 : 0.5);
  } else if (b.backupMs > 0) {
    b.backupMs -= STEP_MS;
    input.throttle = -1;
    input.steer = b.backupSteer;
  } else if (b.moveMode === 'path' && b.pathIndex < b.pathLen) {
    let wx = b.path[b.pathIndex * 2]!;
    let wy = b.path[b.pathIndex * 2 + 1]!;
    let d = Math.hypot(wx - me.x, wy - me.y);
    const last = b.pathIndex === b.pathLen - 1;
    // sloppy drivers (low skill) switch to the next waypoint early and cut corners
    const cut = b.carefulMs > 0 ? 0 : b.profile.cornerCut * CORNER_CUT_M;
    const arrive = last ? 1.2 : Math.max(1.5, me.radius) + cut;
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
      // a ram drives through its target (no avoidance)
      const yieldK = b.ramming ? 1 : avoidTanks(world, me, ux, uy, AVOID_TMP);
      if (!b.ramming) {
        ux += AVOID_TMP[0]!;
        uy += AVOID_TMP[1]!;
      }
      let diff = wrapAngle(Math.atan2(uy, ux) - me.angle);
      // a short hop to a spot behind (cover <-> peek): back up instead of turning around
      const back = b.shortHop && b.pathIndex === b.pathLen - 1 && d < SHORT_HOP_M && Math.abs(diff) > 2;
      if (back) diff = wrapAngle(diff + Math.PI);
      input.steer = turnPerTick > 0 ? clamp(diff / (turnPerTick * 4), -1, 1) : 0;
      const ad = Math.abs(diff);
      input.throttle = (ad < 0.5 ? 1 : ad < 1.3 ? 0.45 : 0) * yieldK * (back ? -1 : 1);
      if (b.pathIndex === b.pathLen - 1 && !b.ramming) input.throttle *= clamp(d / 5, 0.35, 1);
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

  // Off the nav grid (a ram, a dodge): never over a ledge / into the void.
  if ((b.ramming || b.dodgeMs > 0) && input.throttle !== 0) {
    const dir = input.throttle > 0 ? 1 : -1;
    if (ledgeAhead(world, me, dir, me.speed)) {
      input.throttle = -dir * 0.5;
      b.dodgeMs = 0;
    }
  }

  // --- turret: rate-controlled, compensating this tick's hull rotation ---
  const hullDelta = input.steer * turnPerTick;
  // skill: a novice turns the turret slower than it could
  const turnK = b.profile.turretSpeed;
  const turretRate = weapon.turretTurnRate * slow * DT;
  const err = wrapAngle(aimAngle - (me.angle + me.turretAngle) - hullDelta);
  if (Math.abs(err) > TURRET_DEADZONE && turretRate > 0) input.turret = clamp(err / turretRate, -turnK, turnK);

  // --- trigger ---
  if (b.wantFire && aimAt) {
    const after = Math.abs(err - input.turret * turretRate);
    // Continuous streams get a little hysteresis so they don't flicker on/off.
    const tol = me.firing ? b.aimTolerance * 1.5 : b.aimTolerance;
    // Sight is judged at thinkHz; re-check on the tick the trigger is pulled, so a
    // target that just slipped behind cover (or a bot that drove behind it) is not shot at.
    input.fire = after <= tol && canSee(world, me, aimAt) && swaySettled(b, me, weapon);
  } else if (b.precharge && me.chargeMs <= 0 && me.reloadMs <= 0) {
    input.fire = true; // Вій from cover: charge now, come out at the end of the charge
  } else if (b.prefiring && !aimAt) {
    input.fire = Math.abs(err - input.turret * turretRate) <= PREFIRE_TOLERANCE;
  }

  setInput(me, input);
}

/**
 * Bots with the lead feature (profile.maxSwayToFire) hold a discrete shot until the hull
 * stops rocking, so it goes where the barrel will be once level. Streams and
 * a charge already under way never wait.
 */
function swaySettled(b: BotBrain, me: TankState, weapon: WeaponConfig): boolean {
  const tol = b.profile.maxSwayToFire;
  if (tol <= 0 || isContinuous(weapon) || me.chargeMs > 0) return true;
  return Math.abs(me.swayPitch) <= tol && Math.abs(me.swayRoll) <= tol;
}
