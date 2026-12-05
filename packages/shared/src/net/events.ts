import { EventType, type EventTypeId, type GameEvent } from '../sim/types';
import { ByteReader, ByteWriter } from './bytes';
import { dqPos, dqZ, type NetIds, qPos, qZ } from './snapshot';

/**
 * Tick events (server -> client), batched per snapshot interval:
 *
 *   u8  kind = 3
 *   u32 firstTick
 *   u8  count
 *   count x { u8 type, u8 tickDelta, i16 x, i16 y, i16 z, u8 tankId, u8 sourceId, u8 weapon, f32 value,
 *             [Pierce only: i16 x2, i16 y2, i16 z2] }
 *
 * Tank ids start at 1, so 0 stands for "none" (-1 in the sim).
 */
export const EVENTS_KIND = 3;

/** A sim event plus the tick that produced it. */
export interface NetEvent extends GameEvent {
  tick: number;
}

export function createNetEvent(): NetEvent {
  return { tick: 0, type: EventType.Fire, x: 0, y: 0, z: 0, x2: 0, y2: 0, z2: 0, tankId: -1, sourceId: -1, value: 0, weaponId: '' };
}

export function copyEvent(src: GameEvent, tick: number, out: NetEvent): NetEvent {
  out.tick = tick;
  out.type = src.type;
  out.x = src.x;
  out.y = src.y;
  out.z = src.z;
  out.x2 = src.x2;
  out.y2 = src.y2;
  out.z2 = src.z2;
  out.tankId = src.tankId;
  out.sourceId = src.sourceId;
  out.value = src.value;
  out.weaponId = src.weaponId;
  return out;
}

/** Encodes events[0..count) (ticks ascending). Returns null when there is nothing to send. */
export function encodeEvents(w: ByteWriter, events: readonly NetEvent[], count: number, ids: NetIds): Uint8Array | null {
  if (count === 0) return null;
  w.reset();
  w.u8(EVENTS_KIND);
  const first = events[0]!.tick;
  w.u32(first);
  const n = Math.min(count, 255);
  w.u8(n);
  for (let i = 0; i < n; i++) {
    const e = events[i]!;
    w.u8(e.type);
    w.u8(Math.min(255, e.tick - first));
    w.i16(qPos(e.x));
    w.i16(qPos(e.y));
    w.i16(qZ(e.z));
    w.u8(e.tankId > 0 ? e.tankId : 0);
    w.u8(e.sourceId > 0 ? e.sourceId : 0);
    w.u8(ids.weapon(e.weaponId));
    w.f32(e.value);
    if (e.type === EventType.Pierce) {
      w.i16(qPos(e.x2));
      w.i16(qPos(e.y2));
      w.i16(qZ(e.z2));
    }
  }
  return w.view8();
}

const reader = new ByteReader();

/** Decodes into `out` (grown as needed); returns the event count, or -1 if malformed. */
export function decodeEvents(bytes: Uint8Array, ids: NetIds, out: NetEvent[]): number {
  const r = reader.reset(bytes);
  if (r.u8() !== EVENTS_KIND) return -1;
  const first = r.u32();
  const n = r.u8();
  while (out.length < n) out.push(createNetEvent());
  for (let i = 0; i < n; i++) {
    const e = out[i]!;
    e.type = r.u8() as EventTypeId;
    e.tick = first + r.u8();
    e.x = e.x2 = dqPos(r.i16());
    e.y = e.y2 = dqPos(r.i16());
    e.z = e.z2 = dqZ(r.i16());
    const tid = r.u8();
    const sid = r.u8();
    e.tankId = tid === 0 ? -1 : tid;
    e.sourceId = sid === 0 ? -1 : sid;
    e.weaponId = ids.weaponAt(r.u8());
    e.value = r.f32();
    if (e.type === EventType.Pierce) {
      e.x2 = dqPos(r.i16());
      e.y2 = dqPos(r.i16());
      e.z2 = dqZ(r.i16());
    }
  }
  return r.ok ? n : -1;
}
