import type { GameConfig } from '../config';
import { lerp, lerpAngle } from '../math';
import { loadMap } from '../maps';
import { BUFF_COUNT, setNetBuff } from '../sim/buffs';
import { DropPhase } from '../sim/drops';
import { enablePoints } from '../sim/points';
import { groundHeight } from '../map';
import type { TankState, World } from '../sim/types';
import { addTank, createWorld, setLoadout } from '../sim/world';
import type { NetEvent } from './events';
import type { WelcomeMessage } from './protocol';
import { copySnapshot, createSnapshot, type NetTank, type Snapshot } from './snapshot';
import { STEP_MS } from '../constants';

/**
 * A client-side copy of the match world built from the welcome message: same
 * map, same tanks with the same ids. It is never stepped as a whole; the
 * network layer writes poses into it (interpolated remote tanks, predicted
 * own tank) and the renderer reads it like the offline world.
 */
export function createMirrorWorld(config: GameConfig, welcome: WelcomeMessage): World {
  const world = createWorld(config, loadMap(welcome.map, config.hulls), welcome.seed);
  const spawn = world.map.zones[0][0] ?? { x: 0, y: 0, angle: 0 };
  for (const t of welcome.tanks) {
    const tank = addTank(world, { team: t.team, hullId: t.hullId, weaponId: t.weaponId, hullLevel: t.hullLevel, weaponLevel: t.weaponLevel, spawn });
    tank.id = t.id;
    // Unknown until the first snapshot: dead tanks neither collide nor move.
    tank.alive = false;
  }
  world.tick = welcome.tick;
  return world;
}

/** Hull / turret / modification change from the network (keeps the network HP). */
export function applyNetLoadout(world: World, t: TankState, hullId: string, weaponId: string, hullLevel = 0, weaponLevel = 0): void {
  if (t.hullId === hullId && t.weaponId === weaponId && t.hullLevel === hullLevel && t.weaponLevel === weaponLevel) return;
  if (!world.config.hulls[hullId] || !world.config.weapons[weaponId]) return;
  setLoadout(world, t, hullId, weaponId, hullLevel, weaponLevel);
}

/** Non-pose state (HP, weapon timers, statuses) from the network. */
export function applyNetStatus(world: World, t: TankState, n: NetTank): void {
  applyNetLoadout(world, t, n.hullId, n.weaponId, n.hullLevel, n.weaponLevel);
  t.alive = n.alive;
  t.hp = n.hp;
  t.firing = n.firing;
  t.overheated = n.overheated;
  t.reloadMs = n.reloadMs;
  t.chargeMs = n.chargeMs;
  t.energy = n.energy;
  t.slowMs = n.slowMs;
  t.protectMs = n.protectMs;
  t.slowFactor = n.slowFactor;
  t.burnDps = n.burnDps;
  t.beamTargetId = n.beamTargetId;
  applyNetBuffs(world, t, n);
}

/** Buff slots from the network (multipliers from the config by drop type). */
export function applyNetBuffs(world: World, t: TankState, n: NetTank): void {
  for (let s = 0; s < BUFF_COUNT; s++) setNetBuff(world.config, t, s, n.buffType[s]!, n.buffMs[s]!);
}

/**
 * Sets a drawn tank's pose with prev = current (nothing to interpolate
 * locally). Hull pitch / roll (tilt + sway) go into the tilt, sway = 0.
 */
export function setNetPose(
  t: TankState,
  x: number,
  y: number,
  z: number,
  angle: number,
  turretAngle: number,
  pitch: number,
  roll: number,
): void {
  t.x = t.prevX = x;
  t.y = t.prevY = y;
  t.z = t.prevZ = z;
  t.angle = t.prevAngle = angle;
  t.turretAngle = t.prevTurretAngle = turretAngle;
  t.tiltPitch = t.prevPitch = pitch;
  t.tiltRoll = t.prevRoll = roll;
  t.swayPitch = t.swayRoll = t.swayPitchVel = t.swayRollVel = 0;
}

/**
 * Estimates the server's current tick from snapshot arrivals. Network delay
 * only ever makes a snapshot late, so the estimate follows early arrivals
 * quickly and late ones slowly.
 */
export class ClockSync {
  offset = 0;
  synced = false;

  observe(serverTick: number, nowMs: number): void {
    const sample = serverTick - nowMs / STEP_MS;
    if (!this.synced || Math.abs(sample - this.offset) > 15) {
      this.offset = sample;
      this.synced = true;
    } else {
      this.offset += (sample - this.offset) * (sample > this.offset ? 0.25 : 0.02);
    }
  }

  serverTick(nowMs: number): number {
    return nowMs / STEP_MS + this.offset;
  }
}

/** Remote tanks further apart than this between two snapshots teleported (respawn). */
const TELEPORT_DIST2 = 4 * 4;

/**
 * Ring of recent snapshots for interpolation. Snapshots are copied into
 * preallocated slots (no allocation once warm). Older or duplicate ticks
 * (reordered by a bad network) are dropped.
 */
export class SnapshotBuffer {
  private readonly ring: Snapshot[] = [];
  private head = 0;
  private count = 0;

  constructor(private readonly capacity = 16) {
    for (let i = 0; i < capacity; i++) this.ring.push(createSnapshot());
  }

  get size(): number {
    return this.count;
  }

  newest(): Snapshot | null {
    return this.count ? this.ring[(this.head + this.count - 1) % this.capacity]! : null;
  }

  private at(i: number): Snapshot {
    return this.ring[(this.head + i) % this.capacity]!;
  }

  clear(): void {
    this.head = 0;
    this.count = 0;
  }

  /** Returns false (and ignores it) if the snapshot is not newer than the newest one. */
  push(s: Snapshot): boolean {
    const n = this.newest();
    if (n && s.tick <= n.tick) return false;
    if (this.count === this.capacity) {
      this.head = (this.head + 1) % this.capacity;
      this.count--;
    }
    copySnapshot(s, this.ring[(this.head + this.count) % this.capacity]!);
    this.count++;
    return true;
  }

  /**
   * Writes remote tanks and shells at `renderTick` (interpolated between the
   * two snapshots around it; held at the newest one if it runs ahead) into
   * `world`. The tank `ownId` only gets its status fields: its pose is
   * predicted. Returns the interpolation factor used (-1 if empty).
   */
  sample(renderTick: number, world: World, ownId: number): number {
    if (this.count === 0) return -1;
    let ia = 0;
    for (let i = this.count - 1; i >= 0; i--) {
      if (this.at(i).tick <= renderTick) {
        ia = i;
        break;
      }
    }
    const a = this.at(ia);
    const b = ia + 1 < this.count ? this.at(ia + 1) : a;
    let k = b.tick > a.tick ? (renderTick - a.tick) / (b.tick - a.tick) : 0;
    if (k < 0) k = 0;
    else if (k > 1) k = 1;
    const newest = this.newest()!;

    const tanks = world.tanks;
    for (let i = 0; i < a.tankCount && i < b.tankCount; i++) {
      const ta = a.tanks[i]!;
      const tb = b.tanks[i]!;
      let t = tanks[i]!;
      if (t.id !== ta.id) {
        const found = tanks.find((x) => x.id === ta.id);
        if (!found) continue;
        t = found;
      }
      if (t.id === ownId) {
        // Freshest status for the HUD; the pose belongs to the predictor.
        const own = newest.tanks[i]!.id === ownId ? newest.tanks[i]! : tb;
        applyNetStatus(world, t, own);
        continue;
      }
      const near = k < 0.5 ? ta : tb;
      applyNetStatus(world, t, near);
      t.vz = near.vz;
      t.speed = near.speed;
      t.centering = near.centering;
      t.grounded = near.grounded;
      const dx = tb.x - ta.x;
      const dy = tb.y - ta.y;
      if (ta.alive && tb.alive && dx * dx + dy * dy < TELEPORT_DIST2) {
        setNetPose(
          t,
          lerp(ta.x, tb.x, k),
          lerp(ta.y, tb.y, k),
          lerp(ta.z, tb.z, k),
          lerpAngle(ta.angle, tb.angle, k),
          lerpAngle(ta.turretAngle, tb.turretAngle, k),
          lerp(ta.pitch, tb.pitch, k),
          lerp(ta.roll, tb.roll, k),
        );
      } else {
        setNetPose(t, near.x, near.y, near.z, near.angle, near.turretAngle, near.pitch, near.roll);
      }
    }

    const pool = world.projectiles;
    // Remember which slots were live (to keep a known direction), then rebuild.
    for (let i = 0; i < pool.length; i++) {
      const p = pool[i]!;
      if (!p.active) p.gen = -1;
      p.active = false;
    }
    for (let j = 0; j < b.projectileCount; j++) {
      const pb = b.projectiles[j]!;
      const p = pool[pb.slot];
      if (!p) continue;
      let x = pb.x;
      let y = pb.y;
      let z = pb.z;
      let found = false;
      if (a !== b) {
        for (let i = 0; i < a.projectileCount; i++) {
          const pa = a.projectiles[i]!;
          if (pa.slot === pb.slot && pa.gen === pb.gen) {
            x = lerp(pa.x, pb.x, k);
            y = lerp(pa.y, pb.y, k);
            z = lerp(pa.z, pb.z, k);
            // Flight direction (render only: tracers are stretched along it).
            const h = Math.hypot(pb.x - pa.x, pb.y - pa.y);
            p.vx = pb.x - pa.x;
            p.vy = pb.y - pa.y;
            p.slope = h > 1e-6 ? (pb.z - pa.z) / h : 0;
            found = true;
            break;
          }
        }
      }
      if (!found && p.gen !== pb.gen) {
        p.vx = p.vy = p.slope = 0; // direction unknown until the next snapshot
      }
      p.active = true;
      p.weaponId = pb.weaponId;
      p.gen = pb.gen;
      p.x = p.prevX = x;
      p.y = p.prevY = y;
      p.z = p.prevZ = z;
    }

    // supply drops: as of `b`; the phase timer runs on between snapshots (smooth parachute descent)
    const drops = world.drops.pool;
    for (let i = 0; i < drops.length; i++) drops[i]!.phase = DropPhase.Free;
    const ahead = Math.max(0, (renderTick - b.tick) * STEP_MS);
    for (let j = 0; j < b.dropCount; j++) {
      const nb = b.drops[j]!;
      const d = drops[nb.slot];
      if (!d) continue;
      let ms = nb.ms - ahead;
      if (a !== b) {
        for (let i = 0; i < a.dropCount; i++) {
          const na = a.drops[i]!;
          if (na.slot === nb.slot && na.id === nb.id && na.phase === nb.phase) {
            ms = lerp(na.ms, nb.ms, k);
            break;
          }
        }
      }
      d.phase = nb.phase;
      d.id = nb.id;
      d.type = nb.type;
      d.x = nb.x;
      d.y = nb.y;
      d.z = nb.z;
      d.ms = Math.max(0, ms);
    }

    // capture the flag (stage 16a): phases as of `b`; a dropped flag's timer runs on; carried flags follow the
    // carrier's interpolated pose on screen (FlagsView), bases come from the map
    const fs = world.flags;
    fs.on = b.flagCount === 2;
    if (fs.on) {
      for (let t = 0; t < 2; t++) {
        const nf = b.flags[t]!;
        const f = fs.flags[t]!;
        const base = world.map.flagBases[t];
        if (base && (f.baseX !== base.x || f.baseY !== base.y)) {
          f.baseX = base.x;
          f.baseY = base.y;
          f.baseZ = groundHeight(world.map, base.x, base.y);
        }
        f.phase = nf.phase;
        f.carrierId = nf.carrierId;
        f.x = nf.x;
        f.y = nf.y;
        f.z = nf.z;
        f.returnMs = Math.max(0, nf.returnMs - ahead);
      }
    }

    // control points (stage 16b): state as of `b`; positions / radii from the map (set up once)
    const ps = world.points;
    if (b.pointCount > 0 && ps.points.length !== b.pointCount) enablePoints(world);
    ps.on = b.pointCount > 0 && ps.points.length === b.pointCount;
    if (ps.on) {
      for (let i = 0; i < b.pointCount; i++) {
        const np = b.points[i]!;
        const p = ps.points[i]!;
        p.owner = np.owner;
        p.progress = np.progress;
        p.attacked = np.attacked;
        p.inside[0] = np.inside0 ? 1 : 0;
        p.inside[1] = np.inside1 ? 1 : 0;
      }
    }
    return k;
  }
}

/**
 * Events wait here until the interpolated view reaches their tick, so an
 * explosion shows when the shell is drawn arriving, not 100 ms early.
 */
export class EventQueue {
  private readonly items: NetEvent[] = [];
  private len = 0;
  private readonly spare: NetEvent[] = [];

  get size(): number {
    return this.len;
  }

  clear(): void {
    while (this.len > 0) this.spare.push(this.items[--this.len]!);
  }

  push(e: NetEvent): void {
    const slot = this.spare.pop() ?? ({} as NetEvent);
    Object.assign(slot, e);
    this.items[this.len++] = slot;
  }

  /**
   * Moves every event with tick <= `tick` into world.events (sets
   * eventCount). `filter` may veto events (e.g. own muzzle flashes already
   * shown locally).
   */
  release(tick: number, world: World, filter?: (e: NetEvent) => boolean): number {
    let out = 0;
    let keep = 0;
    for (let i = 0; i < this.len; i++) {
      const e = this.items[i]!;
      if (e.tick <= tick) {
        if (out < world.events.length && (!filter || filter(e))) Object.assign(world.events[out++]!, e);
        this.spare.push(e);
      } else {
        this.items[keep++] = e;
      }
    }
    this.len = keep;
    world.eventCount = out;
    return out;
  }
}
