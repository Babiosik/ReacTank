import { navClear, navDistances, navIndexAt, type NavGrid } from '../bots/nav';
import { groundHeight, type Spawn } from '../map';
import { emitEvent } from './events';
import { EventType, type TankState, type World } from './types';

/**
 * Control points (stage 16b), pure and deterministic. Map points
 * (GridMap.controlPoints) hold a signed capture progress: +1 = fully blue,
 * -1 = fully red, the owner changes only at the ends. Every tick after
 * movement and combat:
 *
 * - tanks of one team in a circle push the progress toward their end at
 *   `1 / cp.captureMs` per ms, faster with more of them (`extraCapperSpeed`
 *   per extra tank, counting at most `maxCappers`);
 * - an enemy point first loses its owner when the progress crosses 0
 *   (neutralized), then the pushing team takes it at its end (captured);
 * - both teams in the circle: the progress freezes; an empty point keeps it;
 * - every `scoreIntervalMs` each held point pays `holdScore` to its owner
 *   (`paid`, read by Match into the team score);
 * - a point is "attacked" while an enemy of its owner is within its radius
 *   + `attackMargin` (no respawn there, sim/spawn.ts).
 *
 * Events (tankId -1, value = point index | team << POINT_TEAM_SHIFT, team =
 * who did it): PointNeutralize, PointCapture.
 */
export const POINT_TEAM_SHIFT = 5;
export const POINT_INDEX_MASK = (1 << POINT_TEAM_SHIFT) - 1;
/** A tank counts as in the circle within this height difference, meters. */
export const POINT_HEIGHT = 3;

export function pointEventIndex(value: number): number {
  return value & POINT_INDEX_MASK;
}
export function pointEventTeam(value: number): number {
  return (value >> POINT_TEAM_SHIFT) & 1;
}

export interface ControlPoint {
  letter: string;
  x: number;
  y: number;
  z: number;
  radius: number;
  /** -1 neutral, 0 blue, 1 red. */
  owner: number;
  /** -1..1: +1 fully blue, -1 fully red. */
  progress: number;
  /** Tanks of each team in the circle this tick. */
  inside: [number, number];
  /** An enemy of the owner is in or near the circle. */
  attacked: boolean;
}

export interface PointSystem {
  /** The round is a control points round. */
  on: boolean;
  /** Frozen (results screen). */
  paused: boolean;
  points: ControlPoint[];
  /** Ms since the last score payout. */
  scoreMs: number;
  /** Team score held points paid this tick [blue, red]. */
  paid: [number, number];
  /** Nav grid of the round (server / offline; null on clients): respawn distances. */
  nav: NavGrid | null;
  /** By point: driving distance from it to every nav cell (empty without nav). */
  dist: Float64Array[];
  /** By point: respawn spots on a ring around its circle, facing the point. */
  spawns: Spawn[][];
}

export function createPointSystem(): PointSystem {
  return { on: false, paused: false, points: [], scoreMs: 0, paid: [0, 0], nav: null, dist: [], spawns: [] };
}

/** Respawn spots need this much clearance (a big hull fits), meters. */
const SPAWN_CLEARANCE = 2;
/** Spacing of respawn spots along a ring, meters. */
const SPAWN_STEP = 2.5;
/** Small radius distance fields are built for (every hull's cells count). */
const DIST_RADIUS = 0.8;

/**
 * Sets up the map's points, all neutral; with the round's nav grid also the
 * respawn data (distance fields, ring spots). False (and stays off) without
 * points. Allocates (round start only).
 */
export function enablePoints(world: World, nav: NavGrid | null = null): boolean {
  const defs = world.map.controlPoints;
  const sys = world.points;
  sys.points = defs.map((d) => ({
    letter: d.letter,
    x: d.x,
    y: d.y,
    z: groundHeight(world.map, d.x, d.y),
    radius: d.radius,
    owner: -1,
    progress: 0,
    inside: [0, 0],
    attacked: false,
  }));
  sys.nav = nav;
  sys.dist = nav ? defs.map((d) => navDistances(nav, [d], DIST_RADIUS)) : [];
  sys.spawns = sys.points.map((p, k) => ringSpawns(world, p, k));
  sys.on = sys.points.length > 0;
  sys.paused = false;
  sys.scoreMs = 0;
  sys.paid[0] = sys.paid[1] = 0;
  return sys.on;
}

/**
 * Spots on rings just outside a point's circle (out to `cp.spawnRing`
 * meters): room for a big hull, about the point's ground height, outside
 * every circle, and (with nav) a short drive from the point, not behind a wall.
 */
function ringSpawns(world: World, p: ControlPoint, k: number): Spawn[] {
  const sys = world.points;
  const nav = sys.nav;
  const out: Spawn[] = [];
  const map = world.map;
  const w = map.width * map.cellSize;
  const h = map.height * map.cellSize;
  for (let d = p.radius + 1.5; d <= p.radius + world.config.cp.spawnRing; d += SPAWN_STEP) {
    const n = Math.max(6, Math.floor((2 * Math.PI * d) / SPAWN_STEP));
    for (let i = 0; i < n; i++) {
      const a = (i / n) * 2 * Math.PI;
      const x = p.x + Math.cos(a) * d;
      const y = p.y + Math.sin(a) * d;
      if (x < SPAWN_CLEARANCE || y < SPAWN_CLEARANCE || x > w - SPAWN_CLEARANCE || y > h - SPAWN_CLEARANCE) continue;
      if (Math.abs(groundHeight(map, x, y) - p.z) > POINT_HEIGHT) continue;
      if (sys.points.some((q) => (q.x - x) ** 2 + (q.y - y) ** 2 < (q.radius + 1) ** 2)) continue;
      if (nav) {
        if (!navClear(nav, x, y, SPAWN_CLEARANCE)) continue;
        const j = navIndexAt(nav, x, y);
        if (j < 0 || !(sys.dist[k]![j]! <= d * 1.6 + 4)) continue;
      }
      out.push({ x, y, angle: Math.atan2(p.y - y, p.x - x) });
    }
  }
  return out;
}

/** Driving distance from (x, y) to point k (straight line without nav; Infinity: unreachable). */
export function pointDistance(world: World, k: number, x: number, y: number): number {
  const sys = world.points;
  const p = sys.points[k]!;
  if (!sys.nav || !sys.dist[k]) return Math.hypot(p.x - x, p.y - y);
  const i = navIndexAt(sys.nav, x, y);
  const v = i < 0 ? Infinity : sys.dist[k]![i]!;
  // off the grid / in a hole (a fall): as the crow flies
  return Number.isFinite(v) ? v : Math.hypot(p.x - x, p.y - y);
}

/** A moving team tank that can take points. */
export function canCapture(t: TankState): boolean {
  return t.alive && !t.isStatic && (t.team === 0 || t.team === 1);
}

/** `t` stands in point `p`'s circle (any team, alive or not: callers filter). */
export function inPoint(p: Readonly<ControlPoint>, t: TankState): boolean {
  const dx = t.x - p.x;
  const dy = t.y - p.y;
  return dx * dx + dy * dy <= p.radius * p.radius && Math.abs(t.z - p.z) <= POINT_HEIGHT;
}

/** Capture speed factor for `n` tanks of one team in a circle (0 for none). */
export function captureSpeed(world: World, n: number): number {
  if (n <= 0) return 0;
  const cfg = world.config.cp;
  return 1 + (Math.min(n, cfg.maxCappers) - 1) * cfg.extraCapperSpeed;
}

/** The team pushing a point this tick (-1: nobody, or both teams in the circle). */
export function pushingTeam(p: Readonly<ControlPoint>): number {
  const a = p.inside[0] > 0;
  const b = p.inside[1] > 0;
  return a === b ? -1 : a ? 0 : 1;
}

/** One tick of point rules (end of stepWorld). Allocation-free. */
export function updatePoints(world: World, dtMs: number): void {
  const sys = world.points;
  sys.paid[0] = sys.paid[1] = 0;
  if (!sys.on || sys.paused) return;
  const cfg = world.config.cp;
  const tanks = world.tanks;
  for (let k = 0; k < sys.points.length; k++) {
    const p = sys.points[k]!;
    p.inside[0] = p.inside[1] = 0;
    p.attacked = false;
    const near = p.radius + cfg.attackMargin;
    for (let i = 0; i < tanks.length; i++) {
      const t = tanks[i]!;
      if (!canCapture(t)) continue;
      if (inPoint(p, t)) p.inside[t.team]!++;
      if (p.owner >= 0 && t.team !== p.owner) {
        const dx = t.x - p.x;
        const dy = t.y - p.y;
        if (dx * dx + dy * dy <= near * near) p.attacked = true;
      }
    }
    const team = pushingTeam(p);
    if (team < 0) continue;
    const dir = team === 0 ? 1 : -1;
    const prev = p.progress;
    if (prev * dir >= 1) continue;
    const next = Math.max(-1, Math.min(1, prev + (dir * dtMs * captureSpeed(world, p.inside[team]!)) / cfg.captureMs));
    p.progress = next;
    // the enemy owner loses the point when the progress crosses 0 toward the pushing team
    if (p.owner === 1 - team && prev * dir < 0 && next * dir >= 0) {
      p.owner = -1;
      emitEvent(world, EventType.PointNeutralize, p.x, p.y, -1, -1, k | (team << POINT_TEAM_SHIFT), '', p.z);
    }
    if (next * dir >= 1 && p.owner !== team) {
      p.progress = dir;
      p.owner = team;
      emitEvent(world, EventType.PointCapture, p.x, p.y, -1, -1, k | (team << POINT_TEAM_SHIFT), '', p.z);
    }
  }
  sys.scoreMs += dtMs;
  while (sys.scoreMs >= cfg.scoreIntervalMs) {
    sys.scoreMs -= cfg.scoreIntervalMs;
    for (const p of sys.points) if (p.owner >= 0) sys.paid[p.owner]! += cfg.holdScore;
  }
}

/** Points a team holds. */
export function heldPoints(world: World, team: number): number {
  let n = 0;
  for (const p of world.points.points) if (p.owner === team) n++;
  return n;
}
