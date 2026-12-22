import { STEP_MS } from '../constants';
import { kdRatio } from './scoring';
import { segmentTicks, type DropCounts, type MatchResult, type ParticipantStats, type StatCounters } from './stats';

/** A participant as stored / posted: rounds recorded before scoring have no score. */
export type StoredParticipant = Omit<ParticipantStats, 'score' | 'rank' | 'longestStreak'> & { score?: number; rank?: number; longestStreak?: number };

/**
 * Match-history statistics: pure aggregation over stored rows. The admin
 * panel only queries rows and renders what these functions return (formulas
 * stay here, testable and shared).
 */

/** One loadout segment as stored (counters + time in play). */
export interface SegmentRow extends StatCounters {
  hullId: string;
  weaponId: string;
  /** Modification levels (absent in rounds before stage 9b = 0). */
  hullLevel?: number;
  weaponLevel?: number;
  ms: number;
}

/** One participant of one stored match. */
export interface PlayerMatchRow extends StatCounters {
  matchId: number;
  balanceVersion: number;
  accountId: number | null;
  bot: boolean;
  team: number;
  /** true = their team won, false = lost, null = draw. */
  won: boolean | null;
  /** Time in the seat, ms. */
  playedMs: number;
  /** Ranking points (null: recorded before scoring existed). */
  score: number | null;
  segments: SegmentRow[];
}

/** Derived numbers for a set of counters. */
export interface StatSummary extends StatCounters {
  matches: number;
  wins: number;
  losses: number;
  draws: number;
  ms: number;
  /** wins / (wins + losses), 0..1 (null without decided matches). */
  winRate: number | null;
  /** Kills per death (= kills without deaths), see kdRatio. */
  kd: number;
  /** hits / shots, 0..1 (null without shots). */
  accuracy: number | null;
  damagePerMin: number;
  healingPerMin: number;
  /** Mean score per round over the rows that have one (null: none do). */
  avgScore: number | null;
  /** Rows the average is over. */
  scoredMatches: number;
}

function zero(): StatCounters & { ms: number } {
  return { kills: 0, deaths: 0, damage: 0, healing: 0, shots: 0, hits: 0, ms: 0 };
}

function add(into: StatCounters & { ms: number }, c: StatCounters, ms: number): void {
  into.kills += c.kills;
  into.deaths += c.deaths;
  into.damage += c.damage;
  into.healing += c.healing;
  into.shots += c.shots;
  into.hits += c.hits;
  into.ms += ms;
}

function derive(
  c: StatCounters & { ms: number },
  matches: number,
  wins: number,
  losses: number,
  draws: number,
  scoreSum = 0,
  scored = 0,
): StatSummary {
  const min = c.ms / 60_000;
  return {
    ...c,
    matches,
    wins,
    losses,
    draws,
    winRate: wins + losses > 0 ? wins / (wins + losses) : null,
    kd: kdRatio(c.kills, c.deaths),
    accuracy: c.shots > 0 ? c.hits / c.shots : null,
    damagePerMin: min > 0 ? c.damage / min : 0,
    healingPerMin: min > 0 ? c.healing / min : 0,
    avgScore: scored > 0 ? scoreSum / scored : null,
    scoredMatches: scored,
  };
}

/** Totals, win rate, K/D, accuracy and per-minute rates over whole-match rows. */
export function summarize(rows: readonly PlayerMatchRow[]): StatSummary {
  const c = zero();
  const ids = new Set<number>();
  let wins = 0;
  let losses = 0;
  let draws = 0;
  let scoreSum = 0;
  let scored = 0;
  for (const r of rows) {
    add(c, r, r.playedMs);
    if (r.score !== null) {
      scoreSum += r.score;
      scored++;
    }
    if (ids.has(r.matchId)) continue;
    ids.add(r.matchId);
    if (r.won === true) wins++;
    else if (r.won === false) losses++;
    else draws++;
  }
  return derive(c, ids.size, wins, losses, draws, scoreSum, scored);
}

export type GroupKey = 'weaponId' | 'hullId';

export interface GroupSummary extends StatSummary {
  id: string;
  /** Share of the rows' total time spent in this group, 0..1. */
  share: number;
}

/**
 * Per turret (or hull) from loadout segments, so a mid-match garage change
 * credits each turret only with what it did. Sorted by time played (favourite first).
 */
export function summarizeBy(rows: readonly PlayerMatchRow[], key: GroupKey): GroupSummary[] {
  const groups = new Map<string, { c: StatCounters & { ms: number }; m: Map<number, boolean | null> }>();
  let total = 0;
  for (const r of rows) {
    for (const s of r.segments) {
      let g = groups.get(s[key]);
      if (!g) groups.set(s[key], (g = { c: zero(), m: new Map() }));
      add(g.c, s, s.ms);
      g.m.set(r.matchId, r.won);
      total += s.ms;
    }
  }
  const out: GroupSummary[] = [];
  for (const [id, g] of groups) {
    let wins = 0;
    let losses = 0;
    let draws = 0;
    for (const w of g.m.values()) {
      if (w === true) wins++;
      else if (w === false) losses++;
      else draws++;
    }
    out.push({ id, share: total > 0 ? g.c.ms / total : 0, ...derive(g.c, g.m.size, wins, losses, draws) });
  }
  return out.sort((a, b) => b.ms - a.ms || a.id.localeCompare(b.id));
}

export interface VersionPoint extends GroupSummary {
  balanceVersion: number;
}

/**
 * Turret efficiency per balance version (did a rebalance help?): one point
 * per (version, turret), versions ascending. Bots included by default, since
 * they play every turret with the same skill.
 */
export function weaponByVersion(rows: readonly PlayerMatchRow[]): VersionPoint[] {
  const byVersion = new Map<number, PlayerMatchRow[]>();
  for (const r of rows) {
    let list = byVersion.get(r.balanceVersion);
    if (!list) byVersion.set(r.balanceVersion, (list = []));
    list.push(r);
  }
  const out: VersionPoint[] = [];
  for (const v of [...byVersion.keys()].sort((a, b) => a - b)) {
    for (const g of summarizeBy(byVersion.get(v)!, 'weaponId')) out.push({ balanceVersion: v, ...g });
  }
  return out;
}

export interface HeadToHead {
  /** Matches both accounts played. */
  together: number;
  sameTeam: { matches: number; wins: number; losses: number; draws: number };
  /** Opposite teams: wins of A, wins of B, draws. */
  versus: { matches: number; winsA: number; winsB: number; draws: number };
  a: StatSummary;
  b: StatSummary;
}

/** Account A against account B over the matches both played. */
export function headToHead(rows: readonly PlayerMatchRow[], a: number, b: number): HeadToHead {
  const byMatch = new Map<number, { a?: PlayerMatchRow; b?: PlayerMatchRow }>();
  for (const r of rows) {
    if (r.accountId !== a && r.accountId !== b) continue;
    let e = byMatch.get(r.matchId);
    if (!e) byMatch.set(r.matchId, (e = {}));
    if (r.accountId === a) e.a ??= r;
    else e.b ??= r;
  }
  const res: HeadToHead = {
    together: 0,
    sameTeam: { matches: 0, wins: 0, losses: 0, draws: 0 },
    versus: { matches: 0, winsA: 0, winsB: 0, draws: 0 },
    a: summarize([]),
    b: summarize([]),
  };
  const rowsA: PlayerMatchRow[] = [];
  const rowsB: PlayerMatchRow[] = [];
  for (const e of byMatch.values()) {
    if (!e.a || !e.b) continue;
    res.together++;
    rowsA.push(e.a);
    rowsB.push(e.b);
    if (e.a.team === e.b.team) {
      res.sameTeam.matches++;
      if (e.a.won === true) res.sameTeam.wins++;
      else if (e.a.won === false) res.sameTeam.losses++;
      else res.sameTeam.draws++;
    } else {
      res.versus.matches++;
      if (e.a.won === true) res.versus.winsA++;
      else if (e.b.won === true) res.versus.winsB++;
      else res.versus.draws++;
    }
  }
  res.a = summarize(rowsA);
  res.b = summarize(rowsB);
  return res;
}

/** Stored rows of one result (what the admin writes into match_players), in participant order. */
export function playerRows(matchId: number, r: Omit<MatchResult, 'participants'> & { participants: StoredParticipant[] }): PlayerMatchRow[] {
  return r.participants.map((p) => participantRow(matchId, r, p));
}

export function participantRow(matchId: number, r: Pick<MatchResult, 'balanceVersion' | 'winner' | 'startTick' | 'endTick'>, p: StoredParticipant): PlayerMatchRow {
  const ticks = segmentTicks(p, r.endTick);
  const stop = p.leftTick >= 0 ? p.leftTick : r.endTick;
  const from = Math.max(p.joinedTick, r.startTick);
  return {
    matchId,
    balanceVersion: r.balanceVersion,
    accountId: p.accountId,
    bot: p.bot,
    team: p.team,
    won: r.winner < 0 ? null : r.winner === p.team,
    playedMs: Math.round(Math.max(0, stop - from) * STEP_MS),
    score: p.score ?? null,
    kills: p.kills,
    deaths: p.deaths,
    damage: p.damage,
    healing: p.healing,
    shots: p.shots,
    hits: p.hits,
    segments: p.loadouts.map((s, i) => ({
      hullId: s.hullId,
      weaponId: s.weaponId,
      hullLevel: s.hullLevel ?? 0,
      weaponLevel: s.weaponLevel ?? 0,
      ms: Math.round(ticks[i]! * STEP_MS),
      kills: s.kills,
      deaths: s.deaths,
      damage: s.damage,
      healing: s.healing,
      shots: s.shots,
      hits: s.hits,
    })),
  };
}

/** The loadout a participant spent the most time in (the match list shows it). */
export function mainLoadout(row: PlayerMatchRow): SegmentRow | null {
  let best: SegmentRow | null = null;
  for (const s of row.segments) if (!best || s.ms > best.ms) best = s;
  return best;
}

// ---- Supply drops (stage 12b) -------------------------------------------------

/** One stored match with drops on: what fell and what accounts got. */
export interface DropMatchRow {
  durationMs: number;
  drops: Record<string, DropCounts>;
  /** Seat time of signed-in humans in the match, ms (summed over them). */
  accountMs: number;
  /** Drop crystals credited to them. */
  boxCrystals: number;
}

export interface DropTypeSummary extends DropCounts {
  id: string;
  /** Picked up by humans. */
  humans: number;
  /** humans / picked (null: none picked). */
  humanShare: number | null;
  /** Picked per hour of battle with drops (null: no battle time). */
  perHour: number | null;
}

export interface DropSummary {
  matches: number;
  /** Battle time with drops on, hours. */
  hours: number;
  byType: DropTypeSummary[];
  /** Crystals credited from drops in total, and per hour of an account's play (null: no account play). */
  crystals: number;
  crystalsPerAccountHour: number | null;
}

/** Drops "humans vs bots" and the drop crystals an account earns per hour (admin Stats, to tune the frequency). */
export function summarizeDrops(rows: readonly DropMatchRow[]): DropSummary {
  const by = new Map<string, DropTypeSummary>();
  let ms = 0;
  let accountMs = 0;
  let crystals = 0;
  for (const r of rows) {
    ms += r.durationMs;
    accountMs += r.accountMs;
    crystals += r.boxCrystals;
    for (const [id, c] of Object.entries(r.drops)) {
      const s = by.get(id) ?? { id, picked: 0, bots: 0, expired: 0, humans: 0, humanShare: null, perHour: null };
      s.picked += c.picked;
      s.bots += c.bots;
      s.expired += c.expired;
      by.set(id, s);
    }
  }
  const hours = ms / 3_600_000;
  const byType = [...by.values()].map((s) => ({
    ...s,
    humans: s.picked - s.bots,
    humanShare: s.picked > 0 ? (s.picked - s.bots) / s.picked : null,
    perHour: hours > 0 ? s.picked / hours : null,
  }));
  return {
    matches: rows.length,
    hours,
    byType,
    crystals,
    crystalsPerAccountHour: accountMs > 0 ? crystals / (accountMs / 3_600_000) : null,
  };
}
