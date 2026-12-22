import type { WeaponConfig } from '../config';
import { NEUTRAL_TEAM_COLOR, TEAM_COLORS } from '../mode/rules';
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

/** '#rrggbb' → 0..1 RGB (once, at module load). */
function hexRgb(hex: string): readonly [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
const TEAM_RGB = TEAM_COLORS.map(hexRgb);
const NEUTRAL_RGB = hexRgb(NEUTRAL_TEAM_COLOR);

/**
 * Overhead color of a tank: its team's color (TEAM_COLORS), the same for the
 * name and the ally HP bar fill and for allies and enemies alike; HP is read
 * from the bar's length. Writes 0..1 RGB into `out`.
 */
export function teamRgb<T extends { r: number; g: number; b: number }>(team: number, out: T): T {
  const c = TEAM_RGB[team] ?? NEUTRAL_RGB;
  out.r = c[0];
  out.g = c[1];
  out.b = c[2];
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
