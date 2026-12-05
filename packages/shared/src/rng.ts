/**
 * Seeded PRNG (mulberry32). The whole state is one uint32, so it is trivially
 * serializable and two worlds with the same seed produce identical sequences.
 * `Math.random` is forbidden in this package (see test/purity.test.ts).
 */
export interface Rng {
  state: number;
}

export function createRng(seed: number): Rng {
  return { state: seed >>> 0 };
}

/** Uniform float in [0, 1). */
export function rngNext(rng: Rng): number {
  let t = (rng.state = (rng.state + 0x6d2b79f5) >>> 0);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

/** Uniform float in [lo, hi). */
export function rngRange(rng: Rng, lo: number, hi: number): number {
  return lo + (hi - lo) * rngNext(rng);
}

/** Uniform integer in [0, n). */
export function rngInt(rng: Rng, n: number): number {
  return Math.floor(rngNext(rng) * n);
}

export function rngPick<T>(rng: Rng, list: readonly T[]): T {
  if (list.length === 0) throw new Error('rngPick: empty list');
  return list[rngInt(rng, list.length)]!;
}

/** Roughly normal (sum of 3 uniforms), mean 0, range (-1, 1). */
export function rngSigned(rng: Rng): number {
  return (rngNext(rng) + rngNext(rng) + rngNext(rng)) / 1.5 - 1;
}
