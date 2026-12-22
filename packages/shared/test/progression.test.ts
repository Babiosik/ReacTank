import { describe, expect, it } from 'vitest';
import {
  canBuy,
  canUseLoadout,
  createDefaultConfig,
  createParticipant,
  defaultLoadout,
  defaultMatchSettings,
  accountWon,
  dayKey,
  dayStart,
  emptyProgress,
  firstWinAvailable,
  firstWinStatus,
  formatWait,
  isTimeZone,
  nextDayStart,
  withFirstWin,
  GUEST_PROGRESS,
  itemState,
  Match,
  ownsItem,
  parseGameConfig,
  PLAYABLE_HULLS,
  participation,
  RANK_ICONS,
  rankForXp,
  rankIconPaths,
  rankIconSvg,
  rankProgress,
  roundReward,
  roundRewards,
  withConfigDefaults,
  type MatchResult,
  type ParticipantStats,
  type PlayerProgress,
} from '../src';

const config = createDefaultConfig();
const prog = config.progression;

function who(over: Partial<ParticipantStats> = {}): ParticipantStats {
  return { ...createParticipant('s1', 'P', 0, false, 1, 0, 7), score: 100, ...over };
}

const round = (winner: number): Pick<MatchResult, 'startTick' | 'endTick' | 'winner'> => ({ startTick: 0, endTick: 3000, winner });

describe('ranks', () => {
  it('rank by XP: thresholds are inclusive, clamped at the top', () => {
    expect(rankForXp(prog, 0)).toBe(1);
    expect(rankForXp(prog, prog.ranks[1]!.xp - 1)).toBe(1);
    expect(rankForXp(prog, prog.ranks[1]!.xp)).toBe(2);
    expect(rankForXp(prog, 10_000_000)).toBe(prog.ranks.length);
  });

  it('progress to the next rank', () => {
    const a = prog.ranks[1]!.xp;
    const b = prog.ranks[2]!.xp;
    const p = rankProgress(prog, a + (b - a) / 2);
    expect(p.rank).toBe(2);
    expect(p.next?.name).toBe(prog.ranks[2]!.name);
    expect(p.fraction).toBeCloseTo(0.5);
    expect(rankProgress(prog, 10_000_000)).toMatchObject({ next: null, fraction: 1 });
  });

  it('32 cossack ranks; the first rank-ups come in 1-2 rounds, the top takes tens of hours', () => {
    expect(prog.ranks).toHaveLength(32);
    expect(prog.ranks[0]!.name).toBe('Новобранець');
    expect(prog.ranks[1]!.name).toBe('Джура I');
    expect(prog.ranks.at(-1)!.name).toBe('Гетьман');
    // no "general" ranks; grades only where the insignia counts marks
    expect(prog.ranks.some((r) => r.name.startsWith('Генеральн'))).toBe(false);
    for (const r of prog.ranks) expect(/ I{1,3}$/.test(r.name)).toBe(r.grade > 0);
    // power curve (the owner's ~x^2.35 ladder): steps grow, allowing the hand-rounding wobble
    for (let i = 2; i < prog.ranks.length; i++) expect(prog.ranks[i]!.xp - prog.ranks[i - 1]!.xp).toBeGreaterThanOrEqual(0.9 * (prog.ranks[i - 1]!.xp - prog.ranks[i - 2]!.xp));
    // a typical round: score 90, won
    const typical = roundReward(prog, round(0), who({ score: 90 })).xp;
    expect(prog.ranks[1]!.xp).toBeLessThanOrEqual(typical);
    expect(prog.ranks[2]!.xp).toBeLessThanOrEqual(typical * 3);
    // ~12 rounds an hour
    expect(prog.ranks.at(-1)!.xp / (typical * 12)).toBeGreaterThan(30);
  });

  it('every icon draws (paths + svg)', () => {
    for (const icon of RANK_ICONS) {
      for (let grade = 0; grade <= 3; grade++) {
        expect(rankIconPaths({ icon, grade }).length).toBeGreaterThan(1);
        expect(rankIconSvg({ icon, grade })).toMatch(/^<svg .*<\/svg>$/);
      }
    }
    // grades I..III of one template differ only in the number of marks
    const marks = (grade: number) => rankIconPaths({ icon: 'chevron', grade }).length;
    expect([marks(1), marks(2), marks(3)]).toEqual([2, 3, 4]);
    expect(rankIconPaths({ icon: 'flag', grade: 3 }).length).toBe(rankIconPaths({ icon: 'flag', grade: 1 }).length + 2);
  });
});

describe('round rewards', () => {
  it('win > draw > loss; XP and crystals follow the formula', () => {
    const win = roundReward(prog, round(0), who());
    const draw = roundReward(prog, round(-1), who());
    const loss = roundReward(prog, round(1), who());
    expect(win).toEqual({ xp: Math.round(100 * prog.xpPerScore + prog.winXp), crystals: Math.round(prog.baseCrystals + 100 * prog.crystalsPerScore + prog.winCrystals) });
    expect(draw.xp).toBe(Math.round(100 * prog.xpPerScore + prog.drawXp));
    expect(loss.xp).toBe(Math.round(100 * prog.xpPerScore));
    expect(win.xp).toBeGreaterThan(draw.xp);
    expect(draw.xp).toBeGreaterThan(loss.xp);
    expect(win.crystals).toBeGreaterThan(draw.crystals);
    expect(draw.crystals).toBeGreaterThan(loss.crystals);
  });

  it('AFK (score below minScore) gets nothing, even on the winning team', () => {
    expect(roundReward(prog, round(0), who({ score: 0 }))).toEqual({ xp: 0, crystals: 0 });
    expect(roundReward(prog, round(0), who({ score: prog.minScore - 0.5 }))).toEqual({ xp: 0, crystals: 0 });
  });

  it('partial participation scales the reward', () => {
    const full = roundReward(prog, round(0), who());
    const half = roundReward(prog, round(0), who({ joinedTick: 1500 }));
    expect(participation(round(0), { joinedTick: 1500, leftTick: -1 })).toBeCloseTo(0.5);
    expect(participation(round(0), { joinedTick: 0, leftTick: 750 })).toBeCloseTo(0.25);
    expect(half.xp).toBe(Math.round(full.xp / 2));
    expect(half.crystals).toBe(Math.round(full.crystals / 2));
  });

  it('bots and guests earn nothing; one entry per account', () => {
    const r: MatchResult = {
      ...round(0),
      settings: defaultMatchSettings(),
      seed: 1, configVersion: 'x', balanceVersion: 0, mapVersion: 0, durationTicks: 3000, durationMs: 100_000, score: [10, 5],
      participants: [
        who({ id: 'a', accountId: 7 }),
        who({ id: 'b', accountId: 7, joinedTick: 2000, team: 0 }),
        who({ id: 'g', accountId: null }),
        { ...who({ id: 'bot:1' }), bot: true, accountId: null },
        who({ id: 'z', accountId: 9, score: 0 }),
      ],
    };
    const rw = roundRewards(prog, r);
    expect(rw.map((x) => x.accountId)).toEqual([7]);
    expect(rw[0]!.xp).toBe(roundReward(prog, r, r.participants[0]!).xp + roundReward(prog, r, r.participants[1]!).xp);
  });
});

describe('ownership and purchases', () => {
  const at = (xp: number, crystals = 0, extra: Partial<PlayerProgress> = {}): PlayerProgress => ({ ...emptyProgress(), xp, crystals, ...extra });

  it('starter kit: kotyhoroshko + medium hull, free for everyone (guests too)', () => {
    expect(ownsItem(config, null, 'weapon', 'kotyhoroshko')).toBe(true);
    expect(ownsItem(config, null, 'hull', 'kharakternyk')).toBe(true);
    expect(ownsItem(config, null, 'hull', 'vovkulaka')).toBe(false);
    expect(ownsItem(config, null, 'weapon', 'vii')).toBe(false);
    expect(ownsItem(config, null, 'hull', 'dummy')).toBe(false);
    expect(defaultLoadout(config, GUEST_PROGRESS)).toEqual({ hullId: 'kharakternyk', weaponId: 'kotyhoroshko' });
    const free = Object.values(config.weapons).filter((w) => w.price === 0);
    expect(free.map((w) => w.id)).toEqual(['kotyhoroshko']);
  });

  it('buy: ok, not enough crystals, rank too low, already owned', () => {
    const blud = config.weapons.blud!;
    const rankXp = prog.ranks[blud.rankRequired - 1]!.xp;
    expect(canBuy(config, at(rankXp, blud.price), 'weapon', 'blud')).toEqual({ ok: true, price: blud.price });
    expect(canBuy(config, at(rankXp, blud.price - 1), 'weapon', 'blud')).toEqual({ ok: false, reason: 'crystals' });
    expect(canBuy(config, at(0, 1_000_000), 'weapon', 'blud')).toEqual({ ok: false, reason: 'rank' });
    expect(canBuy(config, at(rankXp, 1000, { weapons: ['blud'] }), 'weapon', 'blud')).toEqual({ ok: false, reason: 'owned' });
    expect(canBuy(config, at(0, 1000), 'weapon', 'kotyhoroshko')).toEqual({ ok: false, reason: 'owned' });
    expect(canBuy(config, at(1e6, 1e6), 'hull', 'dummy')).toEqual({ ok: false, reason: 'unknown' });
    expect(canBuy(config, at(1e6, 1e6), 'weapon', 'nope')).toEqual({ ok: false, reason: 'unknown' });
  });

  it('garage card states', () => {
    expect(itemState(config, at(0), 'weapon', 'kotyhoroshko')).toBe('owned');
    expect(itemState(config, at(0), 'weapon', 'vii')).toBe('locked');
    expect(itemState(config, at(1e6), 'weapon', 'vii')).toBe('buy');
    expect(itemState(config, at(1e6, 0, { weapons: ['vii'] }), 'weapon', 'vii')).toBe('owned');
  });

  it('unlock order (stage 12a): every hull / turret by rank 12, modifications later (M1 8-14, M2 13-19, M3 18-25)', () => {
    const items = [...Object.values(config.weapons), ...PLAYABLE_HULLS.map((id) => config.hulls[id]!)];
    for (const it of items) {
      expect(it.rankRequired).toBeLessThanOrEqual(12);
      const [m1, m2, m3] = it.mods.map((m) => m.rankRequired);
      expect(m1).toBeGreaterThanOrEqual(8);
      expect(m1).toBeLessThanOrEqual(14);
      expect(m2).toBeGreaterThanOrEqual(13);
      expect(m2).toBeLessThanOrEqual(19);
      expect(m3).toBeGreaterThanOrEqual(18);
      expect(m3).toBeLessThanOrEqual(25);
      expect(it.mods[2]!.price).toBeGreaterThan(it.mods[1]!.price);
      expect(it.mods[1]!.price).toBeGreaterThan(it.mods[0]!.price);
      expect(it.mods[0]!.price).toBeGreaterThan(it.price);
    }
    // different items get their modifications at different ranks
    expect(new Set(items.map((it) => it.mods[2]!.rankRequired)).size).toBeGreaterThan(3);
    // the starter kit: Kotyhoroshko + the medium hull
    expect(items.filter((it) => it.price === 0).map((it) => it.id).sort()).toEqual(['kharakternyk', 'kotyhoroshko']);
  });

  it('every item opens step by step: increasing rank, increasing price', () => {
    const items = [...Object.values(config.weapons), ...['vovkulaka', 'velet'].map((id) => config.hulls[id]!)].filter((x) => x.price > 0);
    items.sort((a, b) => a.rankRequired - b.rankRequired);
    for (let i = 1; i < items.length; i++) expect(items[i]!.price).toBeGreaterThan(items[i - 1]!.price);
    expect(new Set(items.map((x) => x.rankRequired)).size).toBe(items.length);
  });
});

describe('config', () => {
  it('older balance versions get progression and item prices from the built-in config', () => {
    const old = JSON.parse(JSON.stringify(config)) as Record<string, unknown>;
    delete old.progression;
    for (const w of Object.values(old.weapons as Record<string, Record<string, unknown>>)) {
      delete w.price;
      delete w.rankRequired;
    }
    // pre bot-rank fields: a difficulty insignia and the stage 9b battle level
    // and the pre-15a easy / normal / hard profiles instead of botSkill
    delete old.botSkill;
    old.botProfiles = { easy: { id: 'easy', name: 'Легкі', reactionMs: 750, rank: 4 } };
    const r = parseGameConfig(old);
    const older = JSON.parse(JSON.stringify(config)) as { progression: Record<string, unknown> };
    older.progression.botGear = { rankFactor: 1, rankBonus: 0, spread: 1, modSlack: 0 };
    const r2 = parseGameConfig(older);
    expect(r2.ok && r2.config.progression.botGear).toEqual(config.progression.botGear);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.config.progression).toEqual(config.progression);
      expect(r.config.weapons.vii!.price).toBe(config.weapons.vii!.price);
      expect(r.config.botSkill).toEqual(config.botSkill);
      expect('botProfiles' in r.config).toBe(false);
    }
    expect(withConfigDefaults(old as never).progression).toEqual(config.progression);
  });

  it('rejects broken economies', () => {
    const bad = (patch: (c: ReturnType<typeof createDefaultConfig>) => void) => {
      const c = createDefaultConfig();
      patch(c);
      const r = parseGameConfig(c);
      return r.ok ? [] : r.errors;
    };
    expect(bad((c) => (c.progression.ranks[3]!.xp = c.progression.ranks[2]!.xp))).toEqual([expect.stringMatching(/ranks\.3\.xp: XP thresholds must grow/)]);
    expect(bad((c) => (c.progression.ranks[0]!.xp = 5))).toEqual([expect.stringMatching(/ranks\.0\.xp/)]);
    expect(
      bad((c) => {
        c.progression.ranks.length = 30;
        c.weapons.vii!.rankRequired = 31;
      }),
    ).toContainEqual(expect.stringMatching(/weapons\.vii\.rankRequired: only 30 ranks/));
    expect(bad((c) => (c.weapons.kotyhoroshko!.price = 10))).toEqual([expect.stringMatching(/starter kit/)]);
    expect(bad((c) => (c.progression.drawXp = c.progression.winXp + 1))).toEqual([expect.stringMatching(/drawXp/)]);
    expect(bad((c) => (c.progression.ranks[1]!.icon = 'crown' as never))).not.toEqual([]);
  });
});

describe('Match: only owned hulls / turrets', () => {
  const settings = defaultMatchSettings({ mapId: 'sandbox' });

  it('a guest asking for a locked turret gets the starter kit; a forged loadout message is rejected', () => {
    const m = new Match({ settings, seed: 1 });
    const p = m.join('g', { hullId: 'velet', weaponId: 'vii', progress: GUEST_PROGRESS })!;
    expect([p.tank.hullId, p.tank.weaponId]).toEqual(['kharakternyk', 'kotyhoroshko']);
    expect(m.requestLoadout('g', 'kharakternyk', 'vii')).toBe(false);
    expect(m.requestLoadout('g', 'velet', 'kotyhoroshko')).toBe(false);
    expect(m.requestLoadout('g', 'vovkulaka', 'kotyhoroshko')).toBe(false);
    expect(m.requestLoadout('g', 'kharakternyk', 'kotyhoroshko')).toBe(true);
    expect(p.tank.nextWeaponId).toBe('');
  });

  it('an owned turret is allowed; a bought one after setProgress too; rank shows in the scoreboard', () => {
    const m = new Match({ settings, seed: 1 });
    const progress: PlayerProgress = { ...emptyProgress(), xp: 500, weapons: ['blud'] };
    const p = m.join('a', { hullId: 'kharakternyk', weaponId: 'blud', accountId: 3, progress })!;
    expect(p.tank.weaponId).toBe('blud');
    expect(m.requestLoadout('a', 'kharakternyk', 'didky')).toBe(false);
    m.setProgress('a', { ...progress, weapons: ['blud', 'didky'] });
    expect(m.requestLoadout('a', 'kharakternyk', 'didky')).toBe(true);
    const row = m.scoreboard().find((r) => r.tankId === p.tank.id)!;
    expect(row.rank).toBe(rankForXp(prog, 500));
    expect(canUseLoadout(config, progress, 'kharakternyk', 'blud')).toBe(true);
    // bots wear their own rank (creator rank 1 by default, +- spread)
    for (const r of m.scoreboard().filter((x) => x.bot)) expect(r.rank).toBeGreaterThanOrEqual(1);
  });

  it('the next round keeps the restriction', () => {
    const m = new Match({ settings, seed: 1 });
    m.join('g', { progress: GUEST_PROGRESS });
    const next = m.nextRound(2);
    expect(next.requestLoadout('g', 'vovkulaka', 'vii')).toBe(false);
  });

  it('unrestricted (offline sandbox / no progress) keeps any loadout', () => {
    const m = new Match({ settings, seed: 1 });
    const p = m.join('x', { hullId: 'velet', weaponId: 'vii' })!;
    expect(p.tank.weaponId).toBe('vii');
  });
});

describe('first win of the day', () => {
  const KYIV = 'Europe/Kyiv';
  const utc = (s: string) => Date.parse(s);

  it('defaults: ×2, Europe/Kyiv; old configs get them; bad zone / multiplier rejected', () => {
    expect([prog.firstWinMultiplier, prog.dayTimeZone]).toEqual([2, KYIV]);
    const old = JSON.parse(JSON.stringify(config));
    delete old.progression.firstWinMultiplier;
    delete old.progression.dayTimeZone;
    const r = parseGameConfig(old);
    expect(r.ok && [r.config.progression.firstWinMultiplier, r.config.progression.dayTimeZone]).toEqual([2, KYIV]);
    expect(parseGameConfig({ ...config, progression: { ...prog, dayTimeZone: 'Mars/Olympus' } }).ok).toBe(false);
    expect(parseGameConfig({ ...config, progression: { ...prog, firstWinMultiplier: 0.5 } }).ok).toBe(false);
    expect(isTimeZone(KYIV) && !isTimeZone('nope')).toBe(true);
  });

  it('the day starts at midnight in Kyiv, not UTC', () => {
    // winter (UTC+2): Kyiv midnight of 10 Dec = 9 Dec 22:00 UTC
    const t = utc('2026-12-09T23:30:00Z'); // already 10 Dec 01:30 in Kyiv
    expect(dayKey(t, KYIV)).toBe('2026-12-10');
    expect(dayStart(t, KYIV)).toBe(utc('2026-12-09T22:00:00Z'));
    expect(nextDayStart(t, KYIV)).toBe(utc('2026-12-10T22:00:00Z'));
    // summer (UTC+3)
    expect(dayStart(utc('2026-07-01T12:00:00Z'), KYIV)).toBe(utc('2026-06-30T21:00:00Z'));
  });

  it('available once per Kyiv day: used at 23:59 → back at 00:00', () => {
    const used = utc('2026-12-10T21:59:00Z'); // 23:59 Kyiv
    expect(firstWinAvailable(null, used, KYIV)).toBe(true);
    expect(firstWinAvailable(used, utc('2026-12-10T21:59:59Z'), KYIV)).toBe(false);
    expect(firstWinAvailable(used, utc('2026-12-10T22:00:00Z'), KYIV)).toBe(true);
    // a whole UTC day later is not what matters: 00:30 Kyiv the same morning is still the same day
    const morning = utc('2026-12-10T22:30:00Z');
    expect(firstWinAvailable(morning, utc('2026-12-11T21:00:00Z'), KYIV)).toBe(false);
  });

  it('DST: the 23 h and the 25 h days', () => {
    // spring forward on 29 Mar 2026 (03:00 → 04:00): that day is 23 h long
    const spring = utc('2026-03-29T12:00:00Z');
    expect(dayStart(spring, KYIV)).toBe(utc('2026-03-28T22:00:00Z'));
    expect(nextDayStart(spring, KYIV)).toBe(utc('2026-03-29T21:00:00Z'));
    // fall back on 25 Oct 2026 (04:00 → 03:00): 25 h
    const fall = utc('2026-10-25T12:00:00Z');
    expect(dayStart(fall, KYIV)).toBe(utc('2026-10-24T21:00:00Z'));
    expect(nextDayStart(fall, KYIV)).toBe(utc('2026-10-25T22:00:00Z'));
    // used just after the change, available exactly at the next midnight
    expect(firstWinAvailable(spring, utc('2026-03-29T20:59:59Z'), KYIV)).toBe(false);
    expect(firstWinAvailable(spring, utc('2026-03-29T21:00:00Z'), KYIV)).toBe(true);
  });

  it('lobby status and wait text', () => {
    const now = utc('2026-12-10T16:48:00Z'); // 18:48 Kyiv
    expect(firstWinStatus(undefined, now, KYIV)).toEqual({ available: true, nextAt: null });
    const s = firstWinStatus(now - 60_000, now, KYIV);
    expect(s).toEqual({ available: false, nextAt: utc('2026-12-10T22:00:00Z') });
    expect(formatWait(s.nextAt! - now)).toBe('5 год 12 хв');
    expect(formatWait(30_000)).toBe('1 хв');
  });

  it('won: only a stint on the winning team; draws nobody', () => {
    const r = { winner: 0, participants: [who({ accountId: 7, team: 0 }), who({ accountId: 8, team: 1 })] };
    expect(accountWon(r, 7)).toBe(true);
    expect(accountWon(r, 8)).toBe(false);
    expect(accountWon({ ...r, winner: -1 }, 7)).toBe(false);
    expect(withFirstWin(prog, { accountId: 7, xp: 51, crystals: 13 })).toEqual({ accountId: 7, xp: 102, crystals: 26 });
  });
});
