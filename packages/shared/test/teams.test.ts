import { describe, expect, it } from 'vitest';
import {
  addBot,
  addTank,
  applyOnHit,
  createBotSystem,
  createDefaultConfig,
  createInput,
  createWorld,
  defaultMatchSettings,
  defaultTeam,
  impulseHit,
  Match,
  MatchPhase,
  parseMap,
  pickSpawn,
  respawnTank,
  setInput,
  spawnSeen,
  stepWorld,
  TEAM_BLUE,
  TEAM_RED,
  updateBots,
  type Spawn,
  type TankState,
  type WeaponConfig,
  type World,
} from '../src';
import { botProfile } from './bot-helpers';

const settings = (botsPerTeam = 5) => defaultMatchSettings({ mapId: 'sandbox', killLimit: undefined, botsPerTeam });

/** Ends the round right away (results screen), as a kill / time limit would. */
function toResults(m: Match): void {
  (m as unknown as { endRound(w: number): void }).endRound(0);
  expect(m.state.phase).toBe(MatchPhase.Results);
}

const humansAndBots = (m: Match, team: number) => {
  const humans = [...m.players.values()].filter((p) => p.tank.team === team).length;
  return { humans, bots: m.bots.bots.filter((b) => b.tank.team === team).length };
};

describe('blue / red teams', () => {
  it('a newcomer goes where there are fewer humans; a preference is honored; friends can be on opposite teams', () => {
    const m = new Match({ settings: settings(), seed: 1 });
    expect(m.join('a')!.tank.team).toBe(TEAM_BLUE); // tie -> blue
    expect(m.join('b')!.tank.team).toBe(TEAM_RED); // fewer humans on red
    const m2 = new Match({ settings: settings(), seed: 1 });
    expect(m2.join('a', { team: TEAM_RED })!.tank.team).toBe(TEAM_RED);
    expect(m2.join('b', { team: TEAM_RED })!.tank.team).toBe(TEAM_RED); // together
    expect(m2.teamCounts()).toEqual([
      { humans: 0, seats: 5 },
      { humans: 2, seats: 5 },
    ]);
  });

  it('defaultTeam: fewer humans with a free seat, blue on a tie, -1 when full', () => {
    expect(defaultTeam([{ humans: 0, seats: 5 }, { humans: 0, seats: 5 }])).toBe(0);
    expect(defaultTeam([{ humans: 2, seats: 5 }, { humans: 1, seats: 5 }])).toBe(1);
    expect(defaultTeam([{ humans: 1, seats: 1 }, { humans: 1, seats: 2 }])).toBe(1);
    expect(defaultTeam([{ humans: 1, seats: 1 }, { humans: 1, seats: 1 }])).toBe(-1);
  });

  it('bots fill every free seat of both teams and rebalance on join / leave', () => {
    const m = new Match({ settings: settings(3), seed: 2 });
    expect(humansAndBots(m, 0)).toEqual({ humans: 0, bots: 3 });
    expect(humansAndBots(m, 1)).toEqual({ humans: 0, bots: 3 });
    m.join('a', { team: 1 });
    m.join('b', { team: 1 });
    expect(humansAndBots(m, 1)).toEqual({ humans: 2, bots: 1 });
    expect(humansAndBots(m, 0)).toEqual({ humans: 0, bots: 3 });
    m.leave('a');
    expect(humansAndBots(m, 1)).toEqual({ humans: 1, bots: 2 });
    // a full team: the newcomer lands on the other one
    const f = new Match({ settings: settings(1), seed: 3 });
    f.join('a', { team: 0 });
    expect(f.join('b', { team: 0 })!.tank.team).toBe(1);
    expect(f.join('c')).toBeNull();
  });

  it('no team change mid-round; on the results screen it is queued for the next round', () => {
    const m = new Match({ settings: settings(), seed: 4 });
    m.join('a', { team: 0 });
    m.step();
    expect(m.requestTeam('a', 1)).toBe(0);
    expect(m.players.get('a')!.tank.team).toBe(0);
    toResults(m);
    expect(m.requestTeam('a', 1)).toBe(1);
    expect(m.players.get('a')!.tank.team).toBe(0); // still this round's team
    expect(m.requestTeam('a', 7)).toBe(1); // junk: unchanged
    const next = m.nextRound(5);
    expect(next.players.get('a')!.tank.team).toBe(1);
    expect(next.players.get('a')!.nextTeam).toBe(-1);
    // asking for the current team cancels a pending switch
    toResults(next);
    expect(next.requestTeam('a', 0)).toBe(0);
    expect(next.requestTeam('a', 1)).toBe(1);
    expect(next.nextRound(6).players.get('a')!.tank.team).toBe(1);
  });

  it('a switch needs a seat next round (counting everyone else planned there)', () => {
    const m = new Match({ settings: settings(2), seed: 6 });
    m.join('a', { team: 0 });
    m.join('b', { team: 1 });
    m.join('c', { team: 1 });
    toResults(m);
    expect(m.requestTeam('a', 1)).toBe(0); // red is full (b, c)
    expect(m.requestTeam('b', 0)).toBe(0); // b moves to blue...
    expect(m.requestTeam('a', 1)).toBe(1); // ...so a seat on red is free next round
    const next = m.nextRound(7);
    expect(['a', 'b', 'c'].map((id) => next.players.get(id)!.tank.team)).toEqual([1, 0, 1]);
  });

  it('leaving and coming back in the same round returns to the old team (accounts and guests); a new round forgets', () => {
    const m = new Match({ settings: settings(), seed: 8 });
    m.join('s1', { team: 1, accountId: 42 });
    m.join('g1', { team: 1, guestId: 'browser-1' });
    m.leave('s1');
    m.leave('g1');
    expect(m.join('s2', { team: 0, accountId: 42 })!.tank.team).toBe(1);
    expect(m.join('g2', { guestId: 'browser-1' })!.tank.team).toBe(1); // even against "fewer humans"
    expect(m.join('x', { team: 0 })!.tank.team).toBe(0); // others pick freely
    const next = m.nextRound(9);
    next.leave('s2');
    expect(next.join('s3', { team: 0, accountId: 42 })!.tank.team).toBe(1); // left this round on red
    const fresh = new Match({ settings: settings(), seed: 10 });
    expect(fresh.join('s4', { team: 0, accountId: 42 })!.tank.team).toBe(0);
  });
});

// Blue zone: 2 cells walled in at the top (no one sees them) + 4 open cells below.
const ZONED = ['##########', '#11#.....#', '####.....#', '#11......#', '#11.....2#', '##########'];

function zonedWorld(seed = 1): World {
  return createWorld(createDefaultConfig(), parseMap(ZONED, 4), seed);
}

const inZone = (w: World, team: number, x: number, y: number) => w.map.zones[team]!.some((c) => Math.hypot(c.x - x, c.y - y) < 1e-6);

describe('spawn zones', () => {
  it('maps have zones per team instead of P / b / B points', () => {
    const map = parseMap(ZONED, 4);
    expect(map.zones[0]).toHaveLength(6);
    expect(map.zones[1]).toHaveLength(1);
    expect(() => parseMap(['###', '#P#', '###'], 4)).toThrow(/Unknown map symbol 'P'/);
    expect(() => parseMap(['###', '#B#', '###'], 4)).toThrow(/Unknown map symbol 'B'/);
  });

  it('battle start: every tank in its own zone, no two overlapping; same seed = same points', () => {
    const points = (seed: number) => {
      const m = new Match({ settings: settings(), seed });
      for (const t of m.slots) expect(inZone(m.world, t.team, t.x, t.y)).toBe(true);
      for (const a of m.slots) for (const b of m.slots) if (a !== b) expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(a.radius + b.radius);
      return m.slots.map((t) => [t.x, t.y, t.angle]);
    };
    expect(points(11)).toEqual(points(11));
  });

  it('respawn avoids cells an enemy sees while safe ones exist, and cells tanks stand on', () => {
    const w = zonedWorld();
    addTank(w, { team: TEAM_RED, hullId: 'kharakternyk', weaponId: 'kotyhoroshko', spawn: { x: 34, y: 14, angle: Math.PI } });
    const out: Spawn = { x: 0, y: 0, angle: 0 };
    for (let i = 0; i < 20; i++) {
      expect(pickSpawn(w, TEAM_BLUE, 2, null, out)).toBe(true);
      expect(out.y).toBeLessThan(8); // the walled-in cells
      expect(spawnSeen(w, TEAM_BLUE, out.x, out.y)).toBe(false);
    }
    // occupy the hidden cells: the least seen of the rest, still not on a tank
    const hidden = w.map.zones[0]!.filter((c) => c.y < 8);
    for (const c of hidden) addTank(w, { team: TEAM_BLUE, hullId: 'kharakternyk', weaponId: 'kotyhoroshko', spawn: c });
    pickSpawn(w, TEAM_BLUE, 2, null, out);
    expect(out.y).toBeGreaterThan(12);
    for (const c of hidden) expect(Math.hypot(c.x - out.x, c.y - out.y)).toBeGreaterThan(1);
    // the spawn faces the map center
    expect(Math.cos(out.angle)).toBeGreaterThan(0);
  });

  it('is deterministic for a seed (world.rng)', () => {
    const pick = (seed: number) => {
      const w = zonedWorld(seed);
      const out: Spawn = { x: 0, y: 0, angle: 0 };
      return Array.from({ length: 6 }, () => (pickSpawn(w, TEAM_BLUE, 2, null, out), [out.x, out.y]));
    };
    expect(pick(3)).toEqual(pick(3));
  });

  it('respawnTank moves a team tank to its zone; dummies keep their point', () => {
    const w = zonedWorld();
    const t = addTank(w, { team: TEAM_BLUE, hullId: 'kharakternyk', weaponId: 'kotyhoroshko', spawn: { x: 30, y: 14, angle: 0 } });
    t.alive = false;
    respawnTank(w, t);
    expect(inZone(w, TEAM_BLUE, t.x, t.y)).toBe(true);
    const d = addTank(w, { team: 99, hullId: 'dummy', weaponId: 'kotyhoroshko', spawn: { x: 30, y: 14, angle: 0 } });
    respawnTank(w, d);
    expect([d.x, d.y, d.protectMs]).toEqual([30, 14, 0]);
  });
});

describe('spawn protection', () => {
  const OPEN = ['##########', '#........#', '#........#', '#........#', '#........#', '##########'];
  const hitAll = (w: World): WeaponConfig => ({ ...w.config.weapons.perun!, impulse: 50, onHit: [{ damage: 30 }, { slow: 0.5, ms: 2000 }] });

  function setup() {
    const w = createWorld(createDefaultConfig(), parseMap(OPEN, 4), 1);
    const enemy = addTank(w, { team: TEAM_RED, hullId: 'kharakternyk', weaponId: 'kotyhoroshko', spawn: { x: 30, y: 12, angle: Math.PI } });
    const me = addTank(w, { team: TEAM_BLUE, hullId: 'kharakternyk', weaponId: 'kotyhoroshko', spawn: { x: 10, y: 12, angle: 0 } });
    respawnTank(w, me);
    return { w, enemy, me };
  }

  it('2 s (config) of no damage, pushes or statuses from enemies; then it wears off', () => {
    const { w, enemy, me } = setup();
    expect(me.protectMs).toBe(w.config.spawnProtectionMs);
    expect(w.config.spawnProtectionMs).toBe(2000);
    applyOnHit(w, me, enemy.id, enemy.team, hitAll(w), 1);
    impulseHit(w, me, enemy.id, enemy.team, hitAll(w), 1, 0, 1);
    expect([me.hp, me.slowMs, me.speed, me.sideSpeed]).toEqual([me.maxHp, 0, 0, 0]);
    for (let i = 0; i < 61; i++) stepWorld(w);
    expect(me.protectMs).toBe(0);
    applyOnHit(w, me, enemy.id, enemy.team, hitAll(w), 1);
    expect(me.hp).toBe(me.maxHp - 30);
    expect(me.slowMs).toBeGreaterThan(0);
  });

  it("the protected tank's first shot ends it", () => {
    const { w, me } = setup();
    setInput(me, { ...createInput(), fire: true });
    stepWorld(w);
    expect(me.protectMs).toBe(0);
  });

  it('bots do not target protected tanks', () => {
    const { w, enemy, me } = setup();
    const sys = createBotSystem(w);
    const brain = addBot(sys, enemy, botProfile(w.config, 'hard'));
    const seen: (TankState | null)[] = [];
    for (let i = 0; i < 45; i++) {
      updateBots(sys, w);
      stepWorld(w);
      if (me.protectMs > 0) seen.push(brain.target);
    }
    expect(seen.every((t) => t === null)).toBe(true);
    for (let i = 0; i < 60 && !brain.target; i++) {
      updateBots(sys, w);
      stepWorld(w);
    }
    expect(brain.target).toBe(me);
  });
});
