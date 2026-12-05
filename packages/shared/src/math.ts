export const TAU = Math.PI * 2;

/** Normalizes an angle to [-PI, PI). */
export function wrapAngle(a: number): number {
  a = (a + Math.PI) % TAU;
  if (a < 0) a += TAU;
  return a - Math.PI;
}

/** Shortest-path angle interpolation. */
export function lerpAngle(a: number, b: number, t: number): number {
  return a + wrapAngle(b - a) * t;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Moves `cur` toward `target` by at most `maxDelta`. */
export function approach(cur: number, target: number, maxDelta: number): number {
  if (cur < target) return Math.min(cur + maxDelta, target);
  if (cur > target) return Math.max(cur - maxDelta, target);
  return cur;
}

/** Moves angle `cur` toward angle `target` by at most `maxDelta` along the shortest arc. */
export function approachAngle(cur: number, target: number, maxDelta: number): number {
  const d = wrapAngle(target - cur);
  if (Math.abs(d) <= maxDelta) return target;
  return wrapAngle(cur + Math.sign(d) * maxDelta);
}
