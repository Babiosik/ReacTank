/**
 * Pure rules for visual effects and battle "feel" (no three.js / DOM): the
 * per-preset effect budget, a fixed slot pool, hit markers, camera shake,
 * low-HP vignette, damage smoke and colour helpers. The renderer and HUD
 * in apps/game only apply what these decide.
 */
import type { GameConfig } from '../config';
import { EventType, type GameEvent } from '../sim/types';

export type FxLevel = 'low' | 'medium' | 'high' | 'ultra';

export interface FxBudget {
  /** Multiplier on particle counts and spray rates. */
  scale: number;
  /** Seconds a destroyed hull lies on the field (capped by the respawn). */
  wreckSec: number;
}

export const FX_BUDGET: Record<FxLevel, FxBudget> = {
  low: { scale: 0.35, wreckSec: 3 },
  medium: { scale: 0.7, wreckSec: 4 },
  high: { scale: 1, wreckSec: 5 },
  ultra: { scale: 1, wreckSec: 5 },
};

/**
 * Particle count for a burst of `base` at `scale`. `r` in [0,1) dithers the
 * fraction so small bursts still average out right; a non-empty burst never
 * scales down to nothing.
 */
export function fxCount(base: number, scale: number, r: number): number {
  if (base <= 0 || scale <= 0) return 0;
  return Math.max(1, Math.floor(base * scale + r));
}

/**
 * Fixed-capacity slot pool. `acquire` returns a free slot, or steals the
 * oldest one when every slot is busy (effects never fail, they just recycle).
 */
export class SlotPool {
  private readonly busy: Uint8Array;
  private readonly born: Float64Array;
  private clock = 0;
  private cursor = 0;
  private used = 0;

  constructor(readonly capacity: number) {
    this.busy = new Uint8Array(capacity);
    this.born = new Float64Array(capacity);
  }

  get active(): number {
    return this.used;
  }

  isBusy(i: number): boolean {
    return this.busy[i] === 1;
  }

  acquire(): number {
    const n = this.capacity;
    let slot = -1;
    if (this.used < n) {
      for (let k = 0; k < n; k++) {
        const i = (this.cursor + k) % n;
        if (this.busy[i] === 0) {
          slot = i;
          break;
        }
      }
    }
    if (slot < 0) {
      // full: recycle the oldest
      let oldest = 0;
      for (let i = 1; i < n; i++) if (this.born[i]! < this.born[oldest]!) oldest = i;
      slot = oldest;
    } else {
      this.busy[slot] = 1;
      this.used++;
    }
    this.born[slot] = this.clock++;
    this.cursor = (slot + 1) % n;
    return slot;
  }

  release(i: number): void {
    if (this.busy[i] === 0) return;
    this.busy[i] = 0;
    this.used--;
  }

  clear(): void {
    this.busy.fill(0);
    this.used = 0;
    this.cursor = 0;
  }
}

export type HitMarkerKind = 'hit' | 'kill';

/**
 * Hit marker for the viewer's own confirmed hits: only the authoritative Hit
 * / Kill events (server online, sim offline) count; the locally predicted
 * muzzle Fire never does. Healing does not emit Hit events.
 */
export function hitMarkerFor(e: Readonly<GameEvent>, playerId: number): HitMarkerKind | null {
  if (e.sourceId !== playerId || e.tankId === playerId || e.tankId < 0) return null;
  if (e.type === EventType.Kill) return 'kill';
  if (e.type === EventType.Hit && e.value > 0) return 'hit';
  return null;
}

/** Explosions closer than this shake the camera (meters). */
export const SHAKE_RANGE = 22;

/**
 * Camera shake as decaying "trauma" (0..1); the offset grows with trauma²
 * so small knocks stay subtle. Disabled = always zero.
 */
export class CameraShake {
  enabled = true;
  trauma = 0;
  /** Trauma lost per second. */
  decay = 1.6;
  /** Max offset in meters at trauma 1. */
  amplitude = 0.55;
  private time = 0;

  add(amount: number): void {
    if (!this.enabled || amount <= 0) return;
    this.trauma = Math.min(1, this.trauma + amount);
  }

  /** Explosion of `power` (≈ blast radius or 1) at distance `dist`. */
  explosion(dist: number, power: number): void {
    if (dist >= SHAKE_RANGE) return;
    const k = 1 - dist / SHAKE_RANGE;
    this.add(Math.min(0.6, 0.12 * power) * k * k);
  }

  /** The viewer took `damage` out of `maxHp`. */
  hitMe(damage: number, maxHp: number): void {
    this.add(Math.min(0.45, 0.08 + (damage / Math.max(1, maxHp)) * 1.2));
  }

  update(dt: number): void {
    this.time += dt;
    if (!this.enabled) this.trauma = 0;
    else this.trauma = Math.max(0, this.trauma - this.decay * dt);
  }

  /** Offset along one of three axes (0..2), smooth pseudo-noise. */
  offset(axis: number): number {
    if (this.trauma <= 0) return 0;
    const t = this.time * 23 + axis * 17.3;
    const n = Math.sin(t) * 0.6 + Math.sin(t * 2.31 + 1.7) * 0.4;
    return n * this.trauma * this.trauma * this.amplitude;
  }
}

/** Red screen-edge vignette strength 0..1 from the own HP fraction. */
export const VIGNETTE_HP = 0.35;
export function lowHpVignette(hp01: number, alive: boolean): number {
  if (!alive || hp01 >= VIGNETTE_HP) return 0;
  return Math.min(1, 1 - Math.max(0, hp01) / VIGNETTE_HP);
}

/** Damaged tanks smoke below this HP fraction. */
export const SMOKE_HP = 0.3;
/** Smoke puffs per second (before the budget scale); denser the closer to death. */
export function smokeRate(hp01: number): number {
  if (hp01 >= SMOKE_HP || hp01 <= 0) return 0;
  return 6 + 18 * (1 - hp01 / SMOKE_HP);
}

/** Mixes `a` toward `b` by `k` (0..1), 0xRRGGBB. */
export function mixHex(a: number, b: number, k: number): number {
  const ch = (s: number) => {
    const x = (a >> s) & 0xff;
    const y = (b >> s) & 0xff;
    return Math.round(x + (y - x) * k) & 0xff;
  };
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
}

export function lighten(hex: number, k: number): number {
  return mixHex(hex, 0xffffff, k);
}

export interface StatusColors {
  burn: number;
  slow: number;
}

/**
 * Status-effect colours on tanks come from the weapons that inflict them
 * (first weapon with a burn / slow onHit), never from weapon ids.
 */
export function statusColors(config: Readonly<GameConfig>, out: StatusColors): StatusColors {
  out.burn = 0xff6a1a;
  out.slow = 0xc8f0ff;
  let burn = false;
  let slow = false;
  for (const id in config.weapons) {
    const w = config.weapons[id]!;
    for (const e of w.onHit) {
      if (!burn && 'burn' in e) {
        out.burn = w.color;
        burn = true;
      } else if (!slow && 'slow' in e) {
        out.slow = w.color;
        slow = true;
      }
    }
  }
  return out;
}
