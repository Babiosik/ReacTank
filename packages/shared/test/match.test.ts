import { describe, expect, it } from 'vitest';
import {
  DRAW,
  defaultMatchSettings,
  Match,
  MatchPhase,
  parseMatchSettings,
  RESULTS_TICKS,
  TICK_RATE,
  type MatchSettings,
  type TankState,
} from '../src';

/** A battle without bot brains: nothing happens unless the test makes it happen. */
function quiet(overrides: Partial<MatchSettings>, seed = 1): Match {
  const m = new Match({ settings: defaultMatchSettings({ mapId: 'sandbox', ...overrides }), seed });
  m.bots.bots.length = 0;
  return m;
}

/** Kills `victim` during the next step, credited to `killer` (afterburn: a kill from inside stepWorld). */
function killNextStep(m: Match, victim: TankState, killer: TankState): void {
  victim.hp = 1;
  victim.burnDps = 1000;
  victim.burnDecay = 0;
  victim.burnSourceId = killer.id;
  m.step();
  expect(victim.alive).toBe(false);
}

function stepUntil(m: Match, done: () => boolean, max = 10_000): number {
  let n = 0;
  while (!done() && n < max) {
    m.step();
    n++;
  }
  return n;
}

describe('team deathmatch rules', () => {
  it('ends on the kill limit with the right winner and stats', () => {
    const m = quiet({ killLimit: 2, timeLimitMs: undefined });
    const a = m.join('a', { name: 'Alice' })!;
    const [r0, r1] = m.seats[1];
    killNextStep(m, r0!, a.tank);
    expect(m.state.score).toEqual([1, 0]);
    expect(m.state.phase).toBe(MatchPhase.Playing);
    killNextStep(m, r1!, a.tank);
    expect(m.state.phase).toBe(MatchPhase.Results);
    expect(m.state.winner).toBe(0);
    const res = m.result!;
    expect(res.winner).toBe(0);
    expect(res.score).toEqual([2, 0]);
    expect(res.seed).toBe(1);
    expect(res.configVersion).toMatch(/^[0-9a-f]{8}$/);
    const alice = res.participants.find((p) => p.id === 'a')!;
    expect(alice).toMatchObject({ name: 'Alice', team: 0, bot: false, kills: 2, deaths: 0 });
    expect(alice.damage).toBeGreaterThan(0);
    expect(res.participants.find((p) => p.tankId === r0!.id && p.bot)!.deaths).toBe(1);
  });

  it('ends on the time limit; the leader wins', () => {
    const m = quiet({ killLimit: undefined, timeLimitMs: 60_000 });
    const a = m.join('a')!;
    killNextStep(m, m.seats[0][1]!, m.seats[1][0]!);
    const ticks = stepUntil(m, () => m.state.phase === MatchPhase.Results);
    expect(m.state.endTick).toBe(60 * TICK_RATE);
    expect(ticks).toBeGreaterThan(0);
    expect(m.state.winner).toBe(1);
    expect(a.tank.team).toBe(0);
  });

  it('a tied score at the time limit is a draw', () => {
    const m = quiet({ killLimit: undefined, timeLimitMs: 60_000 });
    killNextStep(m, m.seats[0][1]!, m.seats[1][0]!);
    killNextStep(m, m.seats[1][1]!, m.seats[0][0]!);
    stepUntil(m, () => m.state.phase === MatchPhase.Results);
    expect(m.state.score).toEqual([1, 1]);
    expect(m.state.winner).toBe(DRAW);
    expect(m.result!.winner).toBe(DRAW);
  });

  it('with both limits, whichever comes first ends the round', () => {
    const kills = quiet({ killLimit: 1, timeLimitMs: 60_000 });
    killNextStep(kills, kills.seats[1][0]!, kills.seats[0][0]!);
    expect(kills.state.phase).toBe(MatchPhase.Results);
    expect(kills.state.endTick).toBeLessThan(60 * TICK_RATE);

    const time = quiet({ killLimit: 50, timeLimitMs: 60_000 });
    killNextStep(time, time.seats[1][0]!, time.seats[0][0]!);
    stepUntil(time, () => time.state.phase === MatchPhase.Results);
    expect(time.state.endTick).toBe(60 * TICK_RATE);
    expect(time.state.winner).toBe(0);
  });

  it('self-destruction scores nothing for the enemy, but counts as a death', () => {
    const m = quiet({ killLimit: 5 });
    const a = m.join('a')!;
    killNextStep(m, a.tank, a.tank);
    expect(m.state.score).toEqual([0, 0]);
    expect(a.stats.deaths).toBe(1);
    expect(a.stats.kills).toBe(0);
  });

  it('freezes the round on the results screen, then restarts with a new seed and clean stats', () => {
    const m = quiet({ killLimit: 1 });
    const a = m.join('a', { name: 'Alice', team: 1, hullId: 'velet', weaponId: 'vii' })!;
    killNextStep(m, m.seats[0][0]!, a.tank);
    expect(m.restartDue()).toBe(false);
    for (let i = 0; i < RESULTS_TICKS; i++) {
      m.setLocalInput('a', { throttle: 1, steer: 0, turret: 0, centerTurret: false, fire: true, aimTurret: false, aimAngle: 0 });
      m.step();
    }
    expect(a.tank.speed).toBe(0);
    expect(m.state.score).toEqual([0, 1]);
    expect(m.restartDue()).toBe(true);

    const next = m.nextRound(2);
    expect(next.seed).toBe(2);
    expect(next.state.score).toEqual([0, 0]);
    expect(next.state.phase).toBe(MatchPhase.Playing);
    expect(next.result).toBeNull();
    const a2 = next.players.get('a')!;
    expect(a2.tank.team).toBe(1);
    expect(a2.tank.weaponId).toBe('vii');
    expect(a2.stats).toMatchObject({ name: 'Alice', kills: 0, deaths: 0, damage: 0 });
    expect(next.participants.every((p) => p.kills === 0 && p.deaths === 0)).toBe(true);
  });

  it('applies a garage change only when the tank respawns', () => {
    const m = quiet({ killLimit: 10 });
    const a = m.join('a', { hullId: 'kharakternyk', weaponId: 'kotyhoroshko' })!;
    expect(m.requestLoadout('a', 'velet', 'vii')).toBe(true);
    for (let i = 0; i < 30; i++) m.step();
    expect(a.tank.hullId).toBe('kharakternyk');
    expect(a.tank.weaponId).toBe('kotyhoroshko');
    killNextStep(m, a.tank, m.seats[1][0]!);
    stepUntil(m, () => a.tank.alive);
    expect(a.tank.hullId).toBe('velet');
    expect(a.tank.weaponId).toBe('vii');
    expect(a.tank.hp).toBe(a.tank.maxHp);
  });

  it('scoreboard lists every seat with names and live counters', () => {
    const m = quiet({ killLimit: 10 });
    const a = m.join('a', { name: 'Alice' })!;
    const v0 = m.statsVersion;
    killNextStep(m, m.seats[1][2]!, a.tank);
    expect(m.statsVersion).toBeGreaterThan(v0);
    const rows = m.scoreboard();
    expect(rows).toHaveLength(10);
    expect(rows[0]).toMatchObject({ name: 'Alice', team: 0, bot: false, kills: 1 });
  });
});

describe('battle settings validation', () => {
  const ok = defaultMatchSettings();

  it('accepts the defaults', () => {
    expect(parseMatchSettings(ok).ok).toBe(true);
  });

  it.each([
    ['no limit at all', { ...ok, killLimit: undefined, timeLimitMs: undefined }],
    ['unknown map', { ...ok, mapId: 'moon' }],
    ['practice map', { ...ok, mapId: 'arena' }],
    ['too many bots for the map', { ...ok, botsPerTeam: 6 }],
    ['zero seats', { ...ok, botsPerTeam: 0 }],
    ['unknown mode', { ...ok, mode: 'ctf' }],
    ['bot skill rank 0', { ...ok, botSkillRank: 0 }],
    ['empty name', { ...ok, name: '   ' }],
    ['huge time limit', { ...ok, timeLimitMs: 1e9 }],
    ['fractional kills', { ...ok, killLimit: 2.5 }],
    ['extra fields', { ...ok, admin: true }],
    ['not an object', 'tdm'],
  ])('rejects %s', (_label, input) => {
    expect(parseMatchSettings(input).ok).toBe(false);
  });

  it('drops the pre-15a bot difficulty of saved settings', () => {
    const r = parseMatchSettings({ ...ok, botDifficulty: 'hard' });
    expect(r.ok && 'botDifficulty' in r.settings).toBe(false);
  });

  it('allows a practice map only for dev shortcuts', () => {
    const r = parseMatchSettings(defaultMatchSettings({ mapId: 'arena' }), { allowPractice: true });
    expect(r.ok).toBe(true);
  });
});
