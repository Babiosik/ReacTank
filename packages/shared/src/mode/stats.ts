import { STEP_MS } from '../constants';
import type { GameConfig } from '../config';
import type { MatchSettings } from './settings';

/** Counters shared by a participant and each of their loadout segments. */
export interface StatCounters {
  kills: number;
  deaths: number;
  /** HP actually removed from enemies. */
  damage: number;
  /** HP actually restored to allies. */
  healing: number;
  /**
   * Shots fired: one per projectile / hitscan shot; continuous weapons
   * (cone / beam) count one per firing tick.
   */
  shots: number;
  /** Shots that damaged or healed at least one tank (each shot counts once). */
  hits: number;
}

/** One loadout the participant drove this round, with the counters earned in it. */
export interface LoadoutStats extends StatCounters {
  hullId: string;
  weaponId: string;
  /** Tick the loadout went into play (spawn). It lasts until the next segment's fromTick or the end. */
  fromTick: number;
}

/** One participant of a round (a human, or a bot seat). Counters are mutated in place. */
export interface ParticipantStats extends StatCounters {
  /** Session id for humans, `bot:<tankId>` for bots. */
  id: string;
  name: string;
  team: number;
  bot: boolean;
  /** Admin account of a signed-in human (null: bot or guest). */
  accountId: number | null;
  tankId: number;
  joinedTick: number;
  /** Tick the participant left the seat (-1 = still there at the end). */
  leftTick: number;
  /** Ranking points (GameConfig.scoring weights at the moment each point was earned). */
  score: number;
  /** Loadout history, oldest first (a new entry on every spawn with a different hull / turret). */
  loadouts: LoadoutStats[];
}

export function zeroCounters(): StatCounters {
  return { kills: 0, deaths: 0, damage: 0, healing: 0, shots: 0, hits: 0 };
}

export function createParticipant(
  id: string,
  name: string,
  team: number,
  bot: boolean,
  tankId: number,
  tick: number,
  accountId: number | null = null,
): ParticipantStats {
  return { id, name, team, bot, accountId, tankId, ...zeroCounters(), joinedTick: tick, leftTick: -1, score: 0, loadouts: [] };
}

/** Starts a loadout segment unless the current one already matches. Returns the active segment. */
export function trackLoadout(p: ParticipantStats, hullId: string, weaponId: string, tick: number): LoadoutStats {
  const last = p.loadouts[p.loadouts.length - 1];
  if (last && last.hullId === hullId && last.weaponId === weaponId) return last;
  const seg: LoadoutStats = { hullId, weaponId, fromTick: tick, ...zeroCounters() };
  p.loadouts.push(seg);
  return seg;
}

/** Ticks each loadout segment lasted, given the tick the participant's time ended. */
export function segmentTicks(p: Pick<ParticipantStats, 'leftTick' | 'loadouts'>, endTick: number): number[] {
  const stop = p.leftTick >= 0 ? p.leftTick : endTick;
  return p.loadouts.map((s, i) => Math.max(0, (p.loadouts[i + 1]?.fromTick ?? stop) - s.fromTick));
}

/**
 * A finished round: the unit stats are kept in (stage 5 stores it in the
 * admin DB). Wall-clock times are added by whoever stores it.
 */
export interface MatchResult {
  settings: MatchSettings;
  seed: number;
  /** FNV hash of the balance JSON (see configVersion()). */
  configVersion: string;
  /** Admin balance version the round was played on (0 = built-in). */
  balanceVersion: number;
  startTick: number;
  endTick: number;
  durationTicks: number;
  durationMs: number;
  /** 0 / 1, or -1 for a draw. */
  winner: number;
  score: [number, number];
  participants: ParticipantStats[];
}

/** Rounded copy of a participant for results / scoreboards. */
export function roundedStats(p: ParticipantStats): ParticipantStats {
  return {
    ...p,
    damage: Math.round(p.damage),
    healing: Math.round(p.healing),
    score: Math.round(p.score),
    loadouts: p.loadouts.map((s) => ({ ...s, damage: Math.round(s.damage), healing: Math.round(s.healing) })),
  };
}

export function durationMs(ticks: number): number {
  return Math.round(ticks * STEP_MS);
}

/** Deterministic short hash of the balance config (FNV-1a over its JSON): tells result rows of different balances apart. */
export function configVersion(config: GameConfig): string {
  const json = JSON.stringify(config);
  let h = 2166136261;
  for (let i = 0; i < json.length; i++) h = Math.imul(h ^ json.charCodeAt(i), 16777619);
  return (h >>> 0).toString(16).padStart(8, '0');
}
