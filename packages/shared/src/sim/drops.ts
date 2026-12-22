import { createNavGrid, reachableCells } from '../bots/nav';
import type { DropsConfig, DropTypeConfig } from '../config';
import { applyBuff, clearBuffs } from './buffs';
import { DT } from '../constants';
import { groundHeight, isVoidCell, type GridMap } from '../map';
import { rngInt, rngNext } from '../rng';
import { emitEvent } from './events';
import { EventType, type TankState, type World } from './types';

/**
 * Supply drops (stage 12b), pure and deterministic (world.rng only).
 *
 * A drop goes Warn (marker on the ground; the event types are announced) →
 * Fall (parachute) → Ground (lies `lifeMs`) → picked up by the first live
 * moving tank whose circle touches it, or gone. Regular types share one timer
 * (`intervalMs` ±50 %, picked by weight), event types (the treasure) another
 * (`eventIntervalMs` ±50 %, one at a time). Landing spots are precomputed per
 * map: nav cells with room around them, reachable from both spawn zones, not
 * in or next to a zone; a spot under / near a tank is skipped at drop time.
 *
 * Only Match turns drops on (server; offline has none). Crystals a pickup
 * gives are decided by the stats hook (accounts get them, guests / bots
 * nothing): its answer becomes the DropPickup event's value. A buff (stage
 * 12c) goes to the taker (sim/buffs.ts); a heal repairs a share of max HP
 * (event value = HP restored) and can't be taken at full HP: the box stays,
 * statuses and buffs are untouched. No allocation
 * per tick: the pool is fixed, the spot table is rebuilt only for a new map /
 * clearance and the type lists only for a new config object.
 */

export const DropPhase = { Free: 0, Warn: 1, Fall: 2, Ground: 3 } as const;
export type DropPhaseId = (typeof DropPhase)[keyof typeof DropPhase];

/** Pool size (snapshot sends at most this many). */
export const MAX_DROPS = 16;
/** Radius of the hull used for the reachability test, meters. */
const REACH_R = 1.5;
/** Ground this close to a spawn zone cell (meters, Chebyshev) is no landing spot. */
const ZONE_MARGIN_M = 4;
/** Tries to find a spot clear of tanks before the drop is postponed. */
const SPOT_TRIES = 12;
/** Postponement when no spot is free, ms. */
const RETRY_MS = 1000;

export interface Drop {
  phase: DropPhaseId;
  /** Index into dropTypeIds(config.drops) (wire type). */
  type: number;
  /** Increments for every new drop (lets the client tell boxes in the same slot apart). */
  id: number;
  x: number;
  y: number;
  /** Ground height of the landing spot. */
  z: number;
  /** Time left in the current phase, ms. */
  ms: number;
}

export interface DropSystem {
  on: boolean;
  pool: Drop[];
  /** Regular / event timers, ms. */
  nextMs: number;
  nextEventMs: number;
  seq: number;
  /** Candidate landing spots (x, y pairs) and their count. */
  spots: Float32Array;
  spotCount: number;
  spotsFor: GridMap | null;
  spotsClearance: number;
  /** Type lists of `typesFor` (rebuilt on a config change). */
  typesFor: DropsConfig | null;
  typeIds: string[];
  regular: number[];
  events: number[];
}

export function createDropSystem(): DropSystem {
  const pool: Drop[] = [];
  for (let i = 0; i < MAX_DROPS; i++) pool.push({ phase: DropPhase.Free, type: 0, id: 0, x: 0, y: 0, z: 0, ms: 0 });
  return {
    on: false, pool, nextMs: 0, nextEventMs: 0, seq: 0,
    spots: new Float32Array(0), spotCount: 0, spotsFor: null, spotsClearance: -1,
    typesFor: null, typeIds: [], regular: [], events: [],
  };
}

/** Turns drops on (round start): timers from the config, pool empty. */
export function enableDrops(world: World): void {
  const d = world.drops;
  d.on = true;
  for (const p of d.pool) p.phase = DropPhase.Free;
  refreshTypes(d, world.config.drops);
  const c = world.config.drops;
  d.nextMs = jitter(world, c.intervalMs);
  d.nextEventMs = jitter(world, c.eventIntervalMs);
}

/** Turns drops off and clears every box (round end). */
export function disableDrops(world: World): void {
  const d = world.drops;
  d.on = false;
  for (const p of d.pool) p.phase = DropPhase.Free;
  for (const t of world.tanks) clearBuffs(t);
}

function jitter(world: World, mean: number): number {
  return mean * (0.5 + rngNext(world.rng));
}

function refreshTypes(d: DropSystem, c: DropsConfig): void {
  if (d.typesFor === c) return;
  d.typesFor = c;
  d.typeIds = Object.keys(c.types);
  d.regular = [];
  d.events = [];
  d.typeIds.forEach((id, i) => {
    const t = c.types[id]!;
    if (t.weight > 0) (t.event ? d.events : d.regular).push(i);
  });
}

/** Builds the landing spot table of a map (allocates; once per map / clearance). */
export function buildDropSpots(map: GridMap, clearance: number): Float32Array {
  const nav = createNavGrid(map);
  const reach0 = reachableCells(nav, map.zones[0], REACH_R);
  const reach1 = reachableCells(nav, map.zones[1], REACH_R);
  const zone = new Uint8Array(map.width * map.height);
  const margin = Math.ceil(ZONE_MARGIN_M / map.cellSize - 1e-9);
  for (const team of map.zones) {
    for (const s of team) {
      const cx = Math.floor(s.x / map.cellSize);
      const cy = Math.floor(s.y / map.cellSize);
      for (let y = cy - margin; y <= cy + margin; y++) {
        for (let x = cx - margin; x <= cx + margin; x++) {
          if (x >= 0 && y >= 0 && x < map.width && y < map.height) zone[y * map.width + x] = 1;
        }
      }
    }
  }
  const out: number[] = [];
  const both = map.zones[0].length > 0 && map.zones[1].length > 0;
  for (let i = 0; i < nav.width * nav.height; i++) {
    if (nav.clearance[i]! < clearance) continue;
    if (!reach0[i] && !reach1[i]) continue;
    if (both && !(reach0[i] && reach1[i])) continue;
    const x = ((i % nav.width) + 0.5) * nav.cellSize;
    const y = (Math.floor(i / nav.width) + 0.5) * nav.cellSize;
    if (zone[Math.floor(y / map.cellSize) * map.width + Math.floor(x / map.cellSize)]) continue;
    if (nearVoid(map, Math.floor(x / map.cellSize), Math.floor(y / map.cellSize))) continue;
    out.push(x, y);
  }
  return new Float32Array(out);
}

/** A hole / void cell within one cell (stage 14: drops never land in or right next to a hole). */
function nearVoid(map: GridMap, cx: number, cy: number): boolean {
  for (let y = cy - 1; y <= cy + 1; y++) for (let x = cx - 1; x <= cx + 1; x++) if (isVoidCell(map, x, y)) return true;
  return false;
}

function ensureSpots(world: World): void {
  const d = world.drops;
  const c = world.config.drops.clearance;
  if (d.spotsFor === world.map && d.spotsClearance === c) return;
  d.spots = buildDropSpots(world.map, c);
  d.spotCount = d.spots.length >> 1;
  d.spotsFor = world.map;
  d.spotsClearance = c;
}

/** True if no live tank or other box is within `room` of (x, y). */
function spotFree(world: World, x: number, y: number, room: number): boolean {
  for (const t of world.tanks) {
    if (!t.alive) continue;
    const r = room + t.radius;
    const dx = t.x - x;
    const dy = t.y - y;
    if (dx * dx + dy * dy < r * r) return false;
  }
  for (const p of world.drops.pool) {
    if (p.phase === DropPhase.Free) continue;
    const dx = p.x - x;
    const dy = p.y - y;
    if (dx * dx + dy * dy < room * room * 4) return false;
  }
  return true;
}

/**
 * Picks a landing spot and starts a drop of type `type`. False when there is
 * no free slot / spot (the caller retries later).
 */
export function spawnDrop(world: World, type: number): boolean {
  const d = world.drops;
  ensureSpots(world);
  if (d.spotCount === 0) return false;
  let slot: Drop | null = null;
  for (const p of d.pool) {
    if (p.phase === DropPhase.Free) {
      slot = p;
      break;
    }
  }
  if (!slot) return false;
  const cfg = world.config.drops;
  const t = cfg.types[d.typeIds[type]!]!;
  const room = cfg.clearance + t.size;
  for (let k = 0; k < SPOT_TRIES; k++) {
    const i = rngInt(world.rng, d.spotCount);
    const x = d.spots[i * 2]!;
    const y = d.spots[i * 2 + 1]!;
    if (!spotFree(world, x, y, room)) continue;
    d.seq = (d.seq + 1) & 0xffff;
    slot.phase = DropPhase.Warn;
    slot.type = type;
    slot.id = d.seq;
    slot.x = x;
    slot.y = y;
    slot.z = groundHeight(world.map, x, y);
    slot.ms = t.announceMs;
    if (t.announce) emitEvent(world, EventType.DropAnnounce, x, y, -1, type + 1, t.content.crystals, '', slot.z);
    return true;
  }
  return false;
}

function pickByWeight(world: World, list: readonly number[]): number {
  const c = world.config.drops;
  const ids = world.drops.typeIds;
  let sum = 0;
  for (const i of list) sum += c.types[ids[i]!]!.weight;
  let r = rngNext(world.rng) * sum;
  for (const i of list) {
    r -= c.types[ids[i]!]!.weight;
    if (r < 0) return i;
  }
  return list[list.length - 1]!;
}

function countActive(world: World, event: boolean): number {
  const d = world.drops;
  const c = world.config.drops;
  let n = 0;
  for (const p of d.pool) if (p.phase !== DropPhase.Free && c.types[d.typeIds[p.type]!]!.event === event) n++;
  return n;
}

/** Can tank `t` take a box of type `type` lying at (x, y)? A medkit needs missing HP. */
function touches(t: TankState, x: number, y: number, type: DropTypeConfig): boolean {
  if (!t.alive || t.isStatic) return false;
  if (type.content.heal && t.hp >= t.maxHp) return false;
  const r = t.radius + type.size * 0.5;
  const dx = t.x - x;
  const dy = t.y - y;
  return dx * dx + dy * dy <= r * r;
}

/** One tick of the drops (called from stepWorld after movement). */
export function updateDrops(world: World): void {
  const d = world.drops;
  if (!d.on) return;
  const cfg = world.config.drops;
  refreshTypes(d, cfg);
  const dtMs = DT * 1000;

  if (cfg.enabled) {
    d.nextMs -= dtMs;
    if (d.nextMs <= 0) {
      const ok = d.regular.length > 0 && countActive(world, false) < cfg.maxActive && spawnDrop(world, pickByWeight(world, d.regular));
      d.nextMs = ok || d.regular.length === 0 ? jitter(world, cfg.intervalMs) : RETRY_MS;
    }
    d.nextEventMs -= dtMs;
    if (d.nextEventMs <= 0) {
      const ok = d.events.length > 0 && countActive(world, true) === 0 && spawnDrop(world, pickByWeight(world, d.events));
      d.nextEventMs = ok || d.events.length === 0 ? jitter(world, cfg.eventIntervalMs) : RETRY_MS;
    }
  }

  const tanks = world.tanks;
  for (const p of d.pool) {
    if (p.phase === DropPhase.Free) continue;
    const t = cfg.types[d.typeIds[p.type]!];
    if (!t) {
      p.phase = DropPhase.Free; // type list changed under it (hot reload)
      continue;
    }
    p.ms -= dtMs;
    if (p.phase === DropPhase.Warn) {
      if (p.ms <= 0) {
        p.phase = DropPhase.Fall;
        p.ms = t.fallMs;
      }
      continue;
    }
    if (p.phase === DropPhase.Fall) {
      if (p.ms <= 0) {
        p.phase = DropPhase.Ground;
        p.ms = t.lifeMs;
        emitEvent(world, EventType.DropLand, p.x, p.y, -1, p.type + 1, 0, '', p.z);
      }
      continue;
    }
    // on the ground: the first tank in world order takes it (two at once -> one gets it)
    let taker: TankState | null = null;
    for (let i = 0; i < tanks.length; i++) {
      if (touches(tanks[i]!, p.x, p.y, t)) {
        taker = tanks[i]!;
        break;
      }
    }
    if (taker) {
      const credited = world.stats ? world.stats.pickup(taker, p.type, t.content.crystals) : 0;
      let value = credited;
      if (t.content.buff) applyBuff(taker, t.content.buff, p.type);
      if (t.content.heal) {
        const before = taker.hp;
        taker.hp = Math.min(taker.maxHp, taker.hp + taker.maxHp * t.content.heal.fraction);
        value = taker.hp - before;
      }
      emitEvent(world, EventType.DropPickup, p.x, p.y, taker.id, p.type + 1, value, '', p.z);
      p.phase = DropPhase.Free;
    } else if (p.ms <= 0) {
      p.phase = DropPhase.Free;
      world.stats?.dropExpired(p.type);
    }
  }
}
