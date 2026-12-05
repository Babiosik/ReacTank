import { STEP_MS } from '../constants';
import type { MatchSettings, ModeId } from './settings';

export const MatchPhase = {
  Playing: 0,
  /** Round over: results screen, tanks frozen, then a restart. */
  Results: 1,
} as const;
export type MatchPhaseId = (typeof MatchPhase)[keyof typeof MatchPhase];

/** winner value of a drawn round. */
export const DRAW = -1;
/** winner value while the round is on. */
export const NO_WINNER = -2;

/** The results screen lasts this long before the next round starts. */
export const RESULTS_MS = 15_000;
export const RESULTS_TICKS = Math.round(RESULTS_MS / STEP_MS);

/** Round state. Time is counted in ticks only (deterministic). */
export interface MatchState {
  phase: MatchPhaseId;
  /** world.tick the round started at. */
  startTick: number;
  /** world.tick the round ended at (-1 while playing). */
  endTick: number;
  /** Team kills. */
  score: [number, number];
  /** 0 / 1, DRAW, or NO_WINNER while playing. */
  winner: number;
}

export function createMatchState(startTick = 0): MatchState {
  return { phase: MatchPhase.Playing, startTick, endTick: -1, score: [0, 0], winner: NO_WINNER };
}

/**
 * What makes a mode: how kills score and when a round ends. New modes (CTF…)
 * are new entries in MODES; Match only talks to this interface.
 */
export interface ModeRules {
  /** Team that scores for this kill, or -1 (self-destruct, falls, no enemy killer). */
  killScorer(killerTeam: number, victimTeam: number): number;
  /** The winner (0 / 1 / DRAW) if the round is over at `tick`, else NO_WINNER. */
  checkEnd(state: Readonly<MatchState>, settings: Readonly<MatchSettings>, tick: number): number;
}

export function timeLimitTicks(settings: Readonly<MatchSettings>): number {
  return settings.timeLimitMs === undefined ? 0 : Math.round(settings.timeLimitMs / STEP_MS);
}

/** Ticks until the time limit (0 without one or once over). */
export function ticksLeft(state: Readonly<MatchState>, settings: Readonly<MatchSettings>, tick: number): number {
  const limit = timeLimitTicks(settings);
  if (!limit) return 0;
  const now = state.phase === MatchPhase.Playing ? tick : state.endTick;
  return Math.max(0, state.startTick + limit - now);
}

function leader(score: readonly [number, number]): number {
  return score[0] === score[1] ? DRAW : score[0] > score[1] ? 0 : 1;
}

/** Team deathmatch: team kills; kill limit and / or time limit, whichever comes first. */
const tdm: ModeRules = {
  killScorer(killerTeam, victimTeam) {
    return killerTeam >= 0 && killerTeam !== victimTeam ? killerTeam : -1;
  },
  checkEnd(state, settings, tick) {
    const kl = settings.killLimit;
    if (kl !== undefined && (state.score[0] >= kl || state.score[1] >= kl)) return leader(state.score);
    const tl = timeLimitTicks(settings);
    if (tl && tick - state.startTick >= tl) return leader(state.score);
    return NO_WINNER;
  },
};

export const MODES: Record<ModeId, ModeRules> = { tdm };

/** Ukrainian labels for UI. */
export const MODE_NAMES: Record<ModeId, string> = { tdm: 'Командний бій' };
export const TEAM_NAMES = ['Сині', 'Червоні'] as const;
