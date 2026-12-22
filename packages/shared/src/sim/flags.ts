import { groundHeight } from '../map';
import { emitEvent } from './events';
import { EventType, type TankState, type World } from './types';

/**
 * Capture the flag (stage 16a), pure and deterministic. Each team has a flag
 * on its base (map mode objects -> GridMap.flagBases). Rules, every tick
 * after movement and combat:
 *
 * - an enemy tank driving within `ctf.pickupRadius` of a flag on its base or
 *   on the ground takes it (one flag per tank);
 * - the carrier dies -> the flag drops where it died; it fell into the void
 *   (or died over a hole) -> the flag goes straight home;
 * - an own tank touching its dropped flag returns it; untouched for
 *   `ctf.autoReturnMs` it returns by itself;
 * - a carrier reaching its own base while its own flag is there captures.
 *
 * Events (value = flag team | FLAG_* bits, tankId = the tank involved or -1):
 * FlagTake (FLAG_FROM_BASE = stolen off the base), FlagDrop (sourceId = the
 * credited killer of the carrier, or -1), FlagReturn (tankId -1 = by itself,
 * FLAG_VOID = after a fall), FlagCapture (value = the captured flag's team).
 */
export const FlagPhase = { Off: 0, Base: 1, Carried: 2, Dropped: 3 } as const;
export type FlagPhaseId = (typeof FlagPhase)[keyof typeof FlagPhase];

export const FLAG_FROM_BASE = 2;
export const FLAG_VOID = 4;
/** Team of a flag event's value. */
export function flagEventTeam(value: number): number {
  return value & 1;
}

/** A flag counts as touched within this height difference, meters. */
const PICKUP_HEIGHT = 3;

export interface Flag {
  team: number;
  phase: FlagPhaseId;
  /** Carrier tank id (-1: none). */
  carrierId: number;
  x: number;
  y: number;
  z: number;
  baseX: number;
  baseY: number;
  baseZ: number;
  /** Dropped: ms left until it returns by itself. */
  returnMs: number;
}

export interface FlagSystem {
  /** The round is a capture the flag round (both bases exist). */
  on: boolean;
  /** Frozen (results screen): nothing is picked up or returned. */
  paused: boolean;
  flags: [Flag, Flag];
}

function createFlag(team: number): Flag {
  return { team, phase: FlagPhase.Off, carrierId: -1, x: 0, y: 0, z: 0, baseX: 0, baseY: 0, baseZ: 0, returnMs: 0 };
}

export function createFlagSystem(): FlagSystem {
  return { on: false, paused: false, flags: [createFlag(0), createFlag(1)] };
}

/** Puts both flags on their bases. False (and stays off) when the map lacks a base. */
export function enableFlags(world: World): boolean {
  const bases = world.map.flagBases;
  if (!bases[0] || !bases[1]) return false;
  const sys = world.flags;
  for (let t = 0; t < 2; t++) {
    const f = sys.flags[t]!;
    const b = bases[t]!;
    f.baseX = b.x;
    f.baseY = b.y;
    f.baseZ = groundHeight(world.map, b.x, b.y);
    toBase(f);
  }
  sys.on = true;
  sys.paused = false;
  return true;
}

function toBase(f: Flag): void {
  f.phase = FlagPhase.Base;
  f.carrierId = -1;
  f.x = f.baseX;
  f.y = f.baseY;
  f.z = f.baseZ;
  f.returnMs = 0;
}

function tankById(world: World, id: number): TankState | undefined {
  const tanks = world.tanks;
  for (let i = 0; i < tanks.length; i++) if (tanks[i]!.id === id) return tanks[i];
  return undefined;
}

/** The flag `tank` carries, or null. */
export function carriedFlag(world: World, tank: TankState): Flag | null {
  if (!world.flags.on) return null;
  for (const f of world.flags.flags) if (f.phase === FlagPhase.Carried && f.carrierId === tank.id) return f;
  return null;
}

/** Credited killer of `victim` from this tick's Kill event (-1: none / self). */
function killerOf(world: World, victimId: number): number {
  for (let i = 0; i < world.eventCount; i++) {
    const e = world.events[i]!;
    if (e.type === EventType.Kill && e.tankId === victimId) return e.sourceId === victimId ? -1 : e.sourceId;
  }
  return -1;
}

function near(t: TankState, x: number, y: number, z: number, r: number): boolean {
  const dx = t.x - x;
  const dy = t.y - y;
  return dx * dx + dy * dy <= r * r && Math.abs(t.z - z) <= PICKUP_HEIGHT;
}

function returnFlag(world: World, f: Flag, byId: number, bits: number): void {
  toBase(f);
  emitEvent(world, EventType.FlagReturn, f.x, f.y, byId, -1, f.team | bits, '', f.z);
}

/** One tick of flag rules (end of stepWorld). Allocation-free. */
export function updateFlags(world: World, dtMs: number): void {
  const sys = world.flags;
  if (!sys.on || sys.paused) return;
  const map = world.map;
  const r = world.config.ctf.pickupRadius;
  // carriers: follow, or drop / go home when they died
  for (const f of sys.flags) {
    if (f.phase === FlagPhase.Carried) {
      const c = tankById(world, f.carrierId);
      if (c && c.alive && c.team !== f.team) {
        f.x = c.x;
        f.y = c.y;
        f.z = c.z;
        continue;
      }
      const x = c ? c.x : f.x;
      const y = c ? c.y : f.y;
      const ground = groundHeight(map, x, y);
      if (!c || c.z < map.killZ || ground < map.killZ) {
        returnFlag(world, f, -1, FLAG_VOID);
        continue;
      }
      f.phase = FlagPhase.Dropped;
      f.carrierId = -1;
      f.x = x;
      f.y = y;
      f.z = ground;
      f.returnMs = world.config.ctf.autoReturnMs;
      emitEvent(world, EventType.FlagDrop, x, y, c.id, killerOf(world, c.id), f.team, '', f.z);
    } else if (f.phase === FlagPhase.Dropped) {
      f.returnMs -= dtMs;
      if (f.returnMs <= 0) returnFlag(world, f, -1, 0);
    }
  }
  // touches, in tank order (deterministic)
  const tanks = world.tanks;
  for (let i = 0; i < tanks.length; i++) {
    const t = tanks[i]!;
    if (!t.alive || t.isStatic || (t.team !== 0 && t.team !== 1)) continue;
    const own = sys.flags[t.team]!;
    const enemy = sys.flags[1 - t.team]!;
    if (own.phase === FlagPhase.Dropped && near(t, own.x, own.y, own.z, r)) returnFlag(world, own, t.id, 0);
    if (enemy.phase === FlagPhase.Carried && enemy.carrierId === t.id) {
      if (own.phase === FlagPhase.Base && near(t, own.baseX, own.baseY, own.baseZ, r)) {
        toBase(enemy);
        emitEvent(world, EventType.FlagCapture, t.x, t.y, t.id, -1, enemy.team, '', t.z);
      }
    } else if ((enemy.phase === FlagPhase.Base || enemy.phase === FlagPhase.Dropped) && near(t, enemy.x, enemy.y, enemy.z, r)) {
      const fromBase = enemy.phase === FlagPhase.Base;
      enemy.phase = FlagPhase.Carried;
      enemy.carrierId = t.id;
      enemy.returnMs = 0;
      enemy.x = t.x;
      enemy.y = t.y;
      enemy.z = t.z;
      emitEvent(world, EventType.FlagTake, t.x, t.y, t.id, -1, enemy.team | (fromBase ? FLAG_FROM_BASE : 0), '', t.z);
    }
  }
}
