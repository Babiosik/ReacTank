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
  /** Team score: kills (team deathmatch) / captures (capture the flag) / held point score (control points). */
  score: [number, number];
  /** 0 / 1, DRAW, or NO_WINNER while playing. */
  winner: number;
}

export function createMatchState(startTick = 0): MatchState {
  return { phase: MatchPhase.Playing, startTick, endTick: -1, score: [0, 0], winner: NO_WINNER };
}

/**
 * What makes a mode: how kills score and when a round ends. Each mode is an
 * entry in MODES (its settings / map needs are in MODE_DEFS, settings.ts);
 * Match only talks to this interface. Objective rules live in the sim
 * (capture the flag: sim/flags.ts), their points in the mode (mode/ctf.ts).
 */
export interface ModeRules {
  /** Team credited with this kill (killer's stats), or -1 (self-destruct, falls, no enemy killer). */
  killScorer(killerTeam: number, victimTeam: number): number;
  /** Credited kills add to the team score (team deathmatch); else only objectives do. */
  killsScore: boolean;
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
function enemyKill(killerTeam: number, victimTeam: number): number {
  return killerTeam >= 0 && killerTeam !== victimTeam ? killerTeam : -1;
}

const tdm: ModeRules = {
  killScorer: enemyKill,
  killsScore: true,
  checkEnd(state, settings, tick) {
    const kl = settings.killLimit;
    if (kl !== undefined && (state.score[0] >= kl || state.score[1] >= kl)) return leader(state.score);
    const tl = timeLimitTicks(settings);
    if (tl && tick - state.startTick >= tl) return leader(state.score);
    return NO_WINNER;
  },
};

/** Capture the flag: team score = captures; capture limit and / or time limit; more captures win, equal = draw. */
const ctf: ModeRules = {
  killScorer: enemyKill,
  killsScore: false,
  checkEnd(state, settings, tick) {
    const cl = settings.captureLimit;
    if (cl !== undefined && (state.score[0] >= cl || state.score[1] >= cl)) return leader(state.score);
    const tl = timeLimitTicks(settings);
    if (tl && tick - state.startTick >= tl) return leader(state.score);
    return NO_WINNER;
  },
};

/**
 * Control points: team score = what held points paid (sim/points.ts, every
 * second); score limit and / or time limit; more score wins, equal = draw.
 */
const cp: ModeRules = {
  killScorer: enemyKill,
  killsScore: false,
  checkEnd(state, settings, tick) {
    const pl = settings.pointLimit;
    if (pl !== undefined && (state.score[0] >= pl || state.score[1] >= pl)) return leader(state.score);
    const tl = timeLimitTicks(settings);
    if (tl && tick - state.startTick >= tl) return leader(state.score);
    return NO_WINNER;
  },
};

export const MODES: Record<ModeId, ModeRules> = { tdm, ctf, cp };

/** Ukrainian labels for UI. */
export const MODE_NAMES: Record<ModeId, string> = { tdm: 'Командний бій', ctf: 'Захоплення прапора', cp: 'Контроль точок' };
/** Short labels (battle list). */
export const MODE_SHORT: Record<ModeId, string> = { tdm: 'КБ', ctf: 'ЗП', cp: 'КТ' };
/** What a mode's score limit counts, for forms: "Ліміт вбивств" / "Ліміт захоплень" / "Ліміт очок". */
export const MODE_LIMIT_LABELS: Record<ModeId, string> = { tdm: 'Ліміт вбивств', ctf: 'Ліміт захоплень', cp: 'Ліміт очок' };
export const TEAM_NAMES = ['Сині', 'Червоні'] as const;
/**
 * The one source of team colors [blue, red]: CSS `--team0/--team1` (Tab
 * board, kill feed, lobby) are set from it, overhead names and ally HP bars
 * use it via `teamRgb`. Anything else (practice dummies) is neutral.
 */
export const TEAM_COLORS = ['#4ea3ff', '#ff5a4e'] as const;
export const NEUTRAL_TEAM_COLOR = '#d9ccb8';
/** Join dialog / create form buttons. */
export const TEAM_JOIN_LABELS = ['За синіх', 'За червоних'] as const;
/** Results screen: switch for the next round. */
export const TEAM_SWITCH_LABELS = ['Перейти до синіх', 'Перейти до червоних'] as const;

/**
 * Team the join dialog suggests: the one with fewer humans that still has a
 * seat (blue on a tie), -1 when both are full.
 */
export function defaultTeam(teams: readonly [{ humans: number; seats: number }, { humans: number; seats: number }]): number {
  const open = (t: number) => teams[t]!.humans < teams[t]!.seats;
  const order = teams[1].humans < teams[0].humans ? [1, 0] : [0, 1];
  for (const t of order) if (open(t)) return t;
  return -1;
}
