import { describe, expect, it } from 'vitest';
import {
  createDefaultConfig,
  crystalShares,
  fillConfigDefaults,
  parseGameConfig,
  pricedUnlocks,
  rankRewardsBetween,
  rankUps,
  playerPace,
  simulateEconomy,
  TYPICAL_PLAYER,
  withBuiltInEconomy,
  type GameConfig,
} from '../src';

const config = createDefaultConfig();
const run = simulateEconomy(config);
const n = config.progression.ranks.length;

describe('economy simulator: built-in config meets the stage 12a goals', () => {
  it('the hetman takes 150-200 hours', () => {
    expect(run.topRankHour).not.toBeNull();
    expect(run.topRankHour!).toBeGreaterThanOrEqual(150);
    expect(run.topRankHour!).toBeLessThanOrEqual(200);
  });

  it('everything opens by rank 25', () => {
    expect(run.allOpenRank).toBeLessThanOrEqual(25);
    expect(run.allOpenRank).toBeGreaterThanOrEqual(20);
  });

  it('turrets / hulls open by rank 12, M1 at 8-14, M2 at 13-19, M3 at 18-25, paints by 25', () => {
    const items = [...Object.values(config.weapons), ...Object.values(config.hulls).filter((h) => !h.static)];
    for (const it of items) {
      expect(it.rankRequired).toBeLessThanOrEqual(12);
      const [m1, m2, m3] = it.mods;
      expect(m1!.rankRequired).toBeGreaterThanOrEqual(8);
      expect(m1!.rankRequired).toBeLessThanOrEqual(14);
      expect(m2!.rankRequired).toBeGreaterThanOrEqual(13);
      expect(m2!.rankRequired).toBeLessThanOrEqual(19);
      expect(m3!.rankRequired).toBeGreaterThanOrEqual(18);
      expect(m3!.rankRequired).toBeLessThanOrEqual(25);
      expect(m3!.price).toBeGreaterThan(m2!.price);
      expect(m2!.price).toBeGreaterThan(m1!.price);
    }
    for (const p of Object.values(config.paints)) expect(p.rankRequired).toBeLessThanOrEqual(25);
  });

  it('buying everything is possible only after the hetman, within ~185 hours', () => {
    expect(run.buyAllHour).not.toBeNull();
    expect(run.buyAllHour!).toBeGreaterThanOrEqual(run.topRankHour!);
    expect(run.buyAllHour!).toBeLessThanOrEqual(195);
  });

  it('crystals by source at the buy-all hour: ~70% rounds, ~20% ranks, ~10% boxes', () => {
    const h = run.hours[run.buyAllHour! - 1]!;
    const s = crystalShares(h);
    expect(s.rounds).toBeGreaterThan(0.65);
    expect(s.rounds).toBeLessThan(0.75);
    expect(s.ranks).toBeGreaterThan(0.16);
    expect(s.ranks).toBeLessThan(0.24);
    expect(s.boxes).toBeGreaterThan(0.08);
    expect(s.boxes).toBeLessThan(0.12);
  });

  it('rank rewards grow towards the end of the career', () => {
    const r = config.progression.ranks.map((x) => x.crystals);
    expect(r[0]).toBe(0);
    for (let i = 2; i < n; i++) expect(r[i]!).toBeGreaterThan(r[i - 1]!);
  });
});

describe('economy simulator: mechanics', () => {
  it('hours, ranks and crystals only grow; unlocked cost follows the rank', () => {
    for (let i = 1; i < run.hours.length; i++) {
      const a = run.hours[i - 1]!;
      const b = run.hours[i]!;
      expect(b.xp).toBeGreaterThan(a.xp);
      expect(b.rank).toBeGreaterThanOrEqual(a.rank);
      expect(b.crystals.total).toBeGreaterThan(a.crystals.total);
      expect(b.unlockedCost).toBeGreaterThanOrEqual(a.unlockedCost);
    }
    expect(run.hours.at(-1)!.unlockedCost).toBe(run.totalCost);
    expect(run.hours.at(-1)!.crystals.ranks).toBe(rankRewardsBetween(config.progression, 1, n));
  });

  it('total cost = every playable item, paint and modification (no practice dummy)', () => {
    const sum = pricedUnlocks(config).reduce((a, u) => a + u.price, 0);
    expect(run.totalCost).toBe(sum);
    expect(pricedUnlocks(config).length).toBe(8 * 4 + 7 * 4 + Object.keys(config.paints).length);
  });

  it('a better player gets there faster; no first-win bonus without wins; boxes are a share', () => {
    const strong = simulateEconomy(config, { ...TYPICAL_PLAYER, scorePerMinute: 25 });
    expect(strong.topRankHour!).toBeLessThan(run.topRankHour!);
    const noWins = simulateEconomy(config, { ...TYPICAL_PLAYER, winShare: 0 }, 10);
    const perRound = TYPICAL_PLAYER.scorePerMinute * TYPICAL_PLAYER.roundMinutes * config.progression.xpPerScore;
    expect(noWins.hours[9]!.xp).toBe(Math.round(perRound * 100));
    const noBoxes = simulateEconomy(config, { ...TYPICAL_PLAYER, boxPickupShare: 0 }, 20);
    expect(noBoxes.hours[19]!.crystals.boxes).toBe(0);
    const off = simulateEconomy({ ...config, drops: { ...config.drops, enabled: false } }, TYPICAL_PLAYER, 20);
    expect(off.hours[19]!.crystals.boxes).toBe(0);
    // the box income follows the drop config: twice the interval, about half the crystals
    const rare = simulateEconomy({ ...config, drops: { ...config.drops, intervalMs: config.drops.intervalMs * 2 } }, TYPICAL_PLAYER, 20);
    expect(rare.hours[19]!.crystals.boxes).toBeLessThan(run.hours[19]!.crystals.boxes * 0.7);
  });

  it('below the AFK guard nothing is earned', () => {
    const afk = simulateEconomy(config, { ...TYPICAL_PLAYER, scorePerMinute: 0 }, 5);
    expect(afk.hours[4]!.xp).toBe(0);
    expect(afk.hours[4]!.rank).toBe(1);
    expect(afk.buyAllHour).toBeNull();
  });

  it('rankRewardsBetween sums the promotions after `from` up to `to`', () => {
    const r = config.progression.ranks;
    expect(rankRewardsBetween(config.progression, 1, 1)).toBe(0);
    expect(rankRewardsBetween(config.progression, 1, 3)).toBe(r[1]!.crystals + r[2]!.crystals);
    expect(rankRewardsBetween(config.progression, 3, 2)).toBe(0);
    expect(rankRewardsBetween(config.progression, 30, 99)).toBe(r[30]!.crystals + r[31]!.crystals);
  });
});

describe('rankUps (the game server prediction)', () => {
  const p = config.progression;
  it('none, one, several promotions in a round; nothing past the top', () => {
    expect(rankUps(p, 0, p.ranks[1]!.xp - 1)).toEqual([]);
    expect(rankUps(p, 0, p.ranks[1]!.xp)).toEqual([{ rank: 2, crystals: p.ranks[1]!.crystals }]);
    expect(rankUps(p, p.ranks[1]!.xp, p.ranks[4]!.xp + 1).map((u) => u.rank)).toEqual([3, 4, 5]);
    expect(rankUps(p, p.ranks[n - 1]!.xp, p.ranks[n - 1]!.xp * 2)).toEqual([]);
    const all = rankUps(p, 0, 1e9);
    expect(all).toHaveLength(n - 1);
    expect(all.reduce((a, u) => a + u.crystals, 0)).toBe(rankRewardsBetween(p, 1, n));
  });
});

describe('rank reward field (Zod)', () => {
  const withRank = (patch: object): unknown => {
    const c = JSON.parse(JSON.stringify(config)) as GameConfig;
    Object.assign(c.progression.ranks[3]!, patch);
    return c;
  };
  it('accepts integers >= 0 and rejects negatives / fractions', () => {
    expect(parseGameConfig(withRank({ crystals: 0 })).ok).toBe(true);
    expect(parseGameConfig(withRank({ crystals: -5 })).ok).toBe(false);
    expect(parseGameConfig(withRank({ crystals: 2.5 })).ok).toBe(false);
  });
  it('an older ladder without rewards takes the built-in reward of the same rank number', () => {
    const c = JSON.parse(JSON.stringify(config)) as GameConfig;
    for (const r of c.progression.ranks) delete (r as { crystals?: number }).crystals;
    const filled = parseGameConfig(fillConfigDefaults(c));
    if (!filled.ok) throw new Error(filled.errors.join('; '));
    expect(filled.config.progression.ranks.map((r) => r.crystals)).toEqual(config.progression.ranks.map((r) => r.crystals));
  });
});

describe('playerPace (admin player page)', () => {
  const p = config.progression;
  it('rates per hour played and the forecast at that pace', () => {
    const pace = playerPace(p, p.ranks[2]!.xp, { xp: 3000, crystals: 400, playedMs: 2 * 3_600_000 });
    expect(pace).toMatchObject({ hoursPlayed: 2, xpPerHour: 1500, crystalsPerHour: 200 });
    expect(pace.hoursToNext).toBeCloseTo((p.ranks[3]!.xp - p.ranks[2]!.xp) / 1500);
    expect(pace.hoursToTop).toBeCloseTo((p.ranks[n - 1]!.xp - p.ranks[2]!.xp) / 1500);
  });
  it('too little play: unknown; at the top: 0', () => {
    expect(playerPace(p, 0, { xp: 50, crystals: 5, playedMs: 60_000 })).toMatchObject({ xpPerHour: null, hoursToNext: null, hoursToTop: null });
    expect(playerPace(p, p.ranks[n - 1]!.xp, { xp: 1e6, crystals: 0, playedMs: 3_600_000 })).toMatchObject({ hoursToNext: 0, hoursToTop: 0 });
  });
});

describe('withBuiltInEconomy (admin: apply the built-in economy to a draft)', () => {
  it('takes rates, rank rewards, unlock ranks / prices; keeps the ladder and stats', () => {
    const old = JSON.parse(JSON.stringify(config)) as GameConfig;
    old.progression.xpPerScore = 1;
    old.progression.ranks = old.progression.ranks.map((r, i) => ({ ...r, xp: r.xp * 2, name: `R${i}`, crystals: 1 }));
    old.weapons.vii!.price = 5;
    old.weapons.vii!.mods[2]!.rankRequired = 30;
    old.weapons.vii!.reloadMs = 1234;
    old.paints.kupala!.rankRequired = 30;
    const c = withBuiltInEconomy(old);
    expect(c.progression.xpPerScore).toBe(config.progression.xpPerScore);
    expect(c.progression.ranks.map((r) => r.xp)).toEqual(old.progression.ranks.map((r) => r.xp));
    expect(c.progression.ranks[3]!.name).toBe('R3');
    expect(c.progression.ranks.map((r) => r.crystals)).toEqual(config.progression.ranks.map((r) => r.crystals));
    expect(c.weapons.vii!.price).toBe(config.weapons.vii!.price);
    expect(c.weapons.vii!.mods[2]!.rankRequired).toBe(config.weapons.vii!.mods[2]!.rankRequired);
    expect(c.weapons.vii!.mods[2]!.set).toEqual(old.weapons.vii!.mods[2]!.set);
    expect(c.weapons.vii!.reloadMs).toBe(1234);
    expect(c.paints.kupala!.rankRequired).toBe(25);
    expect(parseGameConfig(c).ok).toBe(true);
  });
});
