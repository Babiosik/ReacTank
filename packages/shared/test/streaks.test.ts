import { describe, expect, it } from 'vitest';
import {
  boardLines,
  createDefaultConfig,
  defaultMatchSettings,
  DEFAULT_STREAKS,
  EventType,
  fromParticipant,
  GameConfigSchema,
  hasStreakCallout,
  KillFeed,
  Match,
  MatchRecordSchema,
  packStreak,
  parseGameConfig,
  pushKill,
  StreakTracker,
  streakCallout,
  streakTierText,
  toMatchRecord,
  unpackStreak,
  type TankState,
} from '../src';

const S = DEFAULT_STREAKS;

describe('StreakTracker', () => {
  it('grows per kill and resets on death', () => {
    const t = new StreakTracker();
    t.onKill(10, 1);
    t.onKill(11, 1);
    expect(t.streakOf(1)).toBe(2);
    t.onKill(1, 5); // the killer dies
    expect(t.streakOf(1)).toBe(0);
    expect(t.streakOf(5)).toBe(1);
  });

  it('an uncredited death (self-kill, team kill) still resets, and packs nothing', () => {
    const t = new StreakTracker();
    t.onKill(10, 1);
    t.onKill(11, 1);
    expect(t.onKill(1, -1)).toBe(0);
    expect(t.onKill(5, 5)).toBe(0);
    expect(t.streakOf(1)).toBe(0);
  });

  it('first blood once per round (= per tracker)', () => {
    const t = new StreakTracker();
    expect(unpackStreak(t.onKill(10, 1)).firstBlood).toBe(true);
    expect(unpackStreak(t.onKill(11, 2)).firstBlood).toBe(false);
    expect(unpackStreak(t.onKill(12, 1)).firstBlood).toBe(false);
    // a fresh round starts over
    expect(unpackStreak(new StreakTracker().onKill(10, 1)).firstBlood).toBe(true);
  });

  it('reports the streak the kill ended', () => {
    const t = new StreakTracker();
    for (let i = 0; i < 5; i++) t.onKill(20 + i, 1);
    const k = unpackStreak(t.onKill(1, 2));
    expect(k).toEqual({ streak: 1, ended: 5, firstBlood: false });
  });

  it('packs exactly through f32', () => {
    const v = packStreak(10, 7, true);
    expect(unpackStreak(Math.fround(v))).toEqual({ streak: 10, ended: 7, firstBlood: true });
    expect(unpackStreak(0)).toEqual({ streak: 0, ended: 0, firstBlood: false });
  });
});

describe('callouts (config data)', () => {
  it('milestones only at the exact thresholds', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 10, 11].map((n) => streakTierText(S, n))).toEqual(['', '', 'Розгін!', '', 'Нестримний!', '', 'Лють!', '', 'Легенда степу!', '']);
  });

  it('ended streak from endedMin, first blood, combined', () => {
    expect(streakCallout(S, { streak: 1, ended: 4, firstBlood: false })).toBe('');
    expect(streakCallout(S, { streak: 1, ended: 5, firstBlood: false })).toBe('Обірвав серію!');
    expect(streakCallout(S, { streak: 1, ended: 0, firstBlood: true })).toBe('Перша кров!');
    expect(streakCallout(S, { streak: 3, ended: 6, firstBlood: false })).toBe('Розгін! · Обірвав серію!');
    expect(hasStreakCallout(S, packStreak(3, 0, false))).toBe(true);
    expect(hasStreakCallout(S, packStreak(2, 4, false))).toBe(false);
  });

  it('thresholds and texts come from the config; older versions get the defaults', () => {
    const c = createDefaultConfig();
    c.streaks.tiers = [{ kills: 2, text: 'Двічі!' }];
    expect(streakTierText(c.streaks, 2)).toBe('Двічі!');
    const { streaks: _, ...old } = createDefaultConfig();
    expect(GameConfigSchema.parse(old).streaks).toEqual(DEFAULT_STREAKS);
    const bad = createDefaultConfig();
    bad.streaks.tiers = [{ kills: 5, text: 'a' }, { kills: 3, text: 'b' }];
    expect(parseGameConfig(bad).ok).toBe(false);
  });
});

/** Bot-free match: the test kills tanks itself. */
function quiet() {
  const m = new Match({ settings: defaultMatchSettings({ mapId: 'sandbox', killLimit: 50 }), seed: 1 });
  m.bots.bots.length = 0;
  const a = m.join('a', { weaponId: 'mavka' })!;
  return { m, a, enemy: m.seats[1][0]! };
}

/** Kills `victim` (afterburn credited to `sourceId`); returns the Kill event's value. */
function kill(m: Match, victim: TankState, sourceId: number): number {
  while (!victim.alive) m.step();
  victim.protectMs = 0;
  victim.hp = 1;
  victim.burnDps = 1e6;
  victim.burnDecay = 0;
  victim.burnSourceId = sourceId;
  while (victim.alive) m.step();
  const w = m.world;
  for (let i = 0; i < w.eventCount; i++) if (w.events[i]!.type === EventType.Kill && w.events[i]!.tankId === victim.id) return w.events[i]!.value;
  throw new Error('no kill event');
}

describe('streaks in a Match (server and offline)', () => {
  it('the Kill event carries the streak; first blood once; longest streak in the stats', () => {
    const { m, a, enemy } = quiet();
    const values = [1, 2, 3].map(() => unpackStreak(kill(m, enemy, a.tank.id)));
    expect(values.map((v) => v.streak)).toEqual([1, 2, 3]);
    expect(values.map((v) => v.firstBlood)).toEqual([true, false, false]);
    expect(a.stats.longestStreak).toBe(3);
    // the player dies: streak resets, the longest stays
    kill(m, a.tank, enemy.id);
    expect(unpackStreak(kill(m, enemy, a.tank.id)).streak).toBe(1);
    expect(a.stats.longestStreak).toBe(3);
    expect(m.scoreboard().find((r) => r.tankId === a.tank.id)!.longestStreak).toBe(3);
  });

  it('killing a tank on a 5+ streak: "ended streak"', () => {
    const { m, a, enemy } = quiet();
    for (let i = 0; i < 5; i++) kill(m, a.tank, enemy.id);
    const k = unpackStreak(kill(m, enemy, a.tank.id));
    expect(k.ended).toBe(5);
    expect(streakCallout(m.world.config.streaks, k)).toBe('Обірвав серію!');
  });

  it('kill feed tag next to the killer, for everyone', () => {
    const { m, a, enemy } = quiet();
    const feed = new KillFeed();
    const value = kill(m, enemy, a.tank.id);
    const ev = { type: EventType.Kill, x: 0, y: 0, z: 0, x2: 0, y2: 0, z2: 0, tankId: enemy.id, sourceId: a.tank.id, value, weaponId: '' };
    expect(pushKill(feed, m.world, ev, String, enemy.id, 0)).toBe('Перша кров!');
    expect(feed.entries[0]!.tag).toBe('Перша кров!');
  });

  it('longest streak goes into the record and the tables (older records: "—")', () => {
    const { m, a, enemy } = quiet();
    kill(m, enemy, a.tank.id);
    kill(m, enemy, a.tank.id);
    const result = { settings: m.settings, seed: 1, configVersion: 'x', balanceVersion: 0, mapVersion: 0, startTick: 0, endTick: 10, durationTicks: 10, durationMs: 333, winner: -1, score: [0, 0] as [number, number], participants: m.participants };
    const rec = toMatchRecord('k', 'r', 1, result);
    const parsed = MatchRecordSchema.parse(rec);
    expect(parsed.result.participants.find((p) => p.id === 'a')!.longestStreak).toBe(2);
    const me = boardLines([fromParticipant(a.stats, true)], a.tank.team, m.world.config)[0]!;
    expect(me.streak).toBe('2');
    const { longestStreak: _, ...old } = a.stats;
    expect(boardLines([{ ...fromParticipant({ ...old, longestStreak: 0 }, true), longestStreak: undefined }], a.tank.team, m.world.config)[0]!.streak).toBe('—');
  });
});
