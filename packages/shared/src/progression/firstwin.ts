import type { ProgressionConfig } from '../config';
import type { MatchResult } from '../mode/stats';

/**
 * First win of the day: the first WON round of a calendar day (in
 * `progression.dayTimeZone`, Europe/Kyiv by default) pays
 * `firstWinMultiplier` × its XP and crystals. Draws, losses and rounds that
 * pay nothing (AFK / low participation, see roundReward) neither get nor use
 * it. The admin decides authoritatively when it credits a round (users
 * .last_win_bonus_at, compare-and-set); the game server only predicts it for
 * the results screen. Times are epoch ms; nothing here reads the clock.
 */

const formats = new Map<string, Intl.DateTimeFormat>();

function format(tz: string): Intl.DateTimeFormat {
  let f = formats.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
    formats.set(tz, f);
  }
  return f;
}

/** True if `tz` is an IANA time zone this runtime knows. */
export function isTimeZone(tz: string): boolean {
  try {
    format(tz);
    return true;
  } catch {
    return false;
  }
}

interface Wall {
  y: number;
  m: number;
  d: number;
  h: number;
  mi: number;
  s: number;
}

function wall(t: number, tz: string): Wall {
  const w: Wall = { y: 0, m: 0, d: 0, h: 0, mi: 0, s: 0 };
  for (const p of format(tz).formatToParts(t)) {
    const v = Number(p.value);
    if (p.type === 'year') w.y = v;
    else if (p.type === 'month') w.m = v;
    else if (p.type === 'day') w.d = v;
    else if (p.type === 'hour') w.h = v % 24;
    else if (p.type === 'minute') w.mi = v;
    else if (p.type === 'second') w.s = v;
  }
  return w;
}

/** Local wall time minus UTC at instant t (ms; +2 h / +3 h in Kyiv). */
function offset(t: number, tz: string): number {
  const w = wall(t, tz);
  const sec = Math.floor(t / 1000) * 1000;
  return Date.UTC(w.y, w.m - 1, w.d, w.h, w.mi, w.s) - sec;
}

/** Instant of local midnight of the given local date (handles DST: the offset is taken at midnight itself). */
function midnight(y: number, m: number, d: number, tz: string): number {
  const local = Date.UTC(y, m - 1, d);
  let t = local - offset(local, tz);
  t = local - offset(t, tz);
  return t;
}

/** Start (local midnight) of the day instant t falls in. */
export function dayStart(t: number, tz: string): number {
  const w = wall(t, tz);
  return midnight(w.y, w.m, w.d, tz);
}

/** Start of the next day (when the bonus comes back). */
export function nextDayStart(t: number, tz: string): number {
  const w = wall(t, tz);
  return midnight(w.y, w.m, w.d + 1, tz);
}

/** Local calendar date 'YYYY-MM-DD' of instant t. */
export function dayKey(t: number, tz: string): string {
  const w = wall(t, tz);
  return `${w.y}-${String(w.m).padStart(2, '0')}-${String(w.d).padStart(2, '0')}`;
}

/** Bonus still unused on the day of `now` (never used = available). */
export function firstWinAvailable(lastBonusAt: number | null | undefined, now: number, tz: string): boolean {
  return lastBonusAt == null || lastBonusAt < dayStart(now, tz);
}

export interface FirstWinStatus {
  available: boolean;
  /** When it is available again (null while available). */
  nextAt: number | null;
}

/** Lobby badge: «available» or «next in 5 h 12 min». */
export function firstWinStatus(lastBonusAt: number | null | undefined, now: number, tz: string): FirstWinStatus {
  return firstWinAvailable(lastBonusAt, now, tz) ? { available: true, nextAt: null } : { available: false, nextAt: nextDayStart(now, tz) };
}

/** «5 год 12 хв» / «12 хв» until `nextAt` (rounded up to the minute). */
export function formatWait(ms: number): string {
  const min = Math.max(1, Math.ceil(ms / 60_000));
  const h = Math.floor(min / 60);
  return h > 0 ? `${h} год ${min % 60} хв` : `${min} хв`;
}

/** What accountWon reads (a MatchResult or its MatchRecord wire form). */
export interface WinnerView {
  winner: MatchResult['winner'];
  participants: readonly Pick<MatchResult['participants'][number], 'bot' | 'accountId' | 'team'>[];
}

/** The account won this round: one of its stints was on the winning team (draws: nobody). */
export function accountWon(r: WinnerView, accountId: number): boolean {
  return r.winner >= 0 && r.participants.some((p) => !p.bot && p.accountId === accountId && p.team === r.winner);
}

/** A round reward with the first-win multiplier applied. */
export function withFirstWin<R extends { xp: number; crystals: number }>(p: Pick<ProgressionConfig, 'firstWinMultiplier'>, r: R): R {
  return { ...r, xp: Math.round(r.xp * p.firstWinMultiplier), crystals: Math.round(r.crystals * p.firstWinMultiplier) };
}
