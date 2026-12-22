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
  /** Modification levels (0..3); absent in rounds recorded before stage 9b (= 0). */
  hullLevel?: number;
  weaponLevel?: number;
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
  /** Most kills in a row without dying this round (mode/streaks.ts). */
  longestStreak: number;
  /** Progression rank (1-based) shown next to the name; 0 = none (guest). Bots: their difficulty's insignia. */
  rank: number;
  /** Loadout history, oldest first (a new entry on every spawn with a different hull / turret). */
  loadouts: LoadoutStats[];
  /** Supply drops picked up this round (stage 12b; anyone, bots too). */
  boxes: number;
  /** Crystals from those drops credited to the account (0 for guests / bots). */
  boxCrystals: number;
  /** Buff / medkit drops picked up this round by drop type id (stage 12c; only types taken at least once). */
  buffs: Record<string, number>;
  /** Capture the flag (stage 16a): enemy flags taken off their base / brought home, own flags returned by touch. */
  steals: number;
  captures: number;
  returns: number;
  /** Control points (stage 16b): points this player helped capture / neutralize (was in the circle). */
  pointCaptures: number;
  pointNeutralizes: number;
}

/** Control points totals of a round by team [blue, red] (stage 16b). */
export interface CpStats {
  captures: [number, number];
  neutralizes: [number, number];
}

/** Capture the flag totals of a round by team [blue, red] (stage 16a). */
export interface CtfStats {
  captures: [number, number];
  /** Enemy flags taken off their base. */
  steals: [number, number];
  /** Own flags returned by touch. */
  returns: [number, number];
}

/** Supply drops of one type in a round (stage 12b). */
export interface DropCounts {
  /** Picked up by anyone. */
  picked: number;
  /** Of them by bots. */
  bots: number;
  /** Lay their whole life untouched. */
  expired: number;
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
  return { id, name, team, bot, accountId, tankId, ...zeroCounters(), joinedTick: tick, leftTick: -1, score: 0, longestStreak: 0, rank: 0, loadouts: [], boxes: 0, boxCrystals: 0, buffs: {}, steals: 0, captures: 0, returns: 0, pointCaptures: 0, pointNeutralizes: 0 };
}

/** Starts a loadout segment unless the current one already matches. Returns the active segment. */
export function trackLoadout(p: ParticipantStats, hullId: string, weaponId: string, tick: number, hullLevel = 0, weaponLevel = 0): LoadoutStats {
  const last = p.loadouts[p.loadouts.length - 1];
  if (last && sameLoadout(last, hullId, weaponId, hullLevel, weaponLevel)) return last;
  const seg: LoadoutStats = { hullId, weaponId, hullLevel, weaponLevel, fromTick: tick, ...zeroCounters() };
  p.loadouts.push(seg);
  return seg;
}

/** Same hull / turret at the same modification levels. */
export function sameLoadout(s: Pick<LoadoutStats, 'hullId' | 'weaponId' | 'hullLevel' | 'weaponLevel'>, hullId: string, weaponId: string, hullLevel: number, weaponLevel: number): boolean {
  return s.hullId === hullId && s.weaponId === weaponId && (s.hullLevel ?? 0) === hullLevel && (s.weaponLevel ?? 0) === weaponLevel;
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
  /** Admin version of the map (`settings.mapId`) the round was played on (0 = built-in). */
  mapVersion: number;
  startTick: number;
  endTick: number;
  durationTicks: number;
  durationMs: number;
  /** 0 / 1, or -1 for a draw. */
  winner: number;
  score: [number, number];
  participants: ParticipantStats[];
  /** Supply drops by type id (stage 12b); absent when drops were off (offline, older rounds). */
  drops?: Record<string, DropCounts>;
  /** Capture the flag totals (stage 16a); absent in other modes. */
  ctf?: CtfStats;
  /** Control points totals (stage 16b); absent in other modes. */
  cp?: CpStats;
}

/** Rounded copy of a participant for results / scoreboards. */
export function roundedStats(p: ParticipantStats): ParticipantStats {
  return {
    ...p,
    damage: Math.round(p.damage),
    healing: Math.round(p.healing),
    score: Math.round(p.score),
    loadouts: p.loadouts.map((s) => ({ ...s, damage: Math.round(s.damage), healing: Math.round(s.healing) })),
    buffs: { ...p.buffs },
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
