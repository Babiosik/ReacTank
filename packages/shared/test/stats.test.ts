import { describe, expect, it } from 'vitest';
import {
  defaultMatchSettings,
  headToHead,
  Match,
  MatchPhase,
  MatchRecordSchema,
  playerRows,
  summarize,
  summarizeBy,
  toMatchRecord,
  weaponByVersion,
  type PlayerMatchRow,
  type StatCounters,
} from '../src';

const KEYS: (keyof StatCounters)[] = ['kills', 'deaths', 'damage', 'healing', 'shots', 'hits'];

describe('match stats', () => {
  it('a full bot battle writes consistent stats', () => {
    const m = new Match({
      settings: defaultMatchSettings({ mapId: 'sandbox', killLimit: 6, timeLimitMs: 4 * 60_000, botSkillRank: 32 }),
      seed: 7,
      configVersion: 3,
    });
    m.join('h', { name: 'Human', accountId: 42, weaponId: 'vii', hullId: 'vovkulaka' });
    let n = 0;
    while (m.state.phase === MatchPhase.Playing && n++ < 30 * 60 * 5) m.step();
    const r = m.result!;
    expect(r).not.toBeNull();
    expect(r.balanceVersion).toBe(3);

    for (const team of [0, 1]) {
      const kills = r.participants.filter((p) => p.team === team).reduce((s, p) => s + p.kills, 0);
      expect(kills).toBe(r.score[team]);
    }
    const deaths = r.participants.reduce((s, p) => s + p.deaths, 0);
    expect(deaths).toBeGreaterThanOrEqual(r.score[0] + r.score[1]);
    expect(r.participants.reduce((s, p) => s + p.damage, 0)).toBeGreaterThan(0);
    expect(r.participants.reduce((s, p) => s + p.shots, 0)).toBeGreaterThan(0);
    expect(r.participants.reduce((s, p) => s + p.hits, 0)).toBeGreaterThan(0);

    for (const p of r.participants) {
      expect(p.hits).toBeLessThanOrEqual(p.shots);
      expect(p.loadouts.length).toBeGreaterThan(0);
      for (const k of KEYS) {
        const seg = p.loadouts.reduce((s, l) => s + l[k], 0);
        expect(Math.abs(seg - p[k])).toBeLessThanOrEqual(p.loadouts.length); // rounding only
      }
    }
    const human = r.participants.find((p) => p.id === 'h')!;
    expect(human).toMatchObject({ accountId: 42, bot: false, name: 'Human' });
    expect(human.loadouts[0]).toMatchObject({ hullId: 'vovkulaka', weaponId: 'vii' });
    expect(r.participants.filter((p) => p.bot).every((p) => p.accountId === null)).toBe(true);

    // The admin accepts it as is.
    const parsed = MatchRecordSchema.safeParse(toMatchRecord('room:7', 'room', Date.now(), r));
    expect(parsed.success).toBe(true);

    const rows = playerRows(1, r);
    const all = summarize(rows);
    expect(all.kills).toBe(r.score[0] + r.score[1]);
    expect(all.matches).toBe(1);
    const byWeapon = summarizeBy(rows, 'weaponId');
    expect(byWeapon.reduce((s, g) => s + g.kills, 0)).toBe(all.kills);
    expect(byWeapon.reduce((s, g) => s + g.share, 0)).toBeCloseTo(1, 5);
  });

  it('a garage change starts a new loadout segment that gets its own counters', () => {
    const m = new Match({ settings: defaultMatchSettings({ mapId: 'sandbox', killLimit: 10 }), seed: 1 });
    m.bots.bots.length = 0;
    const a = m.join('a', { hullId: 'kharakternyk', weaponId: 'kotyhoroshko' })!;
    m.requestLoadout('a', 'velet', 'vii');
    const enemy = m.seats[1][0]!;
    a.tank.hp = 1;
    a.tank.burnDps = 1000;
    a.tank.burnDecay = 0;
    a.tank.burnSourceId = enemy.id;
    while (a.tank.alive) m.step();
    while (!a.tank.alive) m.step();
    expect(a.stats.loadouts.map((l) => `${l.hullId}/${l.weaponId}`)).toEqual(['kharakternyk/kotyhoroshko', 'velet/vii']);
    expect(a.stats.loadouts[0]!.deaths).toBe(1);
    expect(a.stats.loadouts[1]!.deaths).toBe(0);
    m.shot(a.tank.id);
    expect(a.stats.loadouts[1]!.shots).toBe(1);
  });

  it('a shot counts as one hit however many tanks it touched', () => {
    const m = new Match({ settings: defaultMatchSettings({ mapId: 'sandbox', killLimit: 10 }), seed: 1 });
    const a = m.join('a')!;
    const [e1, e2] = [m.seats[1][0]!, m.seats[1][1]!];
    m.shot(a.tank.id);
    m.hit(a.tank.id, e1, 5);
    m.hit(a.tank.id, e2, 5);
    m.shot(a.tank.id);
    m.hit(a.tank.id, e1, 6);
    expect(a.stats).toMatchObject({ shots: 2, hits: 2 });
  });

  it('the account stays with the player into the next round', () => {
    const m = new Match({ settings: defaultMatchSettings({ mapId: 'sandbox', killLimit: 10 }), seed: 1 });
    m.join('a', { accountId: 5 });
    const next = m.nextRound(2);
    expect(next.players.get('a')!.stats.accountId).toBe(5);
  });
});

function row(
  matchId: number,
  accountId: number | null,
  team: number,
  won: boolean | null,
  weaponId: string,
  c: Partial<StatCounters>,
  v = 1,
  score: number | null = null,
): PlayerMatchRow {
  const counters = { kills: 0, deaths: 0, damage: 0, healing: 0, shots: 0, hits: 0, ...c };
  return {
    matchId,
    balanceVersion: v,
    accountId,
    bot: accountId === null,
    team,
    won,
    playedMs: 60_000,
    score,
    ...counters,
    segments: [{ hullId: 'kharakternyk', weaponId, ms: 60_000, ...counters }],
  };
}

describe('history aggregation', () => {
  const rows = [
    row(1, 1, 0, true, 'vii', { kills: 3, deaths: 1, damage: 600, shots: 10, hits: 5 }),
    row(1, 2, 1, false, 'kotyhoroshko', { kills: 1, deaths: 3, damage: 300, shots: 20, hits: 10 }),
    row(2, 1, 0, false, 'kotyhoroshko', { kills: 0, deaths: 2, damage: 100, shots: 10, hits: 1 }, 2),
    row(2, 2, 0, false, 'mavka', { healing: 500, shots: 30, hits: 15 }, 2),
    row(3, 1, 1, null, 'vii', { kills: 1, deaths: 1, damage: 200, shots: 4, hits: 2 }, 2),
  ];

  it('summarizes win rate, K/D, accuracy and rates', () => {
    const s = summarize(rows.filter((r) => r.accountId === 1));
    expect(s).toMatchObject({ matches: 3, wins: 1, losses: 1, draws: 1, kills: 4, deaths: 4, kd: 1, damage: 900 });
    expect(s.winRate).toBe(0.5);
    expect(s.accuracy).toBeCloseTo(8 / 24);
    expect(s.damagePerMin).toBeCloseTo(300);
  });

  it('groups by turret, favourite first', () => {
    const g = summarizeBy(rows.filter((r) => r.accountId === 1), 'weaponId');
    expect(g.map((x) => x.id)).toEqual(['vii', 'kotyhoroshko']);
    expect(g[0]).toMatchObject({ matches: 2, kills: 4, damage: 800 });
  });

  it('turret efficiency per balance version', () => {
    const pts = weaponByVersion(rows);
    const vii = pts.filter((p) => p.id === 'vii').map((p) => [p.balanceVersion, p.damagePerMin]);
    expect(vii).toEqual([
      [1, 600],
      [2, 200],
    ]);
  });

  it('head to head splits same-team and versus matches', () => {
    const h = headToHead(rows, 1, 2);
    expect(h.together).toBe(2);
    expect(h.versus).toEqual({ matches: 1, winsA: 1, winsB: 0, draws: 0 });
    expect(h.sameTeam).toEqual({ matches: 1, wins: 0, losses: 1, draws: 0 });
  });
});
