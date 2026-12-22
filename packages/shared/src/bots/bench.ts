import { createDefaultConfig, type GameConfig } from '../config';
import { STEP_MS } from '../constants';
import type { MapDef } from '../maps';
import { battleMaps, defaultMatchSettings, mapTeamCapacity, MAX_KILL_LIMIT } from '../mode/settings';
import { Match } from '../net/match';
import { setLoadout } from '../sim/world';
import { resolveBotSkill, type BotProfile } from './skill';

/**
 * Bot skill benchmark (stage 15a). Fast deterministic battles: a team of
 * bots with the skill of rank N against a team of reference bots (refRank),
 * on several maps, with mirrored gear (seat i of both teams drives the same
 * hull / turret / mods, re-rolled every battle = many builds), both sides of
 * the map. Everything else (aggression, spawn, rng) comes from the seed, and
 * every rank plays the same seeds, so the curve compares like with like.
 * Pure (no wall clock), so a script, a test and the admin worker get the
 * same numbers for the same config.
 */
export interface BenchOptions {
  /** Ranks to measure; default every rank of the config. */
  ranks?: number[];
  /** Rank of the reference team (default: the middle of the ladder). */
  refRank?: number;
  /** Battle maps (default: battleMaps()). */
  maps?: readonly MapDef[];
  /** Battles per rank and map (each with its own seed; sides alternate). */
  battles?: number;
  /** Length of one battle, ms of game time. */
  battleMs?: number;
  /** Seats per team (capped by the map). */
  teamSize?: number;
  seed?: number;
  /** Experiments: change the profile of the measured team's bots (e.g. switch one feature off). */
  tweak?: (p: BotProfile) => void;
}

export interface BenchPoint {
  rank: number;
  /** Kills / deaths of the rank's team. */
  kd: number;
  /** Damage per bot per minute. */
  dpm: number;
  /** Hits / shots. */
  accuracy: number;
  /** Average life, seconds. */
  lifeSec: number;
  /**
   * Effective difficulty 0..100: the mean of the kill share and the damage
   * share against the reference team (50 = as strong as the reference).
   */
  score: number;
}

export interface BenchResult {
  refRank: number;
  points: BenchPoint[];
  /** Ranks where a feature opens (for the chart marks). */
  unlocks: { rank: number; features: string[] }[];
}

interface Tally {
  kills: number;
  deaths: number;
  damage: number;
  taken: number;
  shots: number;
  hits: number;
  botMinutes: number;
}

const zero = (): Tally => ({ kills: 0, deaths: 0, damage: 0, taken: 0, shots: 0, hits: 0, botMinutes: 0 });

/** One battle: rank `rank` on team `side`, the reference on the other. Adds to `out`. */
export function benchBattle(config: GameConfig, map: MapDef, rank: number, refRank: number, seed: number, side: number, battleMs: number, teamSize: number, out: Tally, tweak?: (p: BotProfile) => void): void {
  const cap = mapTeamCapacity(map);
  const seats = Math.max(1, Math.min(teamSize, cap[0], cap[1]));
  const settings = defaultMatchSettings({ mapId: map.id, botsPerTeam: seats, killLimit: MAX_KILL_LIMIT, timeLimitMs: undefined, creatorRank: refRank });
  // drops on, like a server battle (the buffs feature fights for them)
  const m = new Match({ settings, seed, config, map, drops: true });
  const world = m.world;
  // mirrored gear: seat i of the other team drives what seat i of team 0 drives
  const t0 = m.slots.filter((t) => t.team === 0);
  const t1 = m.slots.filter((t) => t.team === 1);
  for (let i = 0; i < Math.min(t0.length, t1.length); i++) {
    const a = t0[i]!;
    const b = t1[i]!;
    setLoadout(world, b, a.hullId, a.weaponId, a.hullLevel, a.weaponLevel);
    b.hp = b.maxHp;
  }
  for (const b of m.bots.bots) {
    const id = m.botIdentity(b.tank.id)!;
    b.profile = resolveBotSkill(config, b.tank.team === side ? rank : refRank, id.aggression);
    if (b.tank.team === side) tweak?.(b.profile);
  }
  const ticks = Math.round(battleMs / STEP_MS);
  for (let i = 0; i < ticks; i++) {
    m.step();
    m.takeEvents();
  }
  let mine = 0;
  for (const p of m.participants) {
    if (p.team === side) {
      out.kills += p.kills;
      out.deaths += p.deaths;
      out.damage += p.damage;
      out.shots += p.shots;
      out.hits += p.hits;
      mine++;
    } else if (p.team === 1 - side) {
      out.taken += p.damage;
    }
  }
  out.botMinutes += (mine * battleMs) / 60_000;
}

function point(rank: number, t: Tally): BenchPoint {
  const killShare = t.kills + t.deaths > 0 ? t.kills / (t.kills + t.deaths) : 0.5;
  const dmgShare = t.damage + t.taken > 0 ? t.damage / (t.damage + t.taken) : 0.5;
  return {
    rank,
    kd: t.kills / Math.max(1, t.deaths),
    dpm: t.damage / Math.max(1e-9, t.botMinutes),
    accuracy: t.shots > 0 ? t.hits / t.shots : 0,
    lifeSec: (t.botMinutes * 60) / Math.max(1, t.deaths),
    score: 100 * (killShare + dmgShare) / 2,
  };
}

/** Effective difficulty of one rank (see BenchPoint.score). */
export function benchRank(config: GameConfig, rank: number, opts: BenchOptions = {}): BenchPoint {
  const ranks = config.progression.ranks.length;
  const refRank = opts.refRank ?? Math.ceil(ranks / 2);
  const maps = opts.maps ?? battleMaps();
  const battles = opts.battles ?? 4;
  const battleMs = opts.battleMs ?? 90_000;
  const teamSize = opts.teamSize ?? 5;
  const seed = opts.seed ?? 1;
  const t = zero();
  maps.forEach((map, mi) => {
    for (let k = 0; k < battles; k++) benchBattle(config, map, rank, refRank, seed * 7919 + mi * 1009 + k * 31 + 1, k % 2, battleMs, teamSize, t, opts.tweak);
  });
  return point(rank, t);
}

/** The whole curve. `onProgress(done, total)` after every rank (admin worker progress bar). */
export function runSkillBench(config: GameConfig = createDefaultConfig(), opts: BenchOptions = {}, onProgress?: (done: number, total: number) => void): BenchResult {
  const n = config.progression.ranks.length;
  const ranks = opts.ranks ?? Array.from({ length: n }, (_, i) => i + 1);
  const refRank = opts.refRank ?? Math.ceil(n / 2);
  const points: BenchPoint[] = [];
  ranks.forEach((r, i) => {
    points.push(benchRank(config, r, { ...opts, refRank }));
    onProgress?.(i + 1, ranks.length);
  });
  const byRank = new Map<number, string[]>();
  for (const [f, r] of Object.entries(config.botSkill.features)) {
    if (r > 1 && r <= n) byRank.set(r, [...(byRank.get(r) ?? []), f]);
  }
  const unlocks = [...byRank.entries()].sort((a, b) => a[0] - b[0]).map(([rank, features]) => ({ rank, features }));
  return { refRank, points, unlocks };
}

/**
 * How far a curve is from "rises monotonically and smoothly": the largest
 * drop below the best score of any lower rank (0 = monotone), and the largest
 * single-step rise (a jump).
 */
export function curveShape(points: readonly BenchPoint[]): { maxDrop: number; maxJump: number } {
  let best = -Infinity;
  let maxDrop = 0;
  let maxJump = 0;
  for (let i = 0; i < points.length; i++) {
    const s = points[i]!.score;
    if (i > 0) maxJump = Math.max(maxJump, s - points[i - 1]!.score);
    maxDrop = Math.max(maxDrop, best - s);
    best = Math.max(best, s);
  }
  return { maxDrop, maxJump };
}
