import { SPAWN_AUTO, SPAWN_BASE } from '../sim/spawn';
import type { World } from '../sim/types';

/**
 * Control points respawn place picker (stage 16b), pure: the places a dead
 * player of `team` can pick on the map scheme — the spawn zone and every own
 * point (attacked ones shown, but not pickable) — the default one (the own
 * free point nearest to where the tank died, as the crow flies: the server
 * decides by driving distance) and Q / E cycling. The client only sends a
 * wish; the server checks it at the respawn (sim/spawn.ts).
 */
export interface SpawnOption {
  /** SPAWN_BASE or a point index. */
  choice: number;
  /** '' for the base. */
  letter: string;
  /** Center, meters. */
  x: number;
  y: number;
  /** Not attacked (always true for the base). */
  available: boolean;
}

/** The base first, then own points in letter order. Allocates: call at UI rates. */
export function spawnOptions(world: World, team: number): SpawnOption[] {
  const out: SpawnOption[] = [];
  const zone = team === 0 || team === 1 ? world.map.zones[team] : undefined;
  if (zone && zone.length) {
    let x = 0;
    let y = 0;
    for (const c of zone) {
      x += c.x;
      y += c.y;
    }
    out.push({ choice: SPAWN_BASE, letter: '', x: x / zone.length, y: y / zone.length, available: true });
  }
  if (!world.points.on) return out;
  world.points.points.forEach((p, k) => {
    if (p.owner === team) out.push({ choice: k, letter: p.letter, x: p.x, y: p.y, available: !p.attacked });
  });
  return out;
}

/** The place picked when the player picks nothing: the nearest free own point, else the base. */
export function defaultSpawnChoice(options: readonly SpawnOption[], x: number, y: number): number {
  let best = SPAWN_BASE;
  let bestD = Infinity;
  for (const o of options) {
    if (o.choice < 0 || !o.available) continue;
    const d = Math.hypot(o.x - x, o.y - y);
    if (d < bestD) {
      best = o.choice;
      bestD = d;
    }
  }
  return best;
}

/** What the picker shows as picked: the player's pick while it is still pickable, else the default. */
export function shownSpawnChoice(options: readonly SpawnOption[], picked: number, x: number, y: number): number {
  if (picked !== SPAWN_AUTO && options.some((o) => o.choice === picked && o.available)) return picked;
  return defaultSpawnChoice(options, x, y);
}

/** The next (dir +1) / previous (-1) pickable place after `current`, wrapping. */
export function stepSpawnChoice(options: readonly SpawnOption[], current: number, dir: number): number {
  const open = options.filter((o) => o.available);
  if (!open.length) return SPAWN_BASE;
  const i = open.findIndex((o) => o.choice === current);
  const n = open.length;
  return open[(((i < 0 ? 0 : i + dir) % n) + n) % n]!.choice;
}
