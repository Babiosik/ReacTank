import { lerp, lerpAngle } from '../math';
import type { LagCompHook, TankState, World } from '../sim/types';
import { MAX_REWIND_TICKS } from './protocol';

const STRIDE = 5; // x, y, z, angle, alive

/** Teleports (respawn) are never interpolated across. */
const TELEPORT_DIST2 = 4 * 4;

/**
 * Ring buffer of tank poses for the last MAX_REWIND_TICKS ticks (server side),
 * and the hitscan lag compensation built on it: while a player's hitscan shot is
 * hit-tested, every other tank is put back where that player saw it (the
 * interpolated `viewTick` their client reported), then restored.
 * Fixed-size typed arrays: no allocation per tick or per shot.
 */
export class PoseHistory implements LagCompHook {
  private readonly frames: number;
  private readonly data: Float64Array;
  private readonly ticks: Int32Array;
  private readonly saved: Float64Array;
  private savedCount = 0;
  private active = false;

  /**
   * Returns the (fractional) server tick the shooter's client was drawing,
   * or a negative number for no rewind (bots).
   */
  viewTickOf: (shooter: TankState) => number = () => -1;

  constructor(
    private readonly maxTanks: number,
    frames = MAX_REWIND_TICKS + 2,
  ) {
    this.frames = frames;
    this.data = new Float64Array(frames * maxTanks * STRIDE);
    this.ticks = new Int32Array(frames).fill(-1);
    this.saved = new Float64Array(maxTanks * 4);
  }

  /** Call after every stepWorld: stores the poses for world.tick. */
  record(world: World): void {
    const f = world.tick % this.frames;
    this.ticks[f] = world.tick;
    const base = f * this.maxTanks * STRIDE;
    const tanks = world.tanks;
    for (let i = 0; i < tanks.length && i < this.maxTanks; i++) {
      const t = tanks[i]!;
      const o = base + i * STRIDE;
      this.data[o] = t.x;
      this.data[o + 1] = t.y;
      this.data[o + 2] = t.z;
      this.data[o + 3] = t.angle;
      this.data[o + 4] = t.alive ? 1 : 0;
    }
  }

  private frameOf(tick: number): number {
    const f = tick % this.frames;
    return this.ticks[f] === tick ? f : -1;
  }

  /**
   * Writes tank `i`'s pose at fractional `tick` into out[0..3]; false if the
   * history doesn't cover it or the tank was dead then.
   */
  poseAt(i: number, tick: number, out: Float64Array | number[]): boolean {
    const t0 = Math.floor(tick);
    const k = tick - t0;
    const fa = this.frameOf(t0);
    const fb = k > 0 ? this.frameOf(t0 + 1) : fa;
    if (fa < 0 || fb < 0) return false;
    const a = fa * this.maxTanks * STRIDE + i * STRIDE;
    const b = fb * this.maxTanks * STRIDE + i * STRIDE;
    const d = this.data;
    if (d[a + 4] === 0 || d[b + 4] === 0) return false;
    const dx = d[b]! - d[a]!;
    const dy = d[b + 1]! - d[a + 1]!;
    if (dx * dx + dy * dy > TELEPORT_DIST2) return false;
    out[0] = lerp(d[a]!, d[b]!, k);
    out[1] = lerp(d[a + 1]!, d[b + 1]!, k);
    out[2] = lerp(d[a + 2]!, d[b + 2]!, k);
    out[3] = lerpAngle(d[a + 3]!, d[b + 3]!, k);
    return true;
  }

  private readonly pose = new Float64Array(4);

  begin(world: World, shooter: TankState): void {
    this.active = false;
    let view = this.viewTickOf(shooter);
    if (!(view >= 0)) return;
    // Mid-step world.tick still names the last recorded tick (tanks have already moved this step).
    const now = world.tick;
    if (view > now) view = now;
    if (view < now - MAX_REWIND_TICKS) view = now - MAX_REWIND_TICKS;
    const tanks = world.tanks;
    const n = Math.min(tanks.length, this.maxTanks);
    const s = this.saved;
    for (let i = 0; i < n; i++) {
      const t = tanks[i]!;
      s[i * 4] = t.x;
      s[i * 4 + 1] = t.y;
      s[i * 4 + 2] = t.z;
      s[i * 4 + 3] = t.angle;
      if (t === shooter || !t.alive) continue;
      if (!this.poseAt(i, view, this.pose)) continue;
      t.x = this.pose[0]!;
      t.y = this.pose[1]!;
      t.z = this.pose[2]!;
      t.angle = this.pose[3]!;
    }
    this.savedCount = n;
    this.active = true;
  }

  end(world: World): void {
    if (!this.active) return;
    this.active = false;
    const s = this.saved;
    for (let i = 0; i < this.savedCount; i++) {
      const t = world.tanks[i]!;
      t.x = s[i * 4]!;
      t.y = s[i * 4 + 1]!;
      t.z = s[i * 4 + 2]!;
      t.angle = s[i * 4 + 3]!;
    }
  }
}
