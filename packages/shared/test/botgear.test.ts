import { describe, expect, it } from 'vitest';
import {
  cleanPlayerName,
  createDefaultConfig,
  createRng,
  defaultMatchSettings,
  emptyProgress,
  Match,
  MAX_PLAYER_NAME,
  parseMatchSettings,
  rankForXp,
  rollBotGear,
  rollBotName,
  rollBotRank,
  topModLevel,
  type MatchSettings,
} from '../src';

const config = createDefaultConfig();
const RANKS = config.progression.ranks.length;
const SPREAD = config.progression.botGear.rankSpread;
const base = defaultMatchSettings({ mapId: 'sandbox', killLimit: undefined, botsPerTeam: 5 });
const room = (creatorRank: number | undefined, seed = 7, s: Partial<MatchSettings> = {}) => new Match({ settings: { ...base, creatorRank, ...s }, seed });
const bots = (m: Match) => m.scoreboard().filter((r) => r.bot);

describe('bot ranks', () => {
  it('stay within creator rank +- spread and the rank table', () => {
    for (const creator of [1, 2, 5, 16, 31, 32]) {
      const rng = createRng(creator);
      for (let i = 0; i < 200; i++) {
        const r = rollBotRank(config, creator, rng);
        expect(r).toBeGreaterThanOrEqual(Math.max(1, creator - SPREAD));
        expect(r).toBeLessThanOrEqual(Math.min(RANKS, creator + SPREAD));
      }
    }
    for (const creator of [1, 12, 32]) {
      for (const r of bots(room(creator))) {
        expect(Math.abs(r.rank - creator)).toBeLessThanOrEqual(SPREAD);
        expect(r.rank).toBeGreaterThanOrEqual(1);
        expect(r.rank).toBeLessThanOrEqual(RANKS);
      }
    }
  });

  it('creator rank is part of the settings (validated); missing = 1', () => {
    expect(parseMatchSettings({ ...base, creatorRank: 12 }).ok).toBe(true);
    expect(parseMatchSettings({ ...base, creatorRank: 33 }).ok).toBe(false);
    for (const r of bots(room(undefined))) expect(r.rank).toBeLessThanOrEqual(1 + SPREAD);
  });

  it('the creator leaving changes nothing; name, rank and paint last the whole battle', () => {
    const vet = { ...emptyProgress(), xp: config.progression.ranks[19]!.xp };
    const creator = rankForXp(config.progression, vet.xp);
    const m = room(creator, 3);
    m.join('a', { accountId: 1, name: 'Alice', progress: vet });
    m.join('b', { accountId: 2, name: 'Bob', progress: emptyProgress() });
    const ident = (x: Match) => x.slots.map((t) => x.botIdentity(t.id)).map((b) => JSON.stringify(b));
    const before = ident(m);
    m.leave('a');
    for (let i = 0; i < 30; i++) m.step();
    expect(ident(m)).toEqual(before);
    const next = m.nextRound(99);
    expect(ident(next)).toEqual(before);
    for (const r of bots(next)) {
      expect(Math.abs(r.rank - creator)).toBeLessThanOrEqual(SPREAD);
      const id = next.botIdentity(r.tankId)!;
      expect([r.name, r.rank, r.paintId]).toEqual([id.name, id.rank, id.paintId]);
    }
  });
});

describe('bot gear by its own rank', () => {
  it('hull, turret, modifications and paint are all open at the bot rank', () => {
    for (const creator of [1, 4, 9, 18, 26, 32]) {
      for (const seed of [1, 2, 3]) {
        const m = room(creator, seed);
        for (const t of m.slots) {
          const rank = m.botIdentity(t.id)!.rank;
          const h = config.hulls[t.hullId]!;
          const w = config.weapons[t.weaponId]!;
          expect(h.rankRequired).toBeLessThanOrEqual(rank);
          expect(w.rankRequired).toBeLessThanOrEqual(rank);
          if (t.hullLevel > 0) expect(h.mods[t.hullLevel - 1]!.rankRequired).toBeLessThanOrEqual(rank);
          if (t.weaponLevel > 0) expect(w.mods[t.weaponLevel - 1]!.rankRequired).toBeLessThanOrEqual(rank);
          expect(config.paints[m.paintOf(t.id)]!.rankRequired).toBeLessThanOrEqual(rank);
        }
      }
    }
  });

  it('modification: mostly the highest open, sometimes one lower, never lower than that', () => {
    const rng = createRng(5);
    let top = 0;
    let lower = 0;
    for (let i = 0; i < 1000; i++) {
      const g = rollBotGear(config, 30, rng);
      const max = topModLevel(config.weapons[g.weaponId]!.mods, 30);
      expect(g.weaponLevel === max || g.weaponLevel === max - 1).toBe(true);
      if (g.weaponLevel === max) top++;
      else lower++;
    }
    expect(top).toBeGreaterThan(lower * 2);
    expect(lower).toBeGreaterThan(0);
  });

  it('same seed = same bots; the gear may change between rounds, the identity stays', () => {
    const gear = (m: Match) => m.slots.map((t) => [t.hullId, t.weaponId, t.hullLevel, t.weaponLevel].join());
    expect(gear(room(20, 11))).toEqual(gear(room(20, 11)));
    expect(bots(room(20, 11))).toEqual(bots(room(20, 11)));
    const m = room(20, 11);
    const rounds = [m, m.nextRound(12), m.nextRound(13)];
    expect(new Set(rounds.map((r) => gear(r).join('|'))).size).toBeGreaterThan(1);
  });

  it('a human leaving gives the seat back to its bot with the bot gear on the next respawn', () => {
    const m = room(30, 4);
    const seat = m.slots[0]!;
    const gear = [seat.hullId, seat.weaponId];
    m.join('a', { hullId: 'kharakternyk', weaponId: 'blud', paintId: 'kupala' });
    for (let i = 0; i < 3; i++) m.step();
    m.leave('a');
    expect(m.paintOf(seat.id)).toBe(m.botIdentity(seat.id)!.paintId);
    expect([seat.nextHullId || seat.hullId, seat.nextWeaponId || seat.weaponId]).toEqual(gear);
  });
});

describe('bot names', () => {
  it('look like player names: valid, short, Latin', () => {
    const rng = createRng(1);
    const taken = new Set<string>();
    for (let i = 0; i < 500; i++) {
      const n = rollBotName(rng, taken);
      expect(n).toMatch(/^[A-Za-z0-9_]{3,}$/);
      expect(n.length).toBeLessThanOrEqual(MAX_PLAYER_NAME);
      expect(cleanPlayerName(n)).toBe(n);
      expect(taken.has(n.toLowerCase())).toBe(false);
      taken.add(n.toLowerCase());
    }
  });

  it('unique in a battle, deterministic for a seed, different for another seed', () => {
    const names = (m: Match) => bots(m).map((r) => r.name);
    const big = new Match({ settings: { ...base, botsPerTeam: 16, mapId: 'sandbox' }, seed: 5 });
    const all = names(big);
    expect(new Set(all.map((n) => n.toLowerCase())).size).toBe(all.length);
    expect(names(room(1, 21))).toEqual(names(room(1, 21)));
    expect(names(room(1, 21))).not.toEqual(names(room(1, 22)));
    for (const n of all) expect(n).not.toMatch(/бот/i);
  });

  it('never match a player in the room: a bot with a joining player name is renamed', () => {
    const m = room(5, 8);
    const victim = m.slots[m.slots.length - 1]!;
    const clash = m.botIdentity(victim.id)!.name;
    m.join('a', { name: clash.toUpperCase(), team: 0 });
    const humans = [...m.players.values()].map((p) => p.name.toLowerCase());
    const botNames = m.slots.map((t) => m.botIdentity(t.id)!.name.toLowerCase());
    for (const h of humans) expect(botNames).not.toContain(h);
    expect(new Set(botNames).size).toBe(botNames.length);
    const row = m.scoreboard().find((r) => r.tankId === victim.id)!;
    expect(row.name).toBe(m.botIdentity(victim.id)!.name);
    // the renamed bot keeps the new name next round
    expect(m.nextRound(2).botIdentity(victim.id)!.name).toBe(row.name);
  });

  it('the round result keeps the bot flag (admin / statistics)', () => {
    const m = room(3, 2, { killLimit: 1 });
    m.join('a', { name: 'Alice' });
    for (let i = 0; i < 30 * 120 && !m.result; i++) m.step();
    const r = m.result;
    expect(r).not.toBeNull();
    const botRows = r!.participants.filter((p) => p.bot);
    expect(botRows.length).toBeGreaterThan(0);
    for (const p of botRows) expect(p.name).toBe(m.botIdentity(p.tankId)!.name);
    expect(r!.participants.find((p) => p.name === 'Alice')!.bot).toBe(false);
  });
});
