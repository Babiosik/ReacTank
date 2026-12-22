import { describe, expect, it } from 'vitest';
import {
  addTank,
  boardLines,
  fromParticipant,
  type BoardSource,
  applyConfig,
  applyOnHit,
  compareByScore,
  DEFAULT_SCORING,
  defaultMatchSettings,
  formatAccuracy,
  formatDamage,
  formatKd,
  formatScore,
  GameConfigSchema,
  kdRatio,
  Match,
  MatchRecordSchema,
  parseGameConfig,
  playerRows,
  summarize,
  TEAM_DUMMY,
  toMatchRecord,
  withConfigDefaults,
  type GameConfig,
  type TankState,
} from '../src';

/** Bot-free match: the test drives every hit itself. */
function quiet(config?: GameConfig) {
  const m = new Match({ settings: defaultMatchSettings({ mapId: 'sandbox', killLimit: 50 }), seed: 1, config });
  m.bots.bots.length = 0;
  const a = m.join('a', { weaponId: 'mavka' })!;
  return { m, a, enemy: m.seats[1][0]!, ally: m.seats[a.tank.team]!.find((t) => t !== a.tank)! };
}

/** Kills `victim` with afterburn credited to `sourceId` (HP left: `hp`). */
function burnDown(m: Match, victim: TankState, sourceId: number, hp: number) {
  victim.hp = hp;
  victim.burnDps = 1e6;
  victim.burnDecay = 0;
  victim.burnSourceId = sourceId;
  while (victim.alive) m.step();
}

describe('player score', () => {
  it('a kill scores kill points plus only the HP actually removed (no overkill)', () => {
    const { m, a, enemy } = quiet();
    burnDown(m, enemy, a.tank.id, 20);
    expect(a.stats.damage).toBeCloseTo(20, 5);
    expect(a.stats.kills).toBe(1);
    expect(a.stats.score).toBeCloseTo(20 * DEFAULT_SCORING.damage + DEFAULT_SCORING.kill, 5);
  });

  it('healing scores only HP actually restored (no overheal)', () => {
    const { m, a, ally } = quiet();
    const mavka = m.world.config.weapons.mavka!;
    ally.hp = ally.maxHp;
    applyOnHit(m.world, ally, a.tank.id, a.tank.team, mavka, 1);
    expect(a.stats.score).toBe(0);
    ally.hp = ally.maxHp - 5;
    applyOnHit(m.world, ally, a.tank.id, a.tank.team, mavka, 1);
    expect(a.stats.healing).toBeCloseTo(5, 5);
    expect(a.stats.score).toBeCloseTo(5 * DEFAULT_SCORING.heal, 5);
  });

  it('damage to an ally, to yourself or to a dummy earns nothing; a self-kill scores for nobody', () => {
    const { m, a, ally } = quiet();
    m.damage(a.tank.id, ally, 50);
    m.damage(a.tank.id, a.tank, 50);
    // A target dummy (sandbox has none in battles: add one) and a static allied dummy.
    const dummy = addTank(m.world, { team: TEAM_DUMMY, hullId: 'dummy', weaponId: 'kotyhoroshko', spawn: { x: 5, y: 5, angle: 0 } });
    m.damage(a.tank.id, dummy, 50);
    const staticAlly = addTank(m.world, { team: a.tank.team, hullId: 'dummy', weaponId: 'kotyhoroshko', spawn: { x: 7, y: 5, angle: 0 } });
    m.heal(a.tank.id, staticAlly, 50);
    expect(a.stats).toMatchObject({ damage: 0, healing: 0, score: 0 });

    burnDown(m, a.tank, a.tank.id, 10);
    expect(m.participants.every((p) => p.score === 0 && p.kills === 0)).toBe(true);
  });

  it('weights come from the config and a published change applies from then on', () => {
    const { m, a, enemy } = quiet();
    m.damage(a.tank.id, enemy, 100);
    expect(a.stats.score).toBeCloseTo(100 * DEFAULT_SCORING.damage, 5);
    applyConfig(m.world, { ...m.world.config, scoring: { kill: 100, damage: 1, heal: 0 } }); // hot reload
    m.damage(a.tank.id, enemy, 10);
    expect(a.stats.score).toBeCloseTo(100 * DEFAULT_SCORING.damage + 10, 5);
    burnDown(m, enemy, a.tank.id, 1);
    expect(a.stats.score).toBeCloseTo(100 * DEFAULT_SCORING.damage + 10 + 1 + 100, 5);
  });

  it('score goes into the scoreboard, the result and the admin record', () => {
    const { m, a, enemy } = quiet();
    m.damage(a.tank.id, enemy, 123);
    const row = m.scoreboard().find((r) => r.tankId === a.tank.id)!;
    expect(row).toMatchObject({ score: 12, hullId: a.tank.hullId, weaponId: 'mavka', shots: 0, hits: 0 });
    const rec = toMatchRecord('k', 'r', 1, fakeResult(m));
    expect(MatchRecordSchema.safeParse(rec).success).toBe(true);
    expect(playerRows(1, rec.result).find((r) => r.accountId === null && !r.bot)?.score).toBe(12);
  });
});

function fakeResult(m: Match) {
  return {
    settings: m.settings,
    seed: 1,
    configVersion: 'x',
    balanceVersion: 0,
    mapVersion: 0,
    startTick: 0,
    endTick: 10,
    durationTicks: 10,
    durationMs: 333,
    winner: -1,
    score: [0, 0] as [number, number],
    participants: m.participants.map((p) => ({ ...p, score: Math.round(p.score) })),
  };
}

describe('scoring config', () => {
  it('weights are validated (>= 0) and old configs without scoring get the defaults', () => {
    const bad = { ...withConfigDefaults(parseOk()), scoring: { kill: -1, damage: 0.1, heal: 0.15 } };
    const r = parseGameConfig(bad);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.some((e) => e.startsWith('scoring.kill'))).toBe(true);

    const { scoring: _, ...legacy } = parseOk();
    const parsed = GameConfigSchema.parse(legacy);
    expect(parsed.scoring).toEqual(DEFAULT_SCORING);
    expect(withConfigDefaults(legacy as GameConfig).scoring).toEqual(DEFAULT_SCORING);
  });
});

function parseOk(): GameConfig {
  const r = parseGameConfig(new Match({ settings: defaultMatchSettings({ mapId: 'sandbox' }), seed: 1 }).world.config);
  if (!r.ok) throw new Error(r.errors.join());
  return r.config;
}

describe('table formatting', () => {
  it('K/D: one decimal and kills / deaths; zero deaths = the kills', () => {
    expect(formatKd(10, 4)).toBe('2.5 (10/4)');
    expect(formatKd(3, 0)).toBe('3.0 (3/0)');
    expect(formatKd(0, 0)).toBe('0.0 (0/0)');
    expect(kdRatio(7, 0)).toBe(7);
  });

  it('damage with / without healing, accuracy, missing score', () => {
    expect(formatDamage(1240.4, 0)).toEqual({ damage: '1240', healing: null });
    expect(formatDamage(1240, 380)).toEqual({ damage: '1240', healing: '+380' });
    expect(formatAccuracy(50, 31)).toBe('62%');
    expect(formatAccuracy(0, 0)).toBe('—');
    expect(formatScore(undefined)).toBe('—');
    expect(formatScore(null)).toBe('—');
    expect(formatScore(41.6)).toBe('42');
  });

  it('ranking: score, then kills, then K/D; rows without score last', () => {
    const rows = [
      { id: 'a', score: 50, kills: 2, deaths: 1 },
      { id: 'b', score: 80, kills: 1, deaths: 5 },
      { id: 'c', score: 50, kills: 3, deaths: 9 },
      { id: 'd', score: 50, kills: 3, deaths: 1 },
      { id: 'old', score: null, kills: 20, deaths: 0 },
    ];
    expect(rows.sort(compareByScore).map((r) => r.id)).toEqual(['b', 'd', 'c', 'a', 'old']);
  });

  it('the live scoreboard is ranked by score inside each team', () => {
    const { m, a, enemy } = quiet();
    const mate = m.seats[a.tank.team]!.find((t) => t !== a.tank && !t.isStatic)!;
    m.damage(mate.id, enemy, 300);
    m.damage(a.tank.id, enemy, 100);
    const mine = m.scoreboard().filter((r) => r.team === a.tank.team);
    expect(mine[0]!.tankId).toBe(mate.id);
    expect(mine[1]!.tankId).toBe(a.tank.id);
    expect(mine.map((r) => r.score)).toEqual([...mine.map((r) => r.score)].sort((x, y) => y - x));
  });
});

describe('in-game table (Tab and results)', () => {
  const config = parseOk();
  const src = (name: string, team: number, score: number | null, extra: Partial<BoardSource> = {}): BoardSource => ({
    name, team, bot: false, me: false, rank: 0, hullId: 'kharakternyk', weaponId: 'vii', score,
    kills: 1, deaths: 1, damage: 100, healing: 0, shots: 0, hits: 0, ...extra,
  });

  it('ranks by score inside the team and formats every column', () => {
    const rows = [
      src('low', 0, 5),
      src('other team', 1, 999),
      src('top', 0, 40, { me: true, kills: 10, deaths: 4, damage: 1240.2, healing: 380, shots: 50, hits: 31, weaponId: 'mavka' }),
    ];
    const lines = boardLines(rows, 0, config);
    expect(lines.map((l) => l.name)).toEqual(['top', 'low']);
    expect(lines[0]).toEqual({
      name: 'top', bot: false, me: true,
      rank: null,
      loadout: `${config.hulls.kharakternyk!.name} М0 · ${config.weapons.mavka!.name} М0`,
      score: '40', kd: '2.5 (10/4)', damage: '1240', healing: '+380', accuracy: '62%', streak: '—',
    });
    expect(lines[1]).toMatchObject({ healing: null, accuracy: '—' });
  });

  it('results use the last loadout driven, not the history', () => {
    const { m, a } = quiet();
    a.stats.loadouts.push({ ...a.stats.loadouts[0]!, hullId: 'velet', weaponId: 'kotyhoroshko', weaponLevel: 2, fromTick: 50 });
    const line = boardLines([fromParticipant(a.stats, true)], a.tank.team, m.world.config)[0]!;
    expect(line.loadout).toBe(`${config.hulls.velet!.name} М0 · ${config.weapons.kotyhoroshko!.name} М2`);
  });
});

describe('history: average score and K/D', () => {
  it('averages only rounds that have a score; K/D is kills per death', () => {
    const base = { balanceVersion: 1, accountId: 1, bot: false, team: 0, won: true, playedMs: 60_000, damage: 0, healing: 0, shots: 0, hits: 0, segments: [] };
    const s = summarize([
      { ...base, matchId: 1, kills: 6, deaths: 2, score: 100 },
      { ...base, matchId: 2, kills: 4, deaths: 2, score: 50 },
      { ...base, matchId: 3, kills: 0, deaths: 0, score: null },
    ]);
    expect(s.avgScore).toBe(75);
    expect(s.scoredMatches).toBe(2);
    expect(s.kd).toBe(2.5);
    expect(summarize([{ ...base, matchId: 3, kills: 0, deaths: 0, score: null }]).avgScore).toBeNull();
  });
});
