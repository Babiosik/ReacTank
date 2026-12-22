import { carriedFlag, FlagPhase, type Flag } from '../sim/flags';
import { groundHeight } from '../map';
import { canCapture, heldPoints, inPoint, type ControlPoint } from '../sim/points';
import type { TankState, World } from '../sim/types';
import { navClear, navRadius, wallDistance, type NavGrid } from './nav';
import { hasFeature, type BotProfile } from './skill';

/**
 * Capture the flag goals of a bot (stage 16a). Bots know where both flags are
 * (the HUD shows every player the same). Pure: picks a goal point; the brain
 * drives there and keeps shooting whatever it sees.
 *
 * From rank 1: carry the enemy flag home, go steal it, pick it up when it lies
 * near. Higher ranks (features, `BOT_FEATURE_MODE`): return the own dropped
 * flag (ctfRecover), defenders guard the base (ctfDefend), hunt the enemy
 * carrier (ctfIntercept), ride along with the own carrier (ctfEscort), the
 * carrier drives around enemies (ctfRoute).
 */
export type CtfGoal = '' | 'home' | 'steal' | 'pickup' | 'recover' | 'defend' | 'intercept' | 'escort' | 'detour' | CpGoal;
/** Control points goals (stage 16b, planCp): stand in a point to take it, run back to an own point under attack, guard own points. */
export type CpGoal = 'take' | 'retake' | 'guard';
export type CtfRole = 'attack' | 'defend';

/** A dropped enemy flag this close is worth a detour for anyone, meters. */
export const PICKUP_RANGE = 30;
/** Defenders stay within this distance of their base, meters. */
export const DEFEND_RADIUS = 12;
/** ctfRecover: attackers farther than this from their dropped flag leave it to the others, meters. */
export const RECOVER_RANGE = 45;
/** At most this many escorts per carrier (the nearest ones). */
export const ESCORTS = 2;
/** Escorts keep about this far from the carrier, meters. */
export const ESCORT_GAP = 7;
/** Carrier route: enemies this close to the way home make it look for a detour, meters. */
export const ROUTE_THREAT = 22;
/** Attackers this close to the enemy flag dash for it (x 1..2 by aggression), meters. */
export const STEAL_DASH = 22;
/** Share of each team's bots that defend (the most cautious ones). */
export const DEFEND_SHARE = 0.35;

export interface CtfPlan {
  goal: CtfGoal;
  /** Overrides fighting movement (the carrier, a flag to grab / return, the enemy carrier, a point to stand in). */
  urgent: boolean;
  x: number;
  y: number;
  /** Area a defender roams ('defend' / 'guard'): center and radius. */
  ax: number;
  ay: number;
  ar: number;
  /** Control points: index of the point the goal is about (-1: none). */
  point: number;
}

export function createCtfPlan(): CtfPlan {
  return { goal: '', urgent: false, x: 0, y: 0, ax: 0, ay: 0, ar: 0, point: -1 };
}

/** Minimal bot view the planner needs (a BotBrain fits). */
export interface CtfBot {
  tank: TankState;
  profile: BotProfile;
  role: CtfRole;
  /** Detour waypoint of a carrier (ctfRoute); NaN = none. */
  detourX: number;
  detourY: number;
}

function tankById(world: World, id: number): TankState | null {
  for (const t of world.tanks) if (t.id === id) return t;
  return null;
}

function set(out: CtfPlan, goal: CtfGoal, urgent: boolean, x: number, y: number): CtfGoal {
  out.goal = goal;
  out.urgent = urgent;
  out.x = x;
  out.y = y;
  return goal;
}

/**
 * The goal of bot `b` this think (writes `out`; '' = no objective: fight /
 * patrol as in team deathmatch).
 */
export function planCtf(world: World, nav: NavGrid, b: CtfBot, out: CtfPlan): CtfGoal {
  out.goal = '';
  out.urgent = false;
  const fs = world.flags;
  const me = b.tank;
  if (!fs.on || fs.paused || !me.alive || (me.team !== 0 && me.team !== 1)) return '';
  const p = b.profile;
  const own = fs.flags[me.team]!;
  const enemy = fs.flags[1 - me.team]!;
  const dOwn = Math.hypot(own.x - me.x, own.y - me.y);
  const dEnemy = Math.hypot(enemy.x - me.x, enemy.y - me.y);

  // carrying: home (around enemies with ctfRoute); own flag lying out there: go return it first (ctfRecover)
  if (carriedFlag(world, me)) {
    if (own.phase === FlagPhase.Dropped && hasFeature(p, 'ctfRecover')) return set(out, 'recover', true, own.x, own.y);
    if (hasFeature(p, 'ctfRoute') && detour(world, nav, b, own)) return set(out, 'detour', true, b.detourX, b.detourY);
    return set(out, 'home', true, own.baseX, own.baseY);
  }
  b.detourX = NaN;
  // own flag on the ground: return it (ctfRecover: defenders and whoever is within RECOVER_RANGE; anyone when it lies close)
  const recoverer = hasFeature(p, 'ctfRecover') && (b.role === 'defend' || dOwn < RECOVER_RANGE);
  if (own.phase === FlagPhase.Dropped && (recoverer || dOwn < PICKUP_RANGE * 0.5)) return set(out, 'recover', true, own.x, own.y);
  // the enemy has our flag: hunt the carrier
  if (own.phase === FlagPhase.Carried && hasFeature(p, 'ctfIntercept')) {
    const c = tankById(world, own.carrierId);
    if (c && c.alive) {
      // cut it off: a point between the carrier and its base, nearer the carrier
      const toX = enemy.baseX - c.x;
      const toY = enemy.baseY - c.y;
      const len = Math.hypot(toX, toY) || 1;
      const ahead = Math.min(len, Math.max(0, Math.hypot(c.x - me.x, c.y - me.y) * 0.4));
      return set(out, 'intercept', true, c.x + (toX / len) * ahead, c.y + (toY / len) * ahead);
    }
  }
  // enemy flag lying near: grab it
  if (enemy.phase === FlagPhase.Dropped && dEnemy < PICKUP_RANGE) return set(out, 'pickup', true, enemy.x, enemy.y);
  const defender = b.role === 'defend' && hasFeature(p, 'ctfDefend');
  if (defender) {
    const db = Math.hypot(own.baseX - me.x, own.baseY - me.y);
    out.ax = own.baseX;
    out.ay = own.baseY;
    out.ar = DEFEND_RADIUS;
    return set(out, 'defend', false, db > DEFEND_RADIUS ? own.baseX : me.x, db > DEFEND_RADIUS ? own.baseY : me.y);
  }
  // a teammate carries the enemy flag: the nearest ESCORTS ride along while the own flag is safe (ctfEscort)
  if (enemy.phase === FlagPhase.Carried && own.phase === FlagPhase.Base && hasFeature(p, 'ctfEscort')) {
    const c = tankById(world, enemy.carrierId);
    if (c && c.alive && c !== me && closerAllies(world, me, c) < ESCORTS) {
      // ahead of the carrier on its way home, a bit to the side: clears the way, never blocks it
      const hx = own.baseX - c.x;
      const hy = own.baseY - c.y;
      const len = Math.hypot(hx, hy) || 1;
      const ux = hx / len;
      const uy = hy / len;
      const side = me.id % 2 === 0 ? 1 : -1;
      const ahead = Math.min(ESCORT_GAP, len);
      let x = c.x + ux * ahead - uy * side * ESCORT_GAP * 0.7;
      let y = c.y + uy * ahead + ux * side * ESCORT_GAP * 0.7;
      if (!navClear(nav, x, y, navRadius(me) + 0.3)) {
        x = c.x + ux * ahead;
        y = c.y + uy * ahead;
      }
      return set(out, 'escort', false, x, y);
    }
  }
  // steal: near the flag (reckless bots: from farther) it is a dash, shooting on the move
  if (enemy.phase === FlagPhase.Base || enemy.phase === FlagPhase.Dropped) return set(out, 'steal', dEnemy < STEAL_DASH + STEAL_DASH * p.aggression, enemy.x, enemy.y);
  return '';
}

/** Living allies of `me` (not `me`, not `c`) closer to `c` than `me` is. */
function closerAllies(world: World, me: TankState, c: TankState): number {
  const d = Math.hypot(c.x - me.x, c.y - me.y);
  let n = 0;
  for (const o of world.tanks) {
    if (o === me || o === c || !o.alive || o.team !== me.team || o.isStatic) continue;
    if (Math.hypot(c.x - o.x, c.y - o.y) < d) n++;
  }
  return n;
}

/**
 * Carrier with ctfRoute: when enemies stand near the straight way home, a
 * waypoint to the side away from them (kept until reached). True = drive to
 * b.detourX / Y.
 */
function detour(world: World, nav: NavGrid, b: CtfBot, own: Flag): boolean {
  const me = b.tank;
  if (Number.isFinite(b.detourX)) {
    if (Math.hypot(b.detourX - me.x, b.detourY - me.y) > 4) return true;
    b.detourX = NaN;
  }
  const hx = own.baseX - me.x;
  const hy = own.baseY - me.y;
  const home = Math.hypot(hx, hy);
  if (home < 15) return false;
  const ux = hx / home;
  const uy = hy / home;
  // enemies near the first stretch of the way home
  let side = 0;
  let threats = 0;
  for (const o of world.tanks) {
    if (!o.alive || o.team === me.team || o.isStatic) continue;
    const ox = o.x - me.x;
    const oy = o.y - me.y;
    const along = ox * ux + oy * uy;
    if (along < 0 || along > Math.min(home, 40)) continue;
    const across = -ox * uy + oy * ux;
    if (Math.abs(across) > ROUTE_THREAT) continue;
    threats++;
    side += across >= 0 ? 1 : -1;
  }
  if (!threats) return false;
  const away = side >= 0 ? -1 : 1;
  const r = navRadius(me) + 0.3;
  for (const off of [16, 11, 22]) {
    for (const s of [away, -away]) {
      const fwd = Math.min(home * 0.5, 20);
      const x = me.x + ux * fwd - uy * off * s;
      const y = me.y + uy * fwd + ux * off * s;
      if (!navClear(nav, x, y, r)) continue;
      b.detourX = x;
      b.detourY = y;
      return true;
    }
  }
  return false;
}

/**
 * Attack / defence roles of one team's bots, spread evenly by aggression: the
 * most cautious `share` defend (DEFEND_SHARE in capture the flag,
 * CP_DEFEND_SHARE in control points), the reckless ones attack.
 */
export function assignCtfRoles(bots: readonly CtfBot[], share = DEFEND_SHARE): void {
  for (const team of [0, 1]) {
    const mine = bots.filter((b) => b.tank.team === team).sort((a, c) => a.profile.aggression - c.profile.aggression || a.tank.id - c.tank.id);
    const defenders = Math.round(mine.length * share);
    mine.forEach((b, i) => (b.role = i < defenders ? 'defend' : 'attack'));
  }
}

// ============================================================ control points

/** cpRetake: own points under attack within this distance pull the bot back, meters. */
export const RETAKE_RANGE = 60;
/** Point goals turn urgent (stand in the circle, fight from there) this far outside the circle, meters. */
export const POINT_DASH = 10;
/** cpSpread: each ally beyond what speeds up a capture makes an empty point this many meters "farther". */
export const SPREAD_COST = 22;
/** cpValue: each enemy at a point makes it this many meters "farther"; an enemy point costs this much more than a neutral one. */
export const ENEMY_COST = 12;
export const OWNED_COST = 8;
/** A bot sticks to the point it is heading for unless another one is this many meters "nearer". */
export const POINT_STICK = 20;
/** Share of each team's bots that defend in control points (the most cautious ones). */
export const CP_DEFEND_SHARE = 0.25;

/** Worth standing in: not ours yet, or ours with an enemy in the circle (freezing it keeps it). Topping up an own point gains nothing. */
function worthStanding(p: Readonly<ControlPoint>, team: number): boolean {
  return p.owner !== team || p.inside[1 - team]! > 0;
}

function countNear(world: World, me: TankState, p: Readonly<ControlPoint>, r: number, ally: boolean): number {
  let n = 0;
  for (const o of world.tanks) {
    if (o === me || !canCapture(o) || (o.team === me.team) !== ally) continue;
    if ((o.x - p.x) ** 2 + (o.y - p.y) ** 2 <= r * r) n++;
  }
  return n;
}

/**
 * Where in a circle bot `me` stands: its own spot (spread by tank id, so
 * allies don't stack); cpCover picks the spot of 8 with an obstacle closest.
 */
function pointSpot(world: World, nav: NavGrid, b: CtfBot, p: Readonly<ControlPoint>, out: CtfPlan): void {
  const me = b.tank;
  const r = navRadius(me) + 0.3;
  let bx = p.x;
  let by = p.y;
  if (hasFeature(b.profile, 'cpCover')) {
    let best = Infinity;
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + me.id;
      const x = p.x + Math.cos(a) * p.radius * 0.6;
      const y = p.y + Math.sin(a) * p.radius * 0.6;
      // same level as the point (a spot off a plateau edge is outside the circle), not jammed into the wall
      if (!navClear(nav, x, y, r + 0.5) || Math.abs(groundHeight(world.map, x, y) - p.z) > 0.5) continue;
      // cover close by, and not the spot an ally already stands on (a crowd is one big target)
      let w = wallDistance(world.map, x, y, p.radius * 2);
      for (const o of world.tanks) if (o !== me && o.alive && o.team === me.team && (o.x - x) ** 2 + (o.y - y) ** 2 < 16) w += 4;
      if (w < best) {
        best = w;
        bx = x;
        by = y;
      }
    }
  } else {
    const a = me.id * 2.39996;
    const x = p.x + Math.cos(a) * p.radius * 0.45;
    const y = p.y + Math.sin(a) * p.radius * 0.45;
    if (navClear(nav, x, y, r)) {
      bx = x;
      by = y;
    }
  }
  out.x = bx;
  out.y = by;
}

function pointGoal(world: World, nav: NavGrid, b: CtfBot, k: number, goal: CpGoal, out: CtfPlan): CtfGoal {
  const p = world.points.points[k]!;
  const me = b.tank;
  const d = Math.hypot(p.x - me.x, p.y - me.y);
  out.goal = goal;
  out.point = k;
  out.ax = p.x;
  out.ay = p.y;
  out.ar = p.radius + 4;
  if (goal === 'guard') {
    out.urgent = false;
    out.x = p.x;
    out.y = p.y;
    return goal;
  }
  out.urgent = d < p.radius + POINT_DASH;
  pointSpot(world, nav, b, p, out);
  return goal;
}

/**
 * Control points goal of bot `b` this think (stage 16b; writes `out`, '' =
 * fight / patrol as in team deathmatch). From rank 1: stay in a circle the
 * team still has to take, else drive to the nearest such point (novices
 * spread a little at random). Features: points by value (cpValue), back to
 * an own point under attack (cpRetake), defenders guard own points
 * (cpDefend), spread over the points (cpSpread), a spot with cover in the
 * circle (cpCover, pointSpot).
 */
export function planCp(world: World, nav: NavGrid, b: CtfBot, out: CtfPlan): CtfGoal {
  const prev = out.goal === 'take' ? out.point : -1;
  out.goal = '';
  out.urgent = false;
  out.point = -1;
  const ps = world.points;
  const me = b.tank;
  if (!ps.on || ps.paused || !me.alive || (me.team !== 0 && me.team !== 1)) return '';
  const pts = ps.points;
  const team = me.team;
  const p = b.profile;
  // standing in a point the team still has to take (or one the enemy contests): stay there
  for (let k = 0; k < pts.length; k++) {
    const pt = pts[k]!;
    if (inPoint(pt, me) && worthStanding(pt, team)) return pointGoal(world, nav, b, k, 'take', out);
  }
  // an own point the enemy is taking: back there
  if (hasFeature(p, 'cpRetake')) {
    let best = -1;
    let bestD = RETAKE_RANGE;
    for (let k = 0; k < pts.length; k++) {
      const pt = pts[k]!;
      if (pt.owner !== team || pt.inside[1 - team] === 0) continue;
      const d = Math.hypot(pt.x - me.x, pt.y - me.y);
      if (d < bestD) {
        best = k;
        bestD = d;
      }
    }
    if (best >= 0) return pointGoal(world, nav, b, best, 'retake', out);
  }
  // defenders: the own point at risk (attacked first, else the nearest) — only while the team
  // leads on points; level or behind, everyone attacks
  if (b.role === 'defend' && hasFeature(p, 'cpDefend') && heldPoints(world, team) > heldPoints(world, 1 - team)) {
    let best = -1;
    let bestS = Infinity;
    for (let k = 0; k < pts.length; k++) {
      const pt = pts[k]!;
      if (pt.owner !== team) continue;
      const s = Math.hypot(pt.x - me.x, pt.y - me.y) - (pt.attacked ? 100 : 0) + SPREAD_COST * Math.max(0, countNear(world, me, pt, pt.radius + 6, true) - 1);
      if (s < bestS) {
        best = k;
        bestS = s;
      }
    }
    if (best >= 0) {
      return pointGoal(world, nav, b, best, pts[best]!.inside[1 - team]! > 0 ? 'take' : 'guard', out);
    }
  }
  // the point to take
  const value = hasFeature(p, 'cpValue');
  const spread = hasFeature(p, 'cpSpread');
  let best = -1;
  let bestS = Infinity;
  for (let k = 0; k < pts.length; k++) {
    const pt = pts[k]!;
    if (pt.owner === team) continue;
    let s = Math.hypot(pt.x - me.x, pt.y - me.y);
    if (value) {
      s += (pt.owner === 1 - team ? OWNED_COST : 0) + ENEMY_COST * countNear(world, me, pt, pt.radius + 12, false);
      s -= 10 * Math.max(0, pt.progress * (team === 0 ? 1 : -1));
    } else {
      // novices: a little at random (by tank, changing every ~20 s), not all to the same point
      s += ((me.id * 37 + k * 53 + (world.tick / 600 | 0) * 17) % 41) * (1 - p.skill);
    }
    // an empty point needs no more tanks than speed up its capture: the rest go elsewhere (a defended one needs the crowd)
    if (spread && countNear(world, me, pt, pt.radius + 12, false) === 0) {
      s += SPREAD_COST * Math.max(0, countNear(world, me, pt, pt.radius + 20, true) - world.config.cp.maxCappers + 1);
    }
    // no dithering between two points
    if (k === prev) s -= POINT_STICK;
    if (s < bestS) {
      best = k;
      bestS = s;
    }
  }
  if (best >= 0) return pointGoal(world, nav, b, best, 'take', out);
  // everything is ours: guard the nearest attacked point, else fight
  for (let k = 0; k < pts.length; k++) if (pts[k]!.attacked) return pointGoal(world, nav, b, k, 'guard', out);
  return '';
}
