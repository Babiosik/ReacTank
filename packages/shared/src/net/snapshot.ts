import { resolveConfig, type GameConfig } from '../config';
import { clamp, TAU, wrapAngle } from '../math';
import { BUFF_COUNT, BuffSlot } from '../sim/buffs';
import { DropPhase, type DropPhaseId } from '../sim/drops';
import { FlagPhase, type FlagPhaseId } from '../sim/flags';
import type { TankState, World } from '../sim/types';
import { ByteReader, ByteWriter } from './bytes';

/**
 * Compact binary snapshot (server -> client, every SNAPSHOT_INTERVAL_TICKS).
 * Layout, little-endian:
 *
 *   header (per client)
 *     u8  kind = 2
 *     u32 tick                      world.tick after the step
 *     u8  players, u8 slots         humans in the room / tanks a human can take
 *     u16 score[0], u16 score[1]    team kills
 *     u8  uploadLoss                % of this client's input packets that never arrived
 *     u8  phase                     round phase (MatchPhase)
 *     u8  ownTankId                 0 = spectating
 *     u32 ackSeq                    last input seq the server applied to that tank
 *     f64 x y z vz angle turretAngle speed slowFactor slowMs
 *         sideSpeed angVel tiltPitch tiltRoll swayPitch swayRoll swayPitchVel swayRollVel
 *         speedBuffMs speedBuffMul;
 *     u8 speedBuffType (drop type index + 1, 0 = none)
 *     u8 flags (centering, alive, grounded)
 *                                   exact own state for reconciliation
 *   body (shared by all clients)
 *     u8  tankCount, then per tank (46 bytes):
 *       u8 id, u8 flags, u8 hull, u8 weapon, u8 levels (hull M | weapon M << 2),
 *       i16 x, i16 y (1/200 m), i16 z (1/1000 m), u16 angle, u16 turretAngle,
 *       i16 pitch, i16 roll (hull tilt + sway, 1/10000 rad),
 *       i16 speed, i16 vz (1/100 m/s), u16 hp (1/10), u16 reloadMs, u16 chargeMs,
 *       u8 energy (of max), u16 slowMs, u8 slowFactor (1/255), u16 burnDps (1/100), u8 beamTargetId,
 *       u16 protectMs (spawn protection left),
 *       3 x (u8 buff drop type index + 1 (0 = none), u16 ms left): buffs by BUFF_STATS slot (stage 12c)
 *     u8  projectileCount, then per shell (9 bytes):
 *       u8 slot, u8 gen, u8 weapon, i16 x, i16 y, i16 z
 *     u8  dropCount, then per supply drop (13 bytes, stage 12b):
 *       u8 slot, u16 id, u8 type (drop type index), u8 phase (DropPhase),
 *       i16 x, i16 y, i16 z (landing spot), u16 ms (left in the phase, capped)
 *     u8  flagCount (0, or 2 in a capture the flag round), then per flag by team (10 bytes, stage 16a):
 *       u8 phase (FlagPhase), u8 carrierId (0 = none), i16 x, i16 y, i16 z, u16 returnMs (capped)
 *     u8  pointCount (0 outside control points), then per point in letter order (2 bytes, stage 16b):
 *       u8 state (owner + 1 in bits 0-1, attacked bit 2, blue inside bit 3, red inside bit 4),
 *       i8 progress (-127..127 = -1..1)
 *
 * Positions are quantized to 5 mm, angles to 1e-4 rad: plenty for drawing.
 * The own tank also gets exact doubles so prediction replays from the very
 * state the server has.
 */
export const SNAPSHOT_KIND = 2;

const POS = 200;
const ZQ = 1000;
const VQ = 100;
const ANG = 65536 / TAU;

const F_ALIVE = 1;
const F_FIRING = 2;
const F_OVERHEATED = 4;
const F_CENTERING = 8;
const F_GROUNDED = 16;
/** Hull pitch / roll quantization (1e-4 rad). */
const TILTQ = 10000;

/** Hull / weapon ids <-> wire indices (config key order, identical on both sides). */
export class NetIds {
  readonly hulls: string[];
  readonly weapons: string[];
  private readonly hullIndex = new Map<string, number>();
  private readonly weaponIndex = new Map<string, number>();

  constructor(public config: GameConfig) {
    this.hulls = Object.keys(config.hulls);
    this.weapons = Object.keys(config.weapons);
    this.hulls.forEach((id, i) => this.hullIndex.set(id, i));
    this.weapons.forEach((id, i) => this.weaponIndex.set(id, i + 1));
  }

  hull(id: string): number {
    return this.hullIndex.get(id) ?? 0;
  }

  hullAt(i: number): string {
    return this.hulls[i] ?? this.hulls[0]!;
  }

  /** 0 = none / unknown, 1.. = weapons, 255 = afterburn. */
  weapon(id: string): number {
    if (id === 'burn') return 255;
    return this.weaponIndex.get(id) ?? 0;
  }

  weaponAt(i: number): string {
    if (i === 255) return 'burn';
    return i === 0 ? '' : (this.weapons[i - 1] ?? '');
  }
}

export function qPos(v: number): number {
  return clamp(Math.round(v * POS), -32768, 32767);
}
export function dqPos(v: number): number {
  return v / POS;
}
export function qZ(v: number): number {
  return clamp(Math.round(v * ZQ), -32768, 32767);
}
export function dqZ(v: number): number {
  return v / ZQ;
}
function qAngle(a: number): number {
  return Math.round((wrapAngle(a) + Math.PI) * ANG) & 0xffff;
}
function dqAngle(v: number): number {
  return wrapAngle(v / ANG - Math.PI);
}
function qVel(v: number): number {
  return clamp(Math.round(v * VQ), -32768, 32767);
}
function qTilt(v: number): number {
  return clamp(Math.round(v * TILTQ), -32768, 32767);
}
function u16(v: number): number {
  return clamp(Math.round(v), 0, 65535);
}

export interface NetTank {
  id: number;
  hullId: string;
  weaponId: string;
  /** Modification levels (0..3). */
  hullLevel: number;
  weaponLevel: number;
  alive: boolean;
  firing: boolean;
  overheated: boolean;
  centering: boolean;
  x: number;
  y: number;
  z: number;
  angle: number;
  turretAngle: number;
  /** Hull pitch / roll as drawn: terrain tilt + sway. */
  pitch: number;
  roll: number;
  grounded: boolean;
  speed: number;
  vz: number;
  hp: number;
  reloadMs: number;
  chargeMs: number;
  energy: number;
  slowMs: number;
  slowFactor: number;
  burnDps: number;
  beamTargetId: number;
  /** Spawn protection left, ms (drawn as a blinking hull). */
  protectMs: number;
  /** Buffs by BUFF_STATS slot: drop type index (-1 = none) and ms left (stage 12c). */
  buffType: number[];
  buffMs: number[];
}

/** A supply drop as the client sees it (sim/drops.ts Drop). */
export interface NetDrop {
  slot: number;
  id: number;
  type: number;
  phase: DropPhaseId;
  x: number;
  y: number;
  z: number;
  /** Time left in the phase, ms (capped at 65535). */
  ms: number;
}

export function createNetDrop(): NetDrop {
  return { slot: 0, id: 0, type: 0, phase: DropPhase.Warn, x: 0, y: 0, z: 0, ms: 0 };
}

export interface NetProjectile {
  slot: number;
  gen: number;
  weaponId: string;
  x: number;
  y: number;
  z: number;
}

/** Exact state of the receiving client's own tank. */
export interface OwnState {
  tankId: number;
  ackSeq: number;
  x: number;
  y: number;
  z: number;
  vz: number;
  angle: number;
  turretAngle: number;
  speed: number;
  slowFactor: number;
  slowMs: number;
  centering: boolean;
  alive: boolean;
  grounded: boolean;
  sideSpeed: number;
  angVel: number;
  tiltPitch: number;
  tiltRoll: number;
  swayPitch: number;
  swayRoll: number;
  swayPitchVel: number;
  swayRollVel: number;
  /** Exact speed buff (the only buff prediction needs): ms left, multiplier, drop type index (-1 = none). */
  speedBuffMs: number;
  speedBuffMul: number;
  speedBuffType: number;
}

/** A capture the flag flag as the client sees it (sim/flags.ts Flag). */
export interface NetFlag {
  phase: FlagPhaseId;
  /** -1 = none. */
  carrierId: number;
  x: number;
  y: number;
  z: number;
  returnMs: number;
}

export function createNetFlag(): NetFlag {
  return { phase: FlagPhase.Off, carrierId: -1, x: 0, y: 0, z: 0, returnMs: 0 };
}

/** A control point as the client sees it (sim/points.ts ControlPoint; position from the map). */
export interface NetPoint {
  owner: number;
  progress: number;
  attacked: boolean;
  inside0: boolean;
  inside1: boolean;
}

export function createNetPoint(): NetPoint {
  return { owner: -1, progress: 0, attacked: false, inside0: false, inside1: false };
}

export interface Snapshot {
  tick: number;
  players: number;
  slots: number;
  score: [number, number];
  uploadLoss: number;
  phase: number;
  own: OwnState;
  tankCount: number;
  tanks: NetTank[];
  projectileCount: number;
  projectiles: NetProjectile[];
  dropCount: number;
  drops: NetDrop[];
  /** 0 or 2 (by team). */
  flagCount: number;
  flags: NetFlag[];
  pointCount: number;
  points: NetPoint[];
}

function createNetTank(): NetTank {
  return {
    id: 0, hullId: '', weaponId: '', hullLevel: 0, weaponLevel: 0, alive: false, firing: false, overheated: false, centering: false,
    x: 0, y: 0, z: 0, angle: 0, turretAngle: 0, pitch: 0, roll: 0, grounded: true, speed: 0, vz: 0, hp: 0, reloadMs: 0, chargeMs: 0,
    energy: 0, slowMs: 0, slowFactor: 1, burnDps: 0, beamTargetId: -1, protectMs: 0, buffType: [-1, -1, -1], buffMs: [0, 0, 0],
  };
}

export function createOwnState(): OwnState {
  return {
    tankId: 0, ackSeq: 0, x: 0, y: 0, z: 0, vz: 0, angle: 0, turretAngle: 0, speed: 0,
    slowFactor: 1, slowMs: 0, centering: false, alive: false, grounded: true, sideSpeed: 0, angVel: 0,
    tiltPitch: 0, tiltRoll: 0, swayPitch: 0, swayRoll: 0, swayPitchVel: 0, swayRollVel: 0,
    speedBuffMs: 0, speedBuffMul: 1, speedBuffType: -1,
  };
}

export function createSnapshot(): Snapshot {
  return {
    tick: 0, players: 0, slots: 0, score: [0, 0], uploadLoss: 0, phase: 0, own: createOwnState(),
    tankCount: 0, tanks: [], projectileCount: 0, projectiles: [], dropCount: 0, drops: [], flagCount: 0, flags: [createNetFlag(), createNetFlag()],
    pointCount: 0, points: [],
  };
}

export function copySnapshot(src: Snapshot, out: Snapshot): Snapshot {
  out.tick = src.tick;
  out.players = src.players;
  out.slots = src.slots;
  out.score[0] = src.score[0];
  out.score[1] = src.score[1];
  out.uploadLoss = src.uploadLoss;
  out.phase = src.phase;
  Object.assign(out.own, src.own);
  out.tankCount = src.tankCount;
  while (out.tanks.length < src.tankCount) out.tanks.push(createNetTank());
  for (let i = 0; i < src.tankCount; i++) copyNetTank(src.tanks[i]!, out.tanks[i]!);
  out.projectileCount = src.projectileCount;
  while (out.projectiles.length < src.projectileCount) out.projectiles.push({ slot: 0, gen: 0, weaponId: '', x: 0, y: 0, z: 0 });
  for (let i = 0; i < src.projectileCount; i++) Object.assign(out.projectiles[i]!, src.projectiles[i]!);
  out.dropCount = src.dropCount;
  while (out.drops.length < src.dropCount) out.drops.push(createNetDrop());
  for (let i = 0; i < src.dropCount; i++) Object.assign(out.drops[i]!, src.drops[i]!);
  out.flagCount = src.flagCount;
  for (let i = 0; i < src.flagCount; i++) Object.assign(out.flags[i]!, src.flags[i]!);
  out.pointCount = src.pointCount;
  while (out.points.length < src.pointCount) out.points.push(createNetPoint());
  for (let i = 0; i < src.pointCount; i++) Object.assign(out.points[i]!, src.points[i]!);
  return out;
}

/** Copies a tank keeping `out`'s own buff arrays (Object.assign would share them). */
function copyNetTank(src: NetTank, out: NetTank): void {
  const type = out.buffType;
  const ms = out.buffMs;
  Object.assign(out, src);
  out.buffType = type;
  out.buffMs = ms;
  for (let s = 0; s < BUFF_COUNT; s++) {
    type[s] = src.buffType[s]!;
    ms[s] = src.buffMs[s]!;
  }
}

/** Body shared by every client: all tanks and live shells. */
export function encodeSnapshotBody(w: ByteWriter, world: World, ids: NetIds): void {
  w.reset();
  const tanks = world.tanks;
  w.u8(tanks.length);
  for (let i = 0; i < tanks.length; i++) {
    const t = tanks[i]!;
    const weapon = world.res.weapons[t.weaponId]![t.weaponLevel]!;
    w.u8(t.id);
    w.u8(
      (t.alive ? F_ALIVE : 0) |
        (t.firing ? F_FIRING : 0) |
        (t.overheated ? F_OVERHEATED : 0) |
        (t.centering ? F_CENTERING : 0) |
        (t.grounded ? F_GROUNDED : 0),
    );
    w.u8(ids.hull(t.hullId));
    w.u8(ids.weapon(t.weaponId));
    w.u8((t.hullLevel & 3) | ((t.weaponLevel & 3) << 2));
    w.i16(qPos(t.x));
    w.i16(qPos(t.y));
    w.i16(qZ(t.z));
    w.u16(qAngle(t.angle));
    w.u16(qAngle(t.turretAngle));
    w.i16(qTilt(t.tiltPitch + t.swayPitch));
    w.i16(qTilt(t.tiltRoll + t.swayRoll));
    w.i16(qVel(t.speed));
    w.i16(qVel(t.vz));
    w.u16(u16(t.hp * 10));
    w.u16(u16(t.reloadMs));
    w.u16(u16(t.chargeMs));
    const emax = weapon.energyMax ?? 0;
    w.u8(emax > 0 ? clamp(Math.round((t.energy / emax) * 255), 0, 255) : 0);
    w.u16(u16(t.slowMs));
    w.u8(clamp(Math.round(t.slowFactor * 255), 0, 255));
    w.u16(u16(t.burnDps * 100));
    w.u8(t.beamTargetId > 0 ? t.beamTargetId : 0);
    w.u16(u16(t.protectMs));
    for (let s = 0; s < BUFF_COUNT; s++) {
      const on = t.buffMs[s]! > 0 && t.buffType[s]! >= 0;
      w.u8(on ? clamp(t.buffType[s]! + 1, 0, 255) : 0);
      w.u16(on ? Math.max(1, u16(t.buffMs[s]!)) : 0);
    }
  }
  const countPos = w.pos;
  w.u8(0);
  let n = 0;
  const pool = world.projectiles;
  for (let i = 0; i < pool.length && n < 255; i++) {
    const p = pool[i]!;
    if (!p.active) continue;
    w.u8(i);
    w.u8(p.gen & 0xff);
    w.u8(ids.weapon(p.weaponId));
    w.i16(qPos(p.x));
    w.i16(qPos(p.y));
    w.i16(qZ(p.z));
    n++;
  }
  let end = w.pos;
  w.pos = countPos;
  w.u8(n);
  w.pos = end;
  const dropPos = w.pos;
  w.u8(0);
  let nd = 0;
  const drops = world.drops.pool;
  for (let i = 0; i < drops.length; i++) {
    const d = drops[i]!;
    if (d.phase === DropPhase.Free) continue;
    w.u8(i);
    w.u16(d.id);
    w.u8(d.type);
    w.u8(d.phase);
    w.i16(qPos(d.x));
    w.i16(qPos(d.y));
    w.i16(qZ(d.z));
    w.u16(u16(d.ms));
    nd++;
  }
  end = w.pos;
  w.pos = dropPos;
  w.u8(nd);
  w.pos = end;
  const fs = world.flags;
  w.u8(fs.on ? 2 : 0);
  if (fs.on) {
    for (const f of fs.flags) {
      w.u8(f.phase);
      w.u8(f.carrierId > 0 ? f.carrierId : 0);
      w.i16(qPos(f.x));
      w.i16(qPos(f.y));
      w.i16(qZ(f.z));
      w.u16(u16(f.returnMs));
    }
  }
  const ps = world.points;
  const np = ps.on ? ps.points.length : 0;
  w.u8(np);
  for (let i = 0; i < np; i++) {
    const p = ps.points[i]!;
    w.u8((p.owner + 1) | (p.attacked ? 4 : 0) | (p.inside[0] > 0 ? 8 : 0) | (p.inside[1] > 0 ? 16 : 0));
    w.i8(Math.round(Math.max(-1, Math.min(1, p.progress)) * 127));
  }
}

export interface SnapshotHeader {
  tick: number;
  players: number;
  slots: number;
  score0: number;
  score1: number;
  uploadLoss: number;
  phase: number;
}

/** Full per-client snapshot: header + own exact state + the shared body. */
export function encodeSnapshot(
  w: ByteWriter,
  h: SnapshotHeader,
  own: TankState | null,
  ackSeq: number,
  body: Uint8Array,
): Uint8Array {
  w.reset();
  w.u8(SNAPSHOT_KIND);
  w.u32(h.tick);
  w.u8(h.players);
  w.u8(h.slots);
  w.u16(clamp(h.score0, 0, 65535));
  w.u16(clamp(h.score1, 0, 65535));
  w.u8(clamp(Math.round(h.uploadLoss), 0, 100));
  w.u8(h.phase);
  w.u8(own ? own.id : 0);
  w.u32(ackSeq);
  if (own) {
    w.f64(own.x);
    w.f64(own.y);
    w.f64(own.z);
    w.f64(own.vz);
    w.f64(own.angle);
    w.f64(own.turretAngle);
    w.f64(own.speed);
    w.f64(own.slowFactor);
    w.f64(own.slowMs);
    w.f64(own.sideSpeed);
    w.f64(own.angVel);
    w.f64(own.tiltPitch);
    w.f64(own.tiltRoll);
    w.f64(own.swayPitch);
    w.f64(own.swayRoll);
    w.f64(own.swayPitchVel);
    w.f64(own.swayRollVel);
    w.f64(own.buffMs[BuffSlot.Speed]!);
    w.f64(own.buffMul[BuffSlot.Speed]!);
    w.u8(own.buffMs[BuffSlot.Speed]! > 0 ? clamp(own.buffType[BuffSlot.Speed]! + 1, 0, 255) : 0);
    w.u8((own.centering ? 1 : 0) | (own.alive ? 2 : 0) | (own.grounded ? 4 : 0));
  }
  w.append(body);
  return w.view8();
}

const reader = new ByteReader();

/** Server tick of an encoded snapshot without decoding it (-1 if malformed). */
export function peekSnapshotTick(bytes: Uint8Array): number {
  if (bytes.length < 5 || bytes[0] !== SNAPSHOT_KIND) return -1;
  return (bytes[1]! | (bytes[2]! << 8) | (bytes[3]! << 16)) + bytes[4]! * 0x1000000;
}

/** Decodes into `out` (reusing its arrays). Returns false on malformed data. */
export function decodeSnapshot(bytes: Uint8Array, ids: NetIds, out: Snapshot): boolean {
  const r = reader.reset(bytes);
  if (r.u8() !== SNAPSHOT_KIND) return false;
  out.tick = r.u32();
  out.players = r.u8();
  out.slots = r.u8();
  out.score[0] = r.u16();
  out.score[1] = r.u16();
  out.uploadLoss = r.u8();
  out.phase = r.u8();
  const own = out.own;
  own.tankId = r.u8();
  own.ackSeq = r.u32();
  if (own.tankId > 0) {
    own.x = r.f64();
    own.y = r.f64();
    own.z = r.f64();
    own.vz = r.f64();
    own.angle = r.f64();
    own.turretAngle = r.f64();
    own.speed = r.f64();
    own.slowFactor = r.f64();
    own.slowMs = r.f64();
    own.sideSpeed = r.f64();
    own.angVel = r.f64();
    own.tiltPitch = r.f64();
    own.tiltRoll = r.f64();
    own.swayPitch = r.f64();
    own.swayRoll = r.f64();
    own.swayPitchVel = r.f64();
    own.swayRollVel = r.f64();
    own.speedBuffMs = r.f64();
    own.speedBuffMul = r.f64();
    own.speedBuffType = r.u8() - 1;
    const f = r.u8();
    own.centering = (f & 1) !== 0;
    own.alive = (f & 2) !== 0;
    own.grounded = (f & 4) !== 0;
  }
  const tc = r.u8();
  while (out.tanks.length < tc) out.tanks.push(createNetTank());
  for (let i = 0; i < tc; i++) {
    const t = out.tanks[i]!;
    t.id = r.u8();
    const flags = r.u8();
    t.alive = (flags & F_ALIVE) !== 0;
    t.firing = (flags & F_FIRING) !== 0;
    t.overheated = (flags & F_OVERHEATED) !== 0;
    t.centering = (flags & F_CENTERING) !== 0;
    t.grounded = (flags & F_GROUNDED) !== 0;
    t.hullId = ids.hullAt(r.u8());
    t.weaponId = ids.weaponAt(r.u8()) || ids.weapons[0]!;
    const lv = r.u8();
    t.hullLevel = lv & 3;
    t.weaponLevel = (lv >> 2) & 3;
    t.x = dqPos(r.i16());
    t.y = dqPos(r.i16());
    t.z = dqZ(r.i16());
    t.angle = dqAngle(r.u16());
    t.turretAngle = dqAngle(r.u16());
    t.pitch = r.i16() / TILTQ;
    t.roll = r.i16() / TILTQ;
    t.speed = r.i16() / VQ;
    t.vz = r.i16() / VQ;
    t.hp = r.u16() / 10;
    t.reloadMs = r.u16();
    t.chargeMs = r.u16();
    const e = r.u8();
    t.energy = ((resolveConfig(ids.config).weapons[t.weaponId]?.[t.weaponLevel]?.energyMax ?? 0) * e) / 255;
    t.slowMs = r.u16();
    t.slowFactor = r.u8() / 255;
    t.burnDps = r.u16() / 100;
    const bt = r.u8();
    t.beamTargetId = bt === 0 ? -1 : bt;
    t.protectMs = r.u16();
    for (let s = 0; s < BUFF_COUNT; s++) {
      t.buffType[s] = r.u8() - 1;
      t.buffMs[s] = r.u16();
    }
  }
  out.tankCount = tc;
  const pc = r.u8();
  while (out.projectiles.length < pc) out.projectiles.push({ slot: 0, gen: 0, weaponId: '', x: 0, y: 0, z: 0 });
  for (let i = 0; i < pc; i++) {
    const p = out.projectiles[i]!;
    p.slot = r.u8();
    p.gen = r.u8();
    p.weaponId = ids.weaponAt(r.u8());
    p.x = dqPos(r.i16());
    p.y = dqPos(r.i16());
    p.z = dqZ(r.i16());
  }
  out.projectileCount = pc;
  const dc = r.u8();
  while (out.drops.length < dc) out.drops.push(createNetDrop());
  for (let i = 0; i < dc; i++) {
    const d = out.drops[i]!;
    d.slot = r.u8();
    d.id = r.u16();
    d.type = r.u8();
    d.phase = r.u8() as DropPhaseId;
    d.x = dqPos(r.i16());
    d.y = dqPos(r.i16());
    d.z = dqZ(r.i16());
    d.ms = r.u16();
  }
  out.dropCount = dc;
  const fc = r.u8();
  if (fc !== 0 && fc !== 2) return false;
  for (let i = 0; i < fc; i++) {
    const f = out.flags[i]!;
    f.phase = r.u8() as FlagPhaseId;
    const c = r.u8();
    f.carrierId = c === 0 ? -1 : c;
    f.x = dqPos(r.i16());
    f.y = dqPos(r.i16());
    f.z = dqZ(r.i16());
    f.returnMs = r.u16();
  }
  out.flagCount = fc;
  const pc2 = r.u8();
  while (out.points.length < pc2) out.points.push(createNetPoint());
  for (let i = 0; i < pc2; i++) {
    const p = out.points[i]!;
    const st = r.u8();
    p.owner = (st & 3) - 1;
    p.attacked = (st & 4) !== 0;
    p.inside0 = (st & 8) !== 0;
    p.inside1 = (st & 16) !== 0;
    p.progress = r.i8() / 127;
  }
  out.pointCount = pc2;
  return r.ok;
}
