import { groundHeight, type Spawn } from '../map';
import { rngInt } from '../rng';
import { pivotX, pivotY } from './physics';
import { pointDistance } from './points';
import { createRayHit, terrainLineClear } from './raycast';
import type { TankState, World } from './types';

/**
 * Spawn point choice (stage 10a). Candidates are the cells of the team's zone
 * (GridMap.zones). Cells a tank already stands on (hit circles + SPAWN_GAP)
 * are dropped, then the ones an enemy sees. Of the safe rest, one of the
 * SPAWN_TOP farthest from the nearest enemy is picked with world.rng; with no
 * safe cell, the one seen by the fewest enemies (farthest on a tie). Faces
 * the map center (the zone cell's angle). Deterministic for a seed; no
 * allocation (module scratch).
 */

/** Extra clearance between hit circles, meters. */
export const SPAWN_GAP = 1;
/** Random pick among this many best safe cells. */
export const SPAWN_TOP = 3;
/** Eye height of an enemy looking at a candidate: hull height above the ground there. */
const TARGET_Z = 1.2;

const hit = createRayHit();
const order: number[] = [];
const nearest: number[] = [];
const danger: number[] = [];

function occupied(world: World, c: Spawn, radius: number, self: TankState | null): boolean {
  for (const t of world.tanks) {
    if (t === self || !t.alive) continue;
    const r = radius + t.radius + SPAWN_GAP;
    const dx = t.x - c.x;
    const dy = t.y - c.y;
    if (dx * dx + dy * dy < r * r) return true;
  }
  return false;
}

/** Enemies (moving tanks of the other team) that see the point, and the distance to the nearest one. */
function threat(world: World, team: number, c: Spawn, self: TankState | null, i: number): void {
  let seen = 0;
  let near = Infinity;
  const cz = groundHeight(world.map, c.x, c.y) + TARGET_Z;
  for (const t of world.tanks) {
    if (t === self || !t.alive || t.isStatic || t.team === team) continue;
    const d = Math.hypot(t.x - c.x, t.y - c.y);
    if (d < near) near = d;
    if (terrainLineClear(world.map, pivotX(t), pivotY(t), t.z + t.muzzleHeight, c.x, c.y, cz, hit)) seen++;
  }
  danger[i] = seen;
  nearest[i] = near;
}

function byThreat(a: number, b: number): number {
  return danger[a]! - danger[b]! || nearest[b]! - nearest[a]! || a - b;
}

/**
 * Picks a spawn for a tank of `team` with hit radius `radius` and writes it to
 * `out`. `self` (the respawning tank, or null) is ignored as an obstacle and
 * a viewer. Returns false (out untouched) when the team has no zone.
 */
export function pickSpawn(world: World, team: number, radius: number, self: TankState | null, out: Spawn): boolean {
  const zone = team === 0 || team === 1 ? world.map.zones[team] : undefined;
  if (!zone || !zone.length) return false;
  pickFrom(world, team, zone, radius, self, out);
  return true;
}

/** The safe spot choice of pickSpawn over any candidate list (non-empty). */
function pickFrom(world: World, team: number, zone: readonly Spawn[], radius: number, self: TankState | null, out: Spawn): void {
  order.length = 0;
  for (let i = 0; i < zone.length; i++) if (!occupied(world, zone[i]!, radius, self)) order.push(i);
  // Everything taken: still spawn somewhere in the zone (pushes separate the tanks).
  if (!order.length) for (let i = 0; i < zone.length; i++) order.push(i);
  for (const i of order) threat(world, team, zone[i]!, self, i);

  let safe = 0;
  for (const i of order) if (danger[i] === 0) safe++;
  // Least seen first, then farthest from the nearest enemy; index order breaks ties.
  order.sort(byThreat);
  const pick = safe > 0 ? order[rngInt(world.rng, Math.min(SPAWN_TOP, safe))]! : order[0]!;
  const c = zone[pick]!;
  out.x = c.x;
  out.y = c.y;
  out.angle = c.angle;
}

/**
 * Respawn near control points (stage 16b). `TankState.spawnChoice`: SPAWN_AUTO
 * (the default: the own point nearest to where the tank died, by driving
 * distance), SPAWN_BASE (the spawn zone) or a point index. Only an own point
 * nobody attacks (sim/points.ts `attacked`) with room around it can be used;
 * an unusable choice falls back to the default, no usable point to the zone.
 */
export const SPAWN_AUTO = -1;
export const SPAWN_BASE = -2;

/** Point k can take respawns of `team`: held by it, not attacked, has ring spots. */
export function pointSpawnable(world: World, team: number, k: number): boolean {
  const sys = world.points;
  const p = sys.points[k];
  return !!p && sys.on && p.owner === team && !p.attacked && (sys.spawns[k]?.length ?? 0) > 0;
}

/** The own usable point nearest (driving) to (x, y), or -1. */
export function nearestSpawnPoint(world: World, team: number, x: number, y: number): number {
  let best = -1;
  let bestD = Infinity;
  const n = world.points.points.length;
  for (let k = 0; k < n; k++) {
    if (!pointSpawnable(world, team, k)) continue;
    const d = pointDistance(world, k, x, y);
    if (d < bestD || best < 0) {
      best = k;
      bestD = d;
    }
  }
  return best;
}

/** Where `tank` respawns now: a point index, or -1 for the spawn zone. Its position is where it died. */
export function respawnPoint(world: World, tank: TankState): number {
  if (!world.points.on || tank.isStatic) return -1;
  const c = tank.spawnChoice;
  if (c === SPAWN_BASE) return -1;
  if (c >= 0 && pointSpawnable(world, tank.team, c)) return c;
  return nearestSpawnPoint(world, tank.team, tank.x, tank.y);
}

/** Respawn spot for `tank` (zone or control point), written to `tank.spawn`. */
export function pickRespawn(world: World, tank: TankState): void {
  const k = respawnPoint(world, tank);
  if (k >= 0) pickFrom(world, tank.team, world.points.spawns[k]!, tank.radius, tank, tank.spawn);
  else pickSpawn(world, tank.team, tank.radius, tank, tank.spawn);
}

/** Respawn delay: `respawnMs`, longer in control points (time to pick a place). */
export function respawnDelay(world: World): number {
  return world.config.respawnMs + (world.points.on ? world.config.cp.respawnExtraMs : 0);
}

/** True if any moving enemy of `team` sees the point (tests, debug). */
export function spawnSeen(world: World, team: number, x: number, y: number): boolean {
  const cz = groundHeight(world.map, x, y) + TARGET_Z;
  for (const t of world.tanks) {
    if (!t.alive || t.isStatic || t.team === team) continue;
    if (terrainLineClear(world.map, pivotX(t), pivotY(t), t.z + t.muzzleHeight, x, y, cz, hit)) return true;
  }
  return false;
}
