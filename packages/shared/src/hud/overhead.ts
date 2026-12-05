import type { WeaponConfig } from '../config';
import type { TankState } from '../sim/types';

/**
 * Rules for the overhead markers (ally HP bars, names). Pure so they are
 * testable; the renderer only draws what these decide.
 */

/** Settings choice: ally bars always, or only once the ally is damaged. */
export type AllyBarsMode = 'always' | 'damaged';

/** Names farther than this from the camera focus are hidden (clutter). */
export const NAME_MAX_DIST = 55;

/** HP bar over a tank: allies only (bots and players), never the own tank (the HUD shows it) nor enemies. */
export function showAllyBar(t: Readonly<TankState>, viewer: Readonly<TankState>, mode: AllyBarsMode): boolean {
  if (!t.alive || t.id === viewer.id || t.team !== viewer.team) return false;
  return mode === 'always' || t.hp < t.maxHp;
}

/** Name over every other living tank within `maxDist`; enemies' names are depth-tested (hidden behind walls). */
export function showName(t: Readonly<TankState>, viewer: Readonly<TankState>, distSq: number, maxDist = NAME_MAX_DIST): boolean {
  return t.alive && t.id !== viewer.id && distSq <= maxDist * maxDist;
}

/** Bar color by HP fraction: green (full) → yellow (half) → red (empty). Writes 0..1 RGB into `out`. */
export function hpColor<T extends { r: number; g: number; b: number }>(frac: number, out: T): T {
  const f = Math.min(1, Math.max(0, frac));
  if (f >= 0.5) {
    const k = (f - 0.5) * 2; // yellow (1, 0.85) → green (0.25, 0.9)
    out.r = 1 - 0.75 * k;
    out.g = 0.85 + 0.05 * k;
  } else {
    const k = f * 2; // red (0.95, 0.2) → yellow
    out.r = 0.95 + 0.05 * k;
    out.g = 0.2 + 0.65 * k;
  }
  out.b = 0.2;
  return out;
}

/** The weapon restores allies' HP (has `heal` in onHit): decided by data, never by id. */
export function healsAllies(w: Readonly<WeaponConfig>): boolean {
  for (const e of w.onHit) if ('heal' in e) return true;
  return false;
}

/**
 * The ally `t` is healing right now, or -1. A locked beam / stream target of
 * a healing weapon counts when it is on the same team.
 */
export function healTargetOf(t: Readonly<TankState>, w: Readonly<WeaponConfig>, tanks: readonly Readonly<TankState>[]): number {
  if (!t.alive || !t.firing || t.beamTargetId < 0 || !healsAllies(w)) return -1;
  for (const k of tanks) if (k.id === t.beamTargetId) return k.alive && k.team === t.team && k.id !== t.id ? k.id : -1;
  return -1;
}

/**
 * "Needs healing" marker on an ally's bar: only for a viewer with a healing
 * weapon, and only on wounded allies (an on-bar mark; no screen-edge arrows).
 */
export function needsHealMarker(t: Readonly<TankState>, viewer: Readonly<TankState>, viewerWeapon: Readonly<WeaponConfig>): boolean {
  return healsAllies(viewerWeapon) && showAllyBar(t, viewer, 'damaged');
}
