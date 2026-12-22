import { PLAYABLE_HULLS, type GameConfig } from '../config';
import { rngInt, rngNext, type Rng } from '../rng';
import { rollBotName } from './botnames';
import { rollTeamAggression } from '../bots/skill';

/**
 * Bots as players: each bot has its own rank around the rank of whoever
 * created the battle (MatchSettings.creatorRank, fixed for the battle) and
 * drives only what is open at that rank: hull, turret, modification M0..M3
 * and paint (rankRequired). The same rank decides how well it plays
 * (bots/skill.ts); aggression is a separate trait. Pure; every random part draws from the
 * given rng (world.rng), so a seed gives the same bots.
 */

/** What stays with a bot seat for the whole battle (every round). */
export interface BotIdentity {
  name: string;
  /** 1-based rank. */
  rank: number;
  paintId: string;
  /** Character trait 0 (cautious) .. 1 (reckless), independent of the rank; stratified per team. */
  aggression: number;
}

/** What a bot drives in one round (re-rolled every round). */
export interface BotGear {
  hullId: string;
  weaponId: string;
  hullLevel: number;
  weaponLevel: number;
}

function clampInt(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/** Uniform integer in [-spread, spread]. */
function jitter(rng: Rng, spread: number): number {
  return spread > 0 ? rngInt(rng, spread * 2 + 1) - spread : 0;
}

/** Rank of a bot: the creator's rank +- botGear.rankSpread, within the rank table. */
export function rollBotRank(config: GameConfig, creatorRank: number, rng: Rng): number {
  const n = config.progression.ranks.length;
  return clampInt(clampInt(creatorRank, 1, n) + jitter(rng, config.progression.botGear.rankSpread), 1, n);
}

/** Items open at `rank`, newer ones more likely (weight = rankRequired). */
function pickItem(rng: Rng, items: readonly { id: string; rankRequired: number }[], rank: number): string {
  const open = items.filter((x) => x.rankRequired <= rank);
  const pool = open.length ? open : items.slice(0, 1);
  let total = 0;
  for (const x of pool) total += x.rankRequired;
  let r = rngNext(rng) * total;
  for (const x of pool) {
    r -= x.rankRequired;
    if (r < 0) return x.id;
  }
  return pool[pool.length - 1]!.id;
}

/** Highest modification level open at `rank`. */
export function topModLevel(mods: readonly { rankRequired: number }[], rank: number): number {
  let l = 0;
  while (l < mods.length && mods[l]!.rankRequired <= rank) l++;
  return l;
}

/** The highest open level, one lower with botGear.modDropChance. */
function rollModLevel(rng: Rng, mods: readonly { rankRequired: number }[], rank: number, drop: number): number {
  const top = topModLevel(mods, rank);
  return top > 0 && rngNext(rng) < drop ? top - 1 : top;
}

/** Gear of one bot for a round: any hull / turret open at its rank, modifications as in rollModLevel. */
export function rollBotGear(config: GameConfig, rank: number, rng: Rng): BotGear {
  const drop = config.progression.botGear.modDropChance;
  const hullId = pickItem(rng, PLAYABLE_HULLS.map((id) => config.hulls[id]!), rank);
  const weaponId = pickItem(rng, Object.values(config.weapons), rank);
  return {
    hullId,
    weaponId,
    hullLevel: rollModLevel(rng, config.hulls[hullId]!.mods, rank, drop),
    weaponLevel: rollModLevel(rng, config.weapons[weaponId]!.mods, rank, drop),
  };
}

/** Paint of a bot: any paint open at its rank, uniformly. */
export function rollBotPaint(config: GameConfig, rank: number, rng: Rng): string {
  const all = Object.values(config.paints);
  const open = all.filter((p) => p.rankRequired <= rank);
  const pool = open.length ? open : all.slice(0, 1);
  return pool[rngInt(rng, pool.length)]!.id;
}

/** A new bot for the battle: rank, a nickname not in `taken` (lower-case), a paint open at the rank. */
export function rollBotIdentity(config: GameConfig, creatorRank: number, rng: Rng, taken: ReadonlySet<string>): BotIdentity {
  const rank = rollBotRank(config, creatorRank, rng);
  const name = rollBotName(rng, taken);
  return { name, rank, paintId: rollBotPaint(config, rank, rng), aggression: 0.5 };
}

export interface BotSeat {
  identity: BotIdentity;
  gear: BotGear;
}

/**
 * Bots of a round, one per seat (tank ids in seat order): the identity from
 * `prev` (by tank id: the previous round of the battle) or a new one with a
 * unique name, then this round's gear. New bots of a team share out
 * aggression evenly (rollTeamAggression; `teams` = team per seat, missing =
 * one team). Same rng state => same bots.
 */
export function rollBotSeats(
  config: GameConfig,
  tankIds: readonly number[],
  creatorRank: number,
  rng: Rng,
  prev?: readonly (BotIdentity | undefined)[],
  teams?: readonly number[],
): BotSeat[] {
  const ranks = config.progression.ranks.length;
  const taken = new Set<string>();
  for (const id of tankIds) {
    const p = prev?.[id];
    if (p) taken.add(p.name.toLowerCase());
  }
  const seats = tankIds.map((id) => {
    const p = prev?.[id];
    const identity = p ? { ...p, rank: Math.min(p.rank, ranks) } : rollBotIdentity(config, creatorRank, rng, taken);
    taken.add(identity.name.toLowerCase());
    return { identity, gear: rollBotGear(config, identity.rank, rng) };
  });
  // aggression of the new bots (and of identities from before stage 15a), evenly per team
  const byTeam = new Map<number, BotIdentity[]>();
  tankIds.forEach((id, i) => {
    const p = prev?.[id];
    if (p && typeof p.aggression === 'number') return;
    const team = teams?.[i] ?? 0;
    const list = byTeam.get(team) ?? [];
    list.push(seats[i]!.identity);
    byTeam.set(team, list);
  });
  for (const team of [...byTeam.keys()].sort((a, b) => a - b)) {
    const list = byTeam.get(team)!;
    const values = rollTeamAggression(rng, list.length);
    list.forEach((idt, i) => (idt.aggression = values[i]!));
  }
  return seats;
}
