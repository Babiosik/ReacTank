import { canCapture, inPoint, pointEventIndex, pointEventTeam, pushingTeam } from '../sim/points';
import { EventType, type GameEvent, type TankState, type World } from '../sim/types';

/**
 * Control points personal points (stage 16b). An enemy point taken all the
 * way pays `cp.capturePool`: `neutralizeShare` of it when its owner is gone
 * (neutralized), the rest when the team takes it (a neutral point pays only
 * that rest). Each payout is split among the tanks of the team by the time
 * they spent in the circle pushing it (neutralizing and capturing) since the
 * team last took that point. A kill in (or from) the circle of an own point
 * pays `defenseBonus` on top. Held points pay the team score, not players
 * (sim/points.ts). Pure: Match calls `trackPoints` each tick after the
 * tick's events (a capture tick pays out before the shares reset); points
 * go out through `credit`, counters through `tally`.
 */
export interface CpTracker {
  /** By point * 2 + team, by tank id: ms spent pushing that point. */
  share: Float64Array[];
  /** By team: points taken / neutralized. */
  captures: [number, number];
  neutralizes: [number, number];
}

export type CpCredit = (tankId: number, points: number) => void;
/** A tank took part in a capture / neutralization (stats). */
export type CpTally = (tankId: number, kind: 'capture' | 'neutralize') => void;

export function createCpTracker(world: World): CpTracker {
  const n = world.nextTankId + 1;
  const share: Float64Array[] = [];
  for (let i = 0; i < world.points.points.length * 2; i++) share.push(new Float64Array(n));
  return { share, captures: [0, 0], neutralizes: [0, 0] };
}

/** Once per tick after stepWorld and its events: time in the circles of the tanks pushing a point. */
export function trackPoints(tr: CpTracker, world: World, dtMs: number): void {
  const pts = world.points.points;
  const tanks = world.tanks;
  for (let k = 0; k < pts.length; k++) {
    const p = pts[k]!;
    const team = pushingTeam(p);
    if (team < 0) continue;
    const full = p.owner === team && p.progress * (team === 0 ? 1 : -1) >= 1;
    const sh = tr.share[k * 2 + team]!;
    if (full) {
      // held and topped up: time spent restoring it pays nothing
      if (p.inside[team]! > 0) sh.fill(0);
      continue;
    }
    for (let i = 0; i < tanks.length; i++) {
      const t = tanks[i]!;
      if (t.team === team && t.id < sh.length && canCapture(t) && inPoint(p, t)) sh[t.id]! += dtMs;
    }
  }
}

function split(sh: Float64Array, pool: number, credit: CpCredit, tally: CpTally, kind: 'capture' | 'neutralize'): void {
  let total = 0;
  for (let i = 0; i < sh.length; i++) total += sh[i]!;
  if (total <= 0) return;
  for (let i = 0; i < sh.length; i++) {
    if (sh[i]! <= 0) continue;
    if (pool > 0) credit(i, (pool * sh[i]!) / total);
    tally(i, kind);
  }
}

/** A sim point event: counters and the pool payout. */
export function onPointEvent(tr: CpTracker, world: World, e: Readonly<GameEvent>, credit: CpCredit, tally: CpTally): void {
  const cfg = world.config.cp;
  const k = pointEventIndex(e.value);
  const team = pointEventTeam(e.value);
  const own = tr.share[k * 2 + team];
  const other = tr.share[k * 2 + 1 - team];
  if (!own || !other) return;
  if (e.type === EventType.PointNeutralize) {
    tr.neutralizes[team]!++;
    split(own, cfg.capturePool * cfg.neutralizeShare, credit, tally, 'neutralize');
    other.fill(0);
  } else if (e.type === EventType.PointCapture) {
    tr.captures[team]!++;
    split(own, cfg.capturePool * Math.max(0, 1 - cfg.neutralizeShare), credit, tally, 'capture');
    own.fill(0);
    other.fill(0);
  }
}

/** A kill by `killer` counts as defence: it or the victim stands in the circle of a point the killer's team holds. */
export function defenseKill(world: World, killer: TankState, victim: TankState): boolean {
  if (killer.team === victim.team || (killer.team !== 0 && killer.team !== 1)) return false;
  for (const p of world.points.points) {
    if (p.owner === killer.team && (inPoint(p, victim) || inPoint(p, killer))) return true;
  }
  return false;
}
