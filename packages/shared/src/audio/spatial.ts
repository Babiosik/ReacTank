/**
 * Cheap positional audio (no PannerNode / HRTF: a gain and a stereo pan per
 * voice). Coordinates are sim (x, y). The listener sits at the local tank
 * and faces the camera yaw; right of the yaw is +pan.
 */

/** Full volume inside this distance, meters. */
export const REF_DISTANCE = 6;

export interface Spatial {
  gain: number;
  /** -1 left .. 1 right. */
  pan: number;
}

export interface Listener {
  x: number;
  y: number;
  /** Camera yaw, sim radians (forward = (cos, sin)). */
  yaw: number;
}

/**
 * Gain falls off smoothly from 1 at REF_DISTANCE to 0 at `range`
 * ((1 - t)^2). Pan is the sideways component of the direction, faded to 0
 * near the listener (an explosion under the tank is not "hard left").
 */
export function spatialize(out: Spatial, l: Listener, x: number, y: number, range: number): Spatial {
  const dx = x - l.x;
  const dy = y - l.y;
  const d = Math.hypot(dx, dy);
  const span = Math.max(1e-6, range - REF_DISTANCE);
  const t = Math.min(1, Math.max(0, (d - REF_DISTANCE) / span));
  out.gain = (1 - t) * (1 - t);
  if (d < 1e-6) {
    out.pan = 0;
    return out;
  }
  // Right of forward (cos, sin) in sim/three space is (-sin, cos).
  const side = (dx * -Math.sin(l.yaw) + dy * Math.cos(l.yaw)) / d;
  out.pan = Math.max(-1, Math.min(1, side * Math.min(1, d / REF_DISTANCE)));
  return out;
}

/** Engine pitch (playback rate) from |speed| / maxSpeed. */
export function engineRate(speed: number, maxSpeed: number): number {
  const k = maxSpeed > 0 ? Math.min(1, Math.abs(speed) / maxSpeed) : 0;
  return 0.75 + 0.65 * k;
}

/** Engine loudness factor: idle hum, louder when moving. */
export function engineGain(speed: number, maxSpeed: number): number {
  const k = maxSpeed > 0 ? Math.min(1, Math.abs(speed) / maxSpeed) : 0;
  return 0.45 + 0.55 * k;
}

/** Charge hum pitch from charge progress 0..1. */
export function chargeRate(progress: number): number {
  return 0.6 + 1.1 * Math.min(1, Math.max(0, progress));
}
