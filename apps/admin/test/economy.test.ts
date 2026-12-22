import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createDefaultConfig, defaultMatchSettings, Match, MatchPhase, rankForXp, rankRewardsBetween, roundRewards, toMatchRecord, type PlayerProgress } from '@tanks/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { prepareDb, type Db } from '@/db/client';
import { buyItem, earnedSample, grantCrystals, lastWinBonus, listMods, listOwned, listTransactions, progressOf, resetProgress, settleRankRewards, upgradeItem } from '@/lib/economy';
import { eq } from 'drizzle-orm';
import { users } from '@/db/schema';
import { recordMatch } from '@/lib/matches';
import { createUser } from '@/lib/users';

const MIGRATIONS = path.resolve(import.meta.dirname, '../drizzle');
const config = createDefaultConfig();
let dir: string;
let db: Db;
let uid: number;

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'tanks-economy-'));
  db = await prepareDb(`file:${path.join(dir, 'test.db').replaceAll('\\', '/')}`, MIGRATIONS);
  const u = await createUser(db, { login: 'friend', name: 'Friend', role: 'player', password: 'secret-2' });
  if (!u.ok) throw new Error(u.error);
  uid = u.value.id;
});
afterEach(() => {
  db.$client.close();
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    // Windows may hold the SQLite file a little longer
  }
});

const rankXp = (rank: number) => config.progression.ranks[rank - 1]!.xp;
/** Crystals of a progress minus the rank rewards its XP brought (stage 12a). */
const roundCrystals = (p: PlayerProgress) => p.crystals - rankRewardsBetween(config.progression, 1, rankForXp(config.progression, p.xp));
/** The journal without rank-reward lines. */
const roundLog = async () => (await listTransactions(db, uid)).filter((t) => t.reason !== 'rank');

describe('purchases', () => {
  it('a new account starts from zero with the starter kit only', async () => {
    expect(await progressOf(db, uid)).toEqual({ xp: 0, crystals: 0, hulls: [], weapons: [], paints: [], mods: {} });
  });

  it('success: pays, owns, logs; then refuses a second purchase', async () => {
    const blud = config.weapons.blud!;
    await grantCrystals(db, uid, blud.price + 7, 'test');
    await db.$client.execute({ sql: 'UPDATE users SET xp = ? WHERE id = ?', args: [rankXp(blud.rankRequired), uid] });
    const r = await buyItem(db, uid, 'weapon', 'blud', new Date(), config);
    expect(r).toEqual({ ok: true, value: { xp: rankXp(blud.rankRequired), crystals: 7, hulls: [], weapons: ['blud'], paints: [], mods: {} } });
    expect(await buyItem(db, uid, 'weapon', 'blud', new Date(), config)).toEqual({ ok: false, error: 'owned' });
    const log = await listTransactions(db, uid);
    expect(log[0]).toMatchObject({ reason: 'buy', crystals: -blud.price, ref: 'weapon:blud', crystalsAfter: 7 });
    expect((await listOwned(db, uid)).map((o) => [o.kind, o.itemId, o.price])).toEqual([['weapon', 'blud', blud.price]]);
  });

  it('refusals: not enough crystals, rank too low, unknown item, starter item', async () => {
    const light = config.hulls.vovkulaka!;
    await db.$client.execute({ sql: 'UPDATE users SET xp = ?, crystals = ? WHERE id = ?', args: [rankXp(light.rankRequired), light.price - 1, uid] });
    expect(await buyItem(db, uid, 'hull', 'vovkulaka', new Date(), config)).toEqual({ ok: false, error: 'crystals' });
    expect(await buyItem(db, uid, 'hull', 'velet', new Date(), config)).toEqual({ ok: false, error: 'rank' });
    expect(await buyItem(db, uid, 'hull', 'dummy', new Date(), config)).toEqual({ ok: false, error: 'unknown' });
    expect(await buyItem(db, uid, 'tank', 'kharakternyk', new Date(), config)).toEqual({ ok: false, error: 'unknown' });
    expect(await buyItem(db, uid, 'weapon', 'kotyhoroshko', new Date(), config)).toEqual({ ok: false, error: 'owned' });
    expect((await progressOf(db, uid))!.crystals).toBe(light.price - 1);
    expect(await listOwned(db, uid)).toEqual([]);
  });

  it('paints: bought like any item (rank, price, journal), then owned; reset takes them back', async () => {
    const kalyna = config.paints.kalyna!;
    expect(await buyItem(db, uid, 'paint', 'kalyna', new Date(), config)).toEqual({ ok: false, error: 'rank' });
    await db.$client.execute({ sql: 'UPDATE users SET xp = ? WHERE id = ?', args: [rankXp(kalyna.rankRequired), uid] });
    expect(await buyItem(db, uid, 'paint', 'kalyna', new Date(), config)).toEqual({ ok: false, error: 'crystals' });
    await grantCrystals(db, uid, kalyna.price, 'test');
    const r = await buyItem(db, uid, 'paint', 'kalyna', new Date(), config);
    expect(r.ok && r.value.paints).toEqual(['kalyna']);
    expect(r.ok && r.value.crystals).toBe(0);
    expect(await buyItem(db, uid, 'paint', 'kalyna', new Date(), config)).toEqual({ ok: false, error: 'owned' });
    expect(await buyItem(db, uid, 'paint', 'steppe', new Date(), config)).toEqual({ ok: false, error: 'owned' });
    expect(await buyItem(db, uid, 'paint', 'tartan', new Date(), config)).toEqual({ ok: false, error: 'unknown' });
    expect((await listTransactions(db, uid))[0]).toMatchObject({ reason: 'buy', crystals: -kalyna.price, ref: 'paint:kalyna' });
    const reset = await resetProgress(db, uid, 'test');
    expect(reset.ok && reset.value.paints).toEqual([]);
    expect((await listTransactions(db, uid))[0]!.ref).toContain('paint:kalyna');
  });

  it('a race of simultaneous purchases never makes the balance negative or buys twice', async () => {
    const c = createDefaultConfig();
    for (const w of Object.values(c.weapons)) if (w.price > 0) w.price = 100;
    // enough for exactly two turrets, max rank
    await db.$client.execute({ sql: 'UPDATE users SET xp = ?, crystals = ? WHERE id = ?', args: [1e7, 250, uid] });
    const ids = Object.keys(c.weapons).filter((id) => c.weapons[id]!.price > 0);
    const results = await Promise.all([...ids, ...ids].map((id) => buyItem(db, uid, 'weapon', id, new Date(), c)));
    expect(results.filter((r) => r.ok)).toHaveLength(2);
    const p = (await progressOf(db, uid))!;
    expect(p.crystals).toBe(50);
    expect(new Set(p.weapons).size).toBe(2);
    expect(p.weapons).toHaveLength(2);
  });
});

describe('modifications', () => {
  const k = config.weapons.kotyhoroshko!; // free starter turret: owned by rank, no owned_items row
  const setUser = (xp: number, crystals: number) => db.$client.execute({ sql: 'UPDATE users SET xp = ?, crystals = ? WHERE id = ?', args: [xp, crystals, uid] });

  it('in order M1 -> M2 -> M3, paying each level, logged; then max', async () => {
    const total = k.mods.reduce((s, m) => s + m.price, 0);
    await setUser(1e7, total + 5);
    expect(await upgradeItem(db, uid, 'weapon', 'kotyhoroshko', 2, new Date(), config)).toEqual({ ok: false, error: 'order' });
    for (let l = 1; l <= 3; l++) {
      const r = await upgradeItem(db, uid, 'weapon', 'kotyhoroshko', l, new Date(), config);
      expect(r.ok && r.value.mods).toEqual({ 'weapon:kotyhoroshko': l });
    }
    expect(await upgradeItem(db, uid, 'weapon', 'kotyhoroshko', 4, new Date(), config)).toEqual({ ok: false, error: 'max' });
    expect((await progressOf(db, uid))!.crystals).toBe(5);
    expect((await listTransactions(db, uid)).filter((t) => t.reason === 'upgrade').map((t) => [t.ref, t.crystals])).toEqual([
      ['weapon:kotyhoroshko@3', -k.mods[2]!.price],
      ['weapon:kotyhoroshko@2', -k.mods[1]!.price],
      ['weapon:kotyhoroshko@1', -k.mods[0]!.price],
    ]);
    expect((await listMods(db, uid)).map((m) => [m.kind, m.itemId, m.level])).toEqual([['weapon', 'kotyhoroshko', 3]]);
  });

  it('refusals: rank, crystals, not owned, unknown; nothing is charged', async () => {
    await setUser(0, 1e6);
    expect(await upgradeItem(db, uid, 'weapon', 'kotyhoroshko', 1, new Date(), config)).toEqual({ ok: false, error: 'rank' });
    await setUser(1e7, k.mods[0]!.price - 1);
    expect(await upgradeItem(db, uid, 'weapon', 'kotyhoroshko', 1, new Date(), config)).toEqual({ ok: false, error: 'crystals' });
    expect(await upgradeItem(db, uid, 'weapon', 'vii', 1, new Date(), config)).toEqual({ ok: false, error: 'unowned' });
    expect(await upgradeItem(db, uid, 'hull', 'dummy', 1, new Date(), config)).toEqual({ ok: false, error: 'unknown' });
    expect((await progressOf(db, uid))!.crystals).toBe(k.mods[0]!.price - 1);
    expect(await listMods(db, uid)).toEqual([]);
  });

  it('a race of identical upgrades buys the level once', async () => {
    await setUser(1e7, 1e6);
    const rs = await Promise.all([1, 2, 3].map(() => upgradeItem(db, uid, 'weapon', 'kotyhoroshko', 1, new Date(), config)));
    expect(rs.filter((r) => r.ok)).toHaveLength(1);
    expect((await progressOf(db, uid))!.crystals).toBe(1e6 - k.mods[0]!.price);
  });

  it('reset clears modifications too', async () => {
    await setUser(1e7, 1e6);
    await upgradeItem(db, uid, 'weapon', 'kotyhoroshko', 1, new Date(), config);
    const r = await resetProgress(db, uid, '');
    expect(r.ok && r.value.mods).toEqual({});
    expect((await listTransactions(db, uid))[0]!.ref).toContain('weapon:kotyhoroshko@1');
  });
});

describe('admin actions', () => {
  it('grant / take crystals: never below zero, logged', async () => {
    expect((await grantCrystals(db, uid, 100, 'gift')).ok).toBe(true);
    const r = await grantCrystals(db, uid, -500, 'oops');
    expect(r.ok && r.value.crystals).toBe(0);
    expect((await listTransactions(db, uid)).map((t) => [t.reason, t.crystals, t.crystalsAfter])).toEqual([
      ['grant', -100, 0],
      ['grant', 100, 100],
    ]);
    expect((await grantCrystals(db, uid, 0, '')).ok).toBe(false);
    expect((await grantCrystals(db, uid, 1.5, '')).ok).toBe(false);
    expect((await grantCrystals(db, 9999, 5, '')).ok).toBe(false);
  });

  it('reset: XP, crystals and purchases back to zero', async () => {
    await db.$client.execute({ sql: 'UPDATE users SET xp = ?, crystals = ? WHERE id = ?', args: [1e6, 1e5, uid] });
    await buyItem(db, uid, 'weapon', 'vii', new Date(), config);
    const r = await resetProgress(db, uid, 'cheater');
    expect(r).toEqual({ ok: true, value: { xp: 0, crystals: 0, hulls: [], weapons: [], paints: [], mods: {} } });
    expect((await listTransactions(db, uid))[0]).toMatchObject({ reason: 'reset', xp: -1e6, xpAfter: 0, crystalsAfter: 0 });
    expect((await listTransactions(db, uid))[0]!.ref).toContain('weapon:vii');
  });
});

describe('round rewards', () => {
  function playRound(seed: number) {
    const m = new Match({ settings: defaultMatchSettings({ mapId: 'sandbox', killLimit: 5, timeLimitMs: 3 * 60_000 }), seed });
    m.join('a', { name: 'Friend', accountId: uid, progress: { xp: 0, crystals: 0, hulls: [], weapons: [] } });
    let n = 0;
    while (m.state.phase === MatchPhase.Playing && n++ < 30 * 60 * 4) m.step();
    return m.result!;
  }

  it('credited with the match, exactly once per round key (retries / duplicates pay nothing)', async () => {
    const result = playRound(5);
    // the human did nothing (no input): force a score so the round pays
    const me = result.participants.find((p) => p.accountId === uid)!;
    me.score = 120;
    result.winner = 1 - me.team; // a loss: no first-win bonus in this test
    const rewards = roundRewards(config.progression, result);
    expect(rewards).toHaveLength(1);
    const rec = toMatchRecord('room:5:0', 'room', Date.now(), result, rewards);
    const [a, b] = await Promise.all([recordMatch(db, rec), recordMatch(db, rec)]);
    expect([a.ok, b.ok]).toEqual([true, true]);
    expect((await recordMatch(db, rec)).ok).toBe(true);
    const p = (await progressOf(db, uid))!;
    expect(p.xp).toBe(rewards[0]!.xp);
    expect(roundCrystals(p)).toBe(rewards[0]!.crystals);
    expect(rankForXp(config.progression, p.xp)).toBeGreaterThanOrEqual(2);
    const log = await roundLog();
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ reason: 'round', ref: 'room:5:0', xp: rewards[0]!.xp });
  });

  it('an AFK player gets nothing; rewards for unknown accounts are skipped', async () => {
    const result = playRound(6);
    expect(roundRewards(config.progression, result)).toEqual([]);
    const rec = toMatchRecord('room:6:0', 'room', Date.now(), result, [{ accountId: 4242, xp: 10, crystals: 10 }]);
    expect((await recordMatch(db, rec)).ok).toBe(true);
    expect(await listTransactions(db, uid)).toEqual([]);
  });
  describe('first win of the day', () => {
    const KYIV_DEC_10_NOON = Date.parse('2026-12-10T10:00:00Z');
    let played: ReturnType<typeof playRound>;
    let base: { xp: number; crystals: number };

    beforeEach(() => {
      played ??= playRound(7);
      const me = played.participants.find((p) => p.accountId === uid)!;
      me.score = 120;
      played.winner = me.team;
      base = roundRewards(config.progression, played)[0]!;
    });

    /** The same round as a win / loss / draw (or AFK: the server computed no reward), ended at `endedAt`. */
    function post(key: string, endedAt: number, outcome: 'win' | 'loss' | 'draw' | 'afk' = 'win') {
      const r = JSON.parse(JSON.stringify(played)) as typeof played;
      // the account id is per test (fresh DB each time)
      for (const p of r.participants) if (p.accountId !== null) p.accountId = uid;
      const me = r.participants.find((p) => p.accountId === uid)!;
      r.winner = outcome === 'draw' ? -1 : outcome === 'loss' ? 1 - me.team : me.team;
      const rewards = outcome === 'afk' ? [] : roundRewards(config.progression, r);
      return recordMatch(db, toMatchRecord(key, 'room', endedAt, r, rewards));
    }

    it('the first win doubles XP and crystals, the second win that day does not', async () => {
      expect(base.xp).toBeGreaterThan(0);
      await post('r:1', KYIV_DEC_10_NOON);
      const p1 = (await progressOf(db, uid))!;
      expect(p1).toMatchObject({ xp: base.xp * 2, lastWinBonusAt: KYIV_DEC_10_NOON });
      expect(roundCrystals(p1)).toBe(base.crystals * 2);
      await post('r:2', KYIV_DEC_10_NOON + 3600_000);
      const p2 = (await progressOf(db, uid))!;
      expect(p2).toMatchObject({ xp: base.xp * 3, lastWinBonusAt: KYIV_DEC_10_NOON });
      expect(roundCrystals(p2)).toBe(base.crystals * 3);
      expect((await roundLog()).map((t) => [t.ref, t.xp])).toEqual([
        ['r:2', base.xp],
        ['r:1 first-win', base.xp * 2],
      ]);
      expect(await lastWinBonus(db, uid)).toEqual(new Date(KYIV_DEC_10_NOON));
    });

    it('a draw, a loss or an AFK win neither get nor use the bonus', async () => {
      await post('r:draw', KYIV_DEC_10_NOON, 'draw');
      await post('r:loss', KYIV_DEC_10_NOON + 1000, 'loss');
      await post('r:afk', KYIV_DEC_10_NOON + 2000, 'afk');
      expect(await lastWinBonus(db, uid)).toBeNull();
      const before = (await progressOf(db, uid))!;
      await post('r:win', KYIV_DEC_10_NOON + 3000);
      const after = (await progressOf(db, uid))!;
      expect(after.xp - before.xp).toBe(base.xp * 2);
    });

    it('the day resets at midnight in Kyiv (23:59 and 00:01 both pay double)', async () => {
      await post('r:late', Date.parse('2026-12-10T21:59:00Z')); // 23:59 Kyiv
      await post('r:early', Date.parse('2026-12-10T22:01:00Z')); // 00:01 Kyiv, still 10 Dec in UTC
      await post('r:again', Date.parse('2026-12-10T22:30:00Z'));
      expect((await progressOf(db, uid))!.xp).toBe(base.xp * 5);
    });

    it('DST day (29 Mar 2026, 23 h long): the next day starts at 21:00 UTC', async () => {
      await post('r:dst0', Date.parse('2026-03-29T01:30:00Z')); // 04:30 Kyiv, just after the clock change
      await post('r:dst1', Date.parse('2026-03-29T20:59:00Z')); // 23:59 Kyiv
      await post('r:dst2', Date.parse('2026-03-29T21:00:00Z')); // 00:00 Kyiv, 30 Mar
      expect((await roundLog()).map((t) => t.ref)).toEqual(['r:dst2 first-win', 'r:dst1', 'r:dst0 first-win']);
    });

    it('two rounds credited at the same moment: only one bonus', async () => {
      const results = await Promise.all([post('r:a', KYIV_DEC_10_NOON), post('r:b', KYIV_DEC_10_NOON + 5)]);
      expect(results.every((r) => r.ok)).toBe(true);
      expect((await progressOf(db, uid))!.xp).toBe(base.xp * 3);
      expect((await listTransactions(db, uid)).filter((t) => t.ref.endsWith('first-win'))).toHaveLength(1);
    });

    it('a re-sent round (same key) is credited once, bonus included', async () => {
      await Promise.all([post('r:same', KYIV_DEC_10_NOON), post('r:same', KYIV_DEC_10_NOON)]);
      await post('r:same', KYIV_DEC_10_NOON);
      expect((await progressOf(db, uid))!.xp).toBe(base.xp * 2);
      expect(await roundLog()).toHaveLength(1);
    });
  });
});

describe('supply drop crystals (stage 12b)', () => {
  const KYIV_DEC_10_NOON = Date.parse('2026-12-10T10:00:00Z');
  let played: ReturnType<typeof playQuiet>;

  function playQuiet() {
    const m = new Match({ settings: defaultMatchSettings({ mapId: 'sandbox', killLimit: undefined, timeLimitMs: 60_000 }), seed: 8 });
    m.join('a', { name: 'Friend', accountId: 1, progress: { xp: 0, crystals: 0, hulls: [], weapons: [] } });
    let n = 0;
    while (m.state.phase === MatchPhase.Playing && n++ < 30 * 90) m.step();
    return m.result!;
  }

  /** The round with `boxes` drop crystals picked up, scored (120) or AFK, won by the account's team. */
  function round(boxes: number, scored: boolean) {
    played ??= playQuiet();
    const r = JSON.parse(JSON.stringify(played)) as typeof played;
    const me = r.participants.find((p) => p.accountId !== null)!;
    me.accountId = uid;
    me.score = scored ? 120 : 0;
    me.boxes = boxes > 0 ? 1 : 0;
    me.boxCrystals = boxes;
    r.winner = me.team;
    return r;
  }

  function post(key: string, boxes: number, scored: boolean) {
    const r = round(boxes, scored);
    return recordMatch(db, toMatchRecord(key, 'room', KYIV_DEC_10_NOON, r, roundRewards(config.progression, r)));
  }

  it('credited with the round reward, once per round key; never multiplied by the first win', async () => {
    const base = roundRewards(config.progression, round(0, true))[0]!;
    await Promise.all([post('d:1', 100, true), post('d:1', 100, true)]);
    await post('d:1', 100, true);
    const p = (await progressOf(db, uid))!;
    expect(p.xp).toBe(base.xp * 2); // first win
    expect(roundCrystals(p)).toBe(base.crystals * 2 + 100);
    const log = await roundLog();
    expect(log.map((t) => [t.reason, t.ref, t.crystals])).toEqual([
      ['box', 'd:1', 100],
      ['round', 'd:1 first-win', base.crystals * 2],
    ]);
    expect(log[0]!.matchId).toBe(log[1]!.matchId);
  });

  it('an AFK player still gets the drop crystals, and keeps the daily bonus for a real win', async () => {
    await post('d:afk', 1, false);
    let p = (await progressOf(db, uid))!;
    expect(p).toMatchObject({ xp: 0, crystals: 1 });
    expect(await lastWinBonus(db, uid)).toBeNull();
    expect((await roundLog()).map((t) => t.reason)).toEqual(['box']);
    await post('d:win', 0, true);
    p = (await progressOf(db, uid))!;
    expect(await lastWinBonus(db, uid)).toEqual(new Date(KYIV_DEC_10_NOON));
    expect((await roundLog()).map((t) => t.reason)).toEqual(['round', 'box']);
  });
});

describe('rank rewards', () => {
  const prog = config.progression;

  async function setXp(xp: number) {
    await db.update(users).set({ xp }).where(eq(users.id, uid));
  }

  function post(key: string, xp: number) {
    const m = new Match({ settings: defaultMatchSettings({ mapId: 'sandbox', killLimit: 5, timeLimitMs: 3 * 60_000 }), seed: 3 });
    m.join('a', { name: 'Friend', accountId: uid, progress: { xp: 0, crystals: 0, hulls: [], weapons: [] } });
    let n = 0;
    while (m.state.phase === MatchPhase.Playing && n++ < 30 * 60 * 4) m.step();
    const r = m.result!;
    const me = r.participants.find((p) => p.accountId === uid)!;
    r.winner = 1 - me.team; // a loss: no first-win bonus here
    return recordMatch(db, toMatchRecord(key, 'room', Date.now(), r, [{ accountId: uid, xp, crystals: 10 }]));
  }

  it('one promotion in a round: its reward in the same transaction, one journal line', async () => {
    await setXp(rankXp(2) - 50);
    await post('k:1', 100);
    const p = (await progressOf(db, uid))!;
    expect(rankForXp(prog, p.xp)).toBe(2);
    expect(p.crystals).toBe(10 + prog.ranks[1]!.crystals);
    const log = await listTransactions(db, uid);
    expect(log.map((t) => [t.reason, t.ref, t.crystals])).toEqual([
      ['rank', 'rank:2', prog.ranks[1]!.crystals],
      ['round', 'k:1', 10],
    ]);
    expect(log[0]!.matchId).toBe(log[1]!.matchId);
    const [u] = await db.select({ rankPaid: users.rankPaid }).from(users).where(eq(users.id, uid));
    expect(u!.rankPaid).toBe(2);
  });

  it('several promotions in one round: every reward', async () => {
    await post('k:2', rankXp(5) + 1);
    const p = (await progressOf(db, uid))!;
    expect(p.crystals).toBe(10 + rankRewardsBetween(prog, 1, 5));
    expect((await listTransactions(db, uid)).filter((t) => t.reason === 'rank').map((t) => t.ref)).toEqual(['rank:5', 'rank:4', 'rank:3', 'rank:2']);
  });

  it('idempotent: settling again or re-sending the round pays nothing more', async () => {
    await post('k:3', rankXp(4));
    const once = (await progressOf(db, uid))!.crystals;
    expect(await settle()).toEqual([]);
    expect(await settle()).toEqual([]);
    await post('k:3', rankXp(4));
    expect((await progressOf(db, uid))!.crystals).toBe(once);
    expect((await listTransactions(db, uid)).filter((t) => t.reason === 'rank')).toHaveLength(3);
  });

  it('a ladder edit that lowers the rank takes nothing back and does not pay twice', async () => {
    await post('k:4', rankXp(6));
    const paid = (await progressOf(db, uid))!.crystals;
    const harder = { ...prog, ranks: prog.ranks.map((r, i) => ({ ...r, xp: r.xp * (i > 0 ? 2 : 1) })) };
    expect(await db.transaction((tx) => settleRankRewards(tx, uid, harder, new Date()))).toEqual([]);
    expect((await progressOf(db, uid))!.crystals).toBe(paid);
  });

  it('reset: XP back to zero, rewards are earned again from rank 2', async () => {
    await post('k:5', rankXp(3));
    await resetProgress(db, uid, '');
    await post('k:6', rankXp(2));
    expect((await progressOf(db, uid))!.crystals).toBe(10 + prog.ranks[1]!.crystals);
  });

  it('earned sample for the player page: round XP, round + rank crystals, time in battle', async () => {
    await post('k:7', rankXp(3));
    const e = await earnedSample(db, uid);
    expect(e.xp).toBe(rankXp(3));
    expect(e.crystals).toBe(10 + rankRewardsBetween(prog, 1, 3));
    expect(e.playedMs).toBeGreaterThan(0);
  });

  async function settle() {
    return db.transaction((tx) => settleRankRewards(tx, uid, prog, new Date()));
  }
});
