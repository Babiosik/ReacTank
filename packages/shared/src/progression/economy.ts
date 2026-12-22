import { PLAYABLE_HULLS, type GameConfig, type ProgressionConfig } from '../config';

/**
 * Economy simulator (stage 12a), pure: how a typical player progresses hour
 * by hour under a config — XP and rank, crystals by source (rounds incl. the
 * first win of the day, rank rewards, boxes) and the total price of what is
 * open. Expected values, round by round (no rng). The admin Economy page
 * draws it; tests pin the built-in config to the economy goals.
 */

/** How the simulated player plays. */
export interface EconomyPlayer {
  /** Round score per minute played. */
  scorePerMinute: number;
  /** Share of rounds won (0..1); the rest are losses. */
  winShare: number;
  /** Length of a round, minutes. */
  roundMinutes: number;
  /** Hours played per day (one first-win bonus per day). */
  hoursPerDay: number;
  /**
   * Share of a battle's supply drops this player picks up (0..1, stage 12b):
   * the rest go to the other human, to bots driving over them, or expire.
   */
  boxPickupShare: number;
}

/**
 * The default player. Match history holds mostly short test rounds, so the
 * score rate is an assumption: ~90 points in a 6 min TDM round (the old
 * TYPICAL_ROUND said 80; real rounds against bots scored ~130). Boxes: the
 * owner and a friend hunt them, bots only take what they drive over, so each
 * human gets ~30 %.
 */
export const TYPICAL_PLAYER: Readonly<EconomyPlayer> = { scorePerMinute: 15, winShare: 0.5, roundMinutes: 6, hoursPerDay: 1.5, boxPickupShare: 0.3 };

/** Mean crystals per drop of the types with `event` = `event` (by weight; 0 when none). */
function meanDropCrystals(config: GameConfig, event: boolean): number {
  let w = 0;
  let c = 0;
  for (const t of Object.values(config.drops.types)) {
    if (t.event !== event || t.weight <= 0) continue;
    w += t.weight;
    c += t.weight * t.content.crystals;
  }
  return w > 0 ? c / w : 0;
}

/**
 * Supply drop crystals that land in a battle per hour of play (regular +
 * event drops; the ±50 % jitter averages out). A player gets their
 * boxPickupShare of it. Drops expiring untouched are in that share too.
 */
export function dropCrystalsPerHour(config: GameConfig): { regular: number; events: number; total: number } {
  const d = config.drops;
  if (!d.enabled) return { regular: 0, events: 0, total: 0 };
  const regular = (3_600_000 / d.intervalMs) * meanDropCrystals(config, false);
  const events = (3_600_000 / d.eventIntervalMs) * meanDropCrystals(config, true);
  return { regular, events, total: regular + events };
}

export interface EconomyCrystals {
  rounds: number;
  ranks: number;
  boxes: number;
  total: number;
}

export interface EconomyHour {
  hour: number;
  xp: number;
  rank: number;
  /** Earned so far (nothing is spent in the model). */
  crystals: EconomyCrystals;
  /** Total price of every item and modification open at `rank`. */
  unlockedCost: number;
}

export interface EconomyRun {
  /** One entry per whole hour, 1..maxHours. */
  hours: EconomyHour[];
  /** Hours to reach each rank (index = rank - 1; null = not within maxHours). */
  rankHours: (number | null)[];
  /** Price of everything buyable (playable hulls, turrets, paints, all modifications). */
  totalCost: number;
  /** Rank at which the last item / modification opens. */
  allOpenRank: number;
  /** First whole hour the earned crystals cover totalCost (null = not within maxHours). */
  buyAllHour: number | null;
  /** Hours to the top rank (null = not within maxHours). */
  topRankHour: number | null;
}

/** Something buyable: its unlock rank and price. */
export interface PricedUnlock {
  rankRequired: number;
  price: number;
}

/** Every buyable thing of a config: playable hulls, turrets, paints and each modification level. */
export function pricedUnlocks(config: GameConfig): PricedUnlock[] {
  const out: PricedUnlock[] = [];
  const add = (x: { rankRequired: number; price: number; mods?: readonly { rankRequired: number; price: number }[] }) => {
    out.push({ rankRequired: x.rankRequired, price: x.price });
    for (const m of x.mods ?? []) out.push({ rankRequired: m.rankRequired, price: m.price });
  };
  for (const w of Object.values(config.weapons)) add(w);
  for (const id of PLAYABLE_HULLS) if (config.hulls[id]) add(config.hulls[id]);
  for (const p of Object.values(config.paints)) add(p);
  return out;
}

/** One promotion and its reward. */
export interface RankUp {
  /** The rank reached (1-based). */
  rank: number;
  crystals: number;
}

/** Promotions between two XP totals, in order (the game server's prediction; the admin pays by users.rank_paid). */
export function rankUps(p: ProgressionConfig, xpBefore: number, xpAfter: number): RankUp[] {
  const out: RankUp[] = [];
  let r = 1;
  while (r < p.ranks.length && xpBefore >= p.ranks[r]!.xp) r++;
  while (r < p.ranks.length && xpAfter >= p.ranks[r]!.xp) {
    r++;
    out.push({ rank: r, crystals: p.ranks[r - 1]!.crystals });
  }
  return out;
}

/** Crystals for the promotions after `fromRank` up to and including `toRank` (1-based). */
export function rankRewardsBetween(p: ProgressionConfig, fromRank: number, toRank: number): number {
  let sum = 0;
  for (let r = Math.max(fromRank, 1) + 1; r <= Math.min(toRank, p.ranks.length); r++) sum += p.ranks[r - 1]!.crystals;
  return sum;
}

function clamp(v: number, lo: number, hi: number): number {
  return Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : lo;
}

/** Runs the model for `maxHours` of play. */
export function simulateEconomy(config: GameConfig, player: Readonly<EconomyPlayer> = TYPICAL_PLAYER, maxHours = 250): EconomyRun {
  const p = config.progression;
  const minutes = clamp(player.roundMinutes, 1, 60);
  const win = clamp(player.winShare, 0, 1);
  const boxesPerRound = (dropCrystalsPerHour(config).total * clamp(player.boxPickupShare, 0, 1) * minutes) / 60;
  const score = clamp(player.scorePerMinute, 0, 10_000) * minutes;
  const paid = score >= p.minScore && score > 0;
  const wonXp = paid ? score * p.xpPerScore + p.winXp : 0;
  const lostXp = paid ? score * p.xpPerScore : 0;
  const wonCr = paid ? p.baseCrystals + score * p.crystalsPerScore + p.winCrystals : 0;
  const lostCr = paid ? p.baseCrystals + score * p.crystalsPerScore : 0;
  const avgXp = win * wonXp + (1 - win) * lostXp;
  const avgCr = win * wonCr + (1 - win) * lostCr;
  const bonus = win > 0 ? p.firstWinMultiplier - 1 : 0;
  const roundsPerDay = Math.max(1, Math.round((clamp(player.hoursPerDay, 0.1, 24) * 60) / minutes));

  const unlocks = pricedUnlocks(config);
  const totalCost = unlocks.reduce((a, u) => a + u.price, 0);
  const allOpenRank = unlocks.reduce((a, u) => Math.max(a, u.rankRequired), 1);
  const costAt = p.ranks.map((_, i) => unlocks.reduce((a, u) => (u.rankRequired <= i + 1 ? a + u.price : a), 0));

  const rankHours: (number | null)[] = p.ranks.map((_, i) => (i === 0 ? 0 : null));
  const hours: EconomyHour[] = [];
  let xp = 0;
  let rounds = 0;
  let ranks = 0;
  let boxes = 0;
  let rank = 1;
  let buyAllHour: number | null = null;
  const totalRounds = Math.floor((maxHours * 60) / minutes);
  let nextHour = 1;
  for (let n = 0; n < totalRounds; n++) {
    const first = n % roundsPerDay === 0;
    xp += avgXp + (first ? bonus * wonXp : 0);
    rounds += avgCr + (first ? bonus * wonCr : 0);
    boxes += boxesPerRound;
    const t = ((n + 1) * minutes) / 60;
    while (rank < p.ranks.length && xp >= p.ranks[rank]!.xp) {
      rank++;
      ranks += p.ranks[rank - 1]!.crystals;
      rankHours[rank - 1] = t;
    }
    while (t >= nextHour && nextHour <= maxHours) {
      const total = rounds + ranks + boxes;
      hours.push({
        hour: nextHour,
        xp: Math.round(xp),
        rank,
        crystals: { rounds: Math.round(rounds), ranks, boxes: Math.round(boxes), total: Math.round(total) },
        unlockedCost: costAt[rank - 1]!,
      });
      if (buyAllHour === null && total >= totalCost) buyAllHour = nextHour;
      nextHour++;
    }
  }
  return { hours, rankHours, totalCost, allOpenRank, buyAllHour, topRankHour: rankHours[p.ranks.length - 1] ?? null };
}

/** Share of each crystal source at an hour of a run (0..1 each). */
export function crystalShares(h: EconomyHour): { rounds: number; ranks: number; boxes: number } {
  const t = h.crystals.total || 1;
  return { rounds: h.crystals.rounds / t, ranks: h.crystals.ranks / t, boxes: h.crystals.boxes / t };
}

/** What an account really earned, and in how much play. */
export interface EarnedSample {
  /** XP from rounds (journal `round` lines). */
  xp: number;
  /** Crystals from rounds and rank rewards. */
  crystals: number;
  /** Time in battle (match history `played_ms`). */
  playedMs: number;
}

export interface PlayerPace {
  hoursPlayed: number;
  /** Null without enough play to tell (under ~6 min). */
  xpPerHour: number | null;
  crystalsPerHour: number | null;
  /** Hours of play at this pace to the next / the top rank (0 = already there, null = unknown). */
  hoursToNext: number | null;
  hoursToTop: number | null;
}

/** An account's real pace and the forecast of its next / top rank (admin player page). */
export function playerPace(p: ProgressionConfig, xpNow: number, s: EarnedSample): PlayerPace {
  const hoursPlayed = Math.max(0, s.playedMs) / 3_600_000;
  const known = hoursPlayed >= 0.1 && s.xp > 0;
  const xpPerHour = known ? s.xp / hoursPlayed : null;
  const crystalsPerHour = known ? s.crystals / hoursPlayed : null;
  const eta = (target: number | undefined) => (target === undefined || xpNow >= target ? 0 : xpPerHour ? (target - xpNow) / xpPerHour : null);
  let r = 1;
  while (r < p.ranks.length && xpNow >= p.ranks[r]!.xp) r++;
  return { hoursPlayed, xpPerHour, crystalsPerHour, hoursToNext: eta(p.ranks[r]?.xp), hoursToTop: eta(p.ranks[p.ranks.length - 1]!.xp) };
}
