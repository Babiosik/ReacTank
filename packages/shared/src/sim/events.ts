import { MAX_EVENTS_PER_TICK } from '../constants';
import type { EventTypeId, GameEvent, World } from './types';

export function createEventPool(): GameEvent[] {
  const pool: GameEvent[] = [];
  for (let i = 0; i < MAX_EVENTS_PER_TICK; i++) {
    pool.push({ type: 1, x: 0, y: 0, z: 0, x2: 0, y2: 0, z2: 0, tankId: -1, sourceId: -1, value: 0, weaponId: '' });
  }
  return pool;
}

/** Writes into the pooled event buffer; silently drops when full. */
export function emitEvent(
  world: World,
  type: EventTypeId,
  x: number,
  y: number,
  tankId: number,
  sourceId: number,
  value: number,
  weaponId: string,
  z = 0,
): GameEvent | null {
  if (world.eventCount >= world.events.length) return null;
  const e = world.events[world.eventCount++]!;
  e.type = type;
  e.x = x;
  e.y = y;
  e.z = z;
  e.x2 = x;
  e.y2 = y;
  e.z2 = z;
  e.tankId = tankId;
  e.sourceId = sourceId;
  e.value = value;
  e.weaponId = weaponId;
  return e;
}
