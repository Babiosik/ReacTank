import { navDistances, navIndexAt, type NavGrid } from '../bots/nav';
import { FLAG_FROM_BASE, FlagPhase, flagEventTeam } from '../sim/flags';
import { EventType, type GameEvent, type World } from '../sim/types';

/**
 * Capture the flag points (stage 16a). A capture pays `ctf.capturePool`:
 * `stealShare` to whoever took the flag off the enemy base, `captureShare`
 * to whoever brought it home, the rest split among its carriers in
 * proportion to how much each shortened the flag's driving distance home
 * (nav grid distance field from each base; driving away earns 0, never less).
 * Pure: Match feeds it the sim's flag events and calls `trackCarriers` each
 * tick; points go out through `credit`. Allocation-free after creation.
 */
export interface CtfTracker {
  nav: NavGrid;
  /** Driving distance to team t's base for every nav cell (Infinity = unreachable). */
  home: [Float64Array, Float64Array];
  /** By flag team: meters of way home won by each tank id while carrying it. */
  progress: [Float64Array, Float64Array];
  /** By flag team: the carrier's distance home on the previous tick (NaN = unknown). */
  last: [number, number];
  /** By flag team: tank that took it off its base (-1: none / returned since). */
  stealer: [number, number];
  /** By team: captures / steals off the enemy base / own flag returned by touch. */
  captures: [number, number];
  steals: [number, number];
  returns: [number, number];
}

/** Radius the distance fields are built for: small, so every hull's cells count. */
const HOME_RADIUS = 0.8;

export function createCtfTracker(world: World, nav: NavGrid): CtfTracker {
  const n = world.nextTankId + 1;
  const home = [0, 1].map((t) => {
    const f = world.flags.flags[t]!;
    return navDistances(nav, [{ x: f.baseX, y: f.baseY }], HOME_RADIUS);
  }) as [Float64Array, Float64Array];
  return {
    nav,
    home,
    progress: [new Float64Array(n), new Float64Array(n)],
    last: [NaN, NaN],
    stealer: [-1, -1],
    captures: [0, 0],
    steals: [0, 0],
    returns: [0, 0],
  };
}

/** Driving distance from (x, y) to team `team`'s base (Infinity: off the nav grid / unreachable). */
export function distanceHome(tr: CtfTracker, team: number, x: number, y: number): number {
  const i = navIndexAt(tr.nav, x, y);
  return i < 0 ? Infinity : tr.home[team]![i]!;
}

/** Once per tick after stepWorld: credits each carrier for the way home it won this tick. */
export function trackCarriers(tr: CtfTracker, world: World): void {
  for (const f of world.flags.flags) {
    if (f.phase !== FlagPhase.Carried) continue;
    const d = distanceHome(tr, 1 - f.team, f.x, f.y);
    const prev = tr.last[f.team]!;
    if (Number.isFinite(d) && Number.isFinite(prev) && prev > d && f.carrierId >= 0 && f.carrierId < tr.progress[f.team]!.length) {
      tr.progress[f.team]![f.carrierId]! += prev - d;
    }
    tr.last[f.team] = Number.isFinite(d) ? d : NaN;
  }
}

function resetFlag(tr: CtfTracker, flagTeam: number): void {
  tr.progress[flagTeam]!.fill(0);
  tr.last[flagTeam] = NaN;
  tr.stealer[flagTeam] = -1;
}

/** Point sink: `points` for tank `tankId`; `kind` says what for (stats). */
export type CtfCredit = (tankId: number, points: number) => void;

/**
 * Handles one sim flag event: counters, pool payout on a capture, return
 * points. `teamOf` gives a tank's team (-1 unknown).
 */
export function onFlagEvent(tr: CtfTracker, world: World, e: Readonly<GameEvent>, credit: CtfCredit, teamOf: (tankId: number) => number): void {
  const cfg = world.config.ctf;
  const flagTeam = flagEventTeam(e.value);
  switch (e.type) {
    case EventType.FlagTake: {
      const enemy = 1 - flagTeam;
      if (e.value & FLAG_FROM_BASE) {
        resetFlag(tr, flagTeam);
        tr.stealer[flagTeam] = e.tankId;
        tr.steals[enemy]!++;
      }
      const d = distanceHome(tr, enemy, e.x, e.y);
      tr.last[flagTeam] = Number.isFinite(d) ? d : NaN;
      break;
    }
    case EventType.FlagDrop:
      tr.last[flagTeam] = NaN;
      if (e.sourceId >= 0 && teamOf(e.sourceId) === flagTeam) credit(e.sourceId, cfg.carrierKillBonus);
      break;
    case EventType.FlagReturn:
      resetFlag(tr, flagTeam);
      if (e.tankId >= 0) {
        tr.returns[flagTeam]!++;
        credit(e.tankId, cfg.returnScore);
      }
      break;
    case EventType.FlagCapture: {
      const team = 1 - flagTeam;
      tr.captures[team]!++;
      const carrier = e.tankId;
      const prog = tr.progress[flagTeam]!;
      // the last hop onto the base
      const last = tr.last[flagTeam]!;
      if (Number.isFinite(last) && last > 0 && carrier >= 0 && carrier < prog.length) prog[carrier]! += last;
      payout(tr, flagTeam, carrier, cfg.capturePool, cfg.stealShare, cfg.captureShare, credit);
      resetFlag(tr, flagTeam);
      break;
    }
  }
}

/** Splits the capture pool (exported for tests: the shares always add up to `pool`). */
export function payout(tr: CtfTracker, flagTeam: number, carrier: number, pool: number, stealShare: number, captureShare: number, credit: CtfCredit): void {
  const stealer = tr.stealer[flagTeam]!;
  credit(stealer >= 0 ? stealer : carrier, pool * stealShare);
  credit(carrier, pool * captureShare);
  const path = pool * Math.max(0, 1 - stealShare - captureShare);
  const prog = tr.progress[flagTeam]!;
  let total = 0;
  for (let i = 0; i < prog.length; i++) total += prog[i]!;
  if (total <= 0) {
    credit(carrier, path);
    return;
  }
  for (let i = 0; i < prog.length; i++) if (prog[i]! > 0) credit(i, (path * prog[i]!) / total);
}
