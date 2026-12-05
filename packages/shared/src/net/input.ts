import { clamp, wrapAngle } from '../math';
import type { TankInput } from '../sim/types';
import { ByteReader, ByteWriter } from './bytes';
import { MAX_INPUTS_PER_PACKET } from './protocol';

/**
 * Input packet (client -> server), sent every client tick:
 *
 *   u8  kind = 1
 *   u32 viewTick * 16   server tick the client was drawing remote tanks at (lag compensation)
 *   u8  count           1..MAX_INPUTS_PER_PACKET, oldest first (redundancy against loss)
 *   count x { u32 seq, i8 throttle, i8 steer, i8 turret, u8 flags (1 fire, 2 centerTurret, 4 aimTurret),
 *             u16 aimAngle (hull-relative turret target, 2π / 65536 steps) }
 */
export const INPUT_KIND = 1;

export interface InputFrame extends TankInput {
  seq: number;
}

export function createInputFrame(): InputFrame {
  return { seq: 0, throttle: 0, steer: 0, turret: 0, centerTurret: false, fire: false, aimTurret: false, aimAngle: 0 };
}

export interface InputPacket {
  viewTick: number;
  count: number;
  frames: InputFrame[];
}

export function createInputPacket(): InputPacket {
  const frames: InputFrame[] = [];
  for (let i = 0; i < MAX_INPUTS_PER_PACKET; i++) frames.push(createInputFrame());
  return { viewTick: 0, count: 0, frames };
}

function axisToI8(v: number): number {
  return Math.round(clamp(Number.isFinite(v) ? v : 0, -1, 1) * 127);
}

function i8ToAxis(v: number): number {
  return clamp(v / 127, -1, 1);
}

const ANGLE_STEPS = 65536;

function angleToU16(a: number): number {
  const turns = (Number.isFinite(a) ? a : 0) / (Math.PI * 2);
  return ((Math.round((turns - Math.floor(turns)) * ANGLE_STEPS) % ANGLE_STEPS) + ANGLE_STEPS) % ANGLE_STEPS;
}

function u16ToAngle(v: number): number {
  return wrapAngle((v / ANGLE_STEPS) * Math.PI * 2);
}

/**
 * Rounds an input to what survives the wire. The client predicts with the
 * quantized input so its prediction matches the server bit for bit.
 */
export function quantizeInput(src: Readonly<TankInput>, out: TankInput): TankInput {
  out.throttle = i8ToAxis(axisToI8(src.throttle));
  out.steer = i8ToAxis(axisToI8(src.steer));
  out.turret = i8ToAxis(axisToI8(src.turret));
  out.centerTurret = !!src.centerTurret;
  out.fire = !!src.fire;
  out.aimTurret = !!src.aimTurret;
  out.aimAngle = out.aimTurret ? u16ToAngle(angleToU16(src.aimAngle)) : 0;
  return out;
}

export function copyInputFrame(src: Readonly<InputFrame>, out: InputFrame): InputFrame {
  out.seq = src.seq;
  out.throttle = src.throttle;
  out.steer = src.steer;
  out.turret = src.turret;
  out.centerTurret = src.centerTurret;
  out.fire = src.fire;
  out.aimTurret = src.aimTurret;
  out.aimAngle = src.aimAngle;
  return out;
}

/** `frames` oldest first. Returns a view into the writer's buffer. */
export function encodeInputPacket(w: ByteWriter, frames: readonly InputFrame[], count: number, viewTick: number): Uint8Array {
  w.reset();
  w.u8(INPUT_KIND);
  w.u32(Math.max(0, Math.round(viewTick * 16)));
  const n = Math.min(count, MAX_INPUTS_PER_PACKET);
  w.u8(n);
  for (let i = count - n; i < count; i++) {
    const f = frames[i]!;
    w.u32(f.seq);
    w.i8(axisToI8(f.throttle));
    w.i8(axisToI8(f.steer));
    w.i8(axisToI8(f.turret));
    w.u8((f.fire ? 1 : 0) | (f.centerTurret ? 2 : 0) | (f.aimTurret ? 4 : 0));
    w.u16(f.aimTurret ? angleToU16(f.aimAngle) : 0);
  }
  return w.view8();
}

const reader = new ByteReader();

/**
 * Decodes and validates an input packet: wrong kind, bad count, truncated
 * data or non-increasing seqs reject the whole packet. Axes come out clamped
 * to -1..1 by construction.
 */
export function decodeInputPacket(bytes: Uint8Array, out: InputPacket): boolean {
  const r = reader.reset(bytes);
  if (r.u8() !== INPUT_KIND) return false;
  out.viewTick = r.u32() / 16;
  const n = r.u8();
  if (n < 1 || n > MAX_INPUTS_PER_PACKET) return false;
  let lastSeq = -1;
  for (let i = 0; i < n; i++) {
    const f = out.frames[i]!;
    f.seq = r.u32();
    f.throttle = i8ToAxis(r.i8());
    f.steer = i8ToAxis(r.i8());
    f.turret = i8ToAxis(r.i8());
    const flags = r.u8();
    f.fire = (flags & 1) !== 0;
    f.centerTurret = (flags & 2) !== 0;
    f.aimTurret = (flags & 4) !== 0;
    const aim = r.u16();
    f.aimAngle = f.aimTurret ? u16ToAngle(aim) : 0;
    if (f.seq <= lastSeq) return false;
    lastSeq = f.seq;
  }
  if (!r.ok || r.remaining !== 0) return false;
  out.count = n;
  return true;
}
