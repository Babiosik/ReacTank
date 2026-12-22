import { describe, expect, it } from 'vitest';
import {
  addTank,
  asciiToMapData,
  BUILTIN_MAPS,
  checkMap,
  createCtfTracker,
  createDefaultConfig,
  createMatchState,
  createSnapshot,
  decodeSnapshot,
  createNavGrid,
  createWorld,
  DRAW,
  enableFlags,
  EventType,
  fallKill,
  FLAG_FROM_BASE,
  FLAG_VOID,
  FlagPhase,
  HULLS,
  killTank,
  loadMap,
  mapDataOrThrow,
  mapModes,
  Match,
  MODES,
  NO_WINNER,
  onFlagEvent,
  parseMapData,
  parseMatchSettings,
  stepWorld,
  trackCarriers,
  defaultMatchSettings,
  type GameEvent,
  type MapData,
  type TankState,
  type World,
} from '../src';

/** 30 x 12 cells of 2 m: blue zone west, red zone east, bases `b` / `r` in front of them. */
export function ctfRows(): string[] {
  const w = 30;
  const rows: string[] = [];
  for (let y = 0; y < 12; y++) {
    if (y === 0 || y === 11) {
      rows.push('#'.repeat(w));
      continue;
    }
    const c: string[] = Array.from({ length: w }, (_, x) => (x === 0 || x === w - 1 ? '#' : '.'));
    if (y >= 2 && y <= 9) c[1] = c[2] = '1';
    if (y >= 2 && y <= 9) c[w - 2] = c[w - 3] = '2';
    if (y === 6) {
      c[5] = 'b';
      c[w - 6] = 'r';
    }
    if (y >= 4 && y <= 7) c[15] = '#';
    rows.push(c.join(''));
  }
  return rows;
}

export function ctfMap(id = 'ctf-test'): MapData {
  return mapDataOrThrow(asciiToMapData(ctfRows(), 2, { id, teamSize: [3, 3] }), HULLS);
}

function setup(): { world: World; blue: TankState; red: TankState; blue2: TankState } {
  const world = createWorld(createDefaultConfig(), loadMap(ctfMap()), 3);
  expect(enableFlags(world)).toBe(true);
  const z = world.map.zones;
  const blue = addTank(world, { team: 0, hullId: 'chumak', weaponId: 'perun', spawn: z[0][0]! });
  const blue2 = addTank(world, { team: 0, hullId: 'chumak', weaponId: 'perun', spawn: z[0][3]! });
  const red = addTank(world, { team: 1, hullId: 'chumak', weaponId: 'perun', spawn: z[1][0]! });
  return { world, blue, red, blue2 };
}

function put(t: TankState, x: number, y: number): void {
  t.x = t.prevX = x;
  t.y = t.prevY = y;
}

function events(world: World, type: number): GameEvent[] {
  return world.events.slice(0, world.eventCount).filter((e) => e.type === type);
}

function stepUntil(world: World, ticks: number): void {
  for (let i = 0; i < ticks; i++) stepWorld(world);
}

describe('ctf rules (sim/flags.ts)', () => {
  it('a tank takes the enemy flag off its base and carries it', () => {
    const { world, blue } = setup();
    const red = world.flags.flags[1];
    put(blue, red.baseX + 1, red.baseY);
    stepWorld(world);
    expect(red.phase).toBe(FlagPhase.Carried);
    expect(red.carrierId).toBe(blue.id);
    const take = events(world, EventType.FlagTake);
    expect(take).toHaveLength(1);
    expect(take[0]!.value & FLAG_FROM_BASE).toBeTruthy();
    put(blue, red.baseX - 6, red.baseY);
    stepWorld(world);
    expect(red.x).toBeCloseTo(blue.x, 3);
  });

  it('a capture counts only while the own flag is on its base', () => {
    const { world, blue, red } = setup();
    const [bf, rf] = world.flags.flags;
    put(blue, rf.baseX, rf.baseY);
    put(red, bf.baseX, bf.baseY);
    stepWorld(world);
    expect(bf.phase).toBe(FlagPhase.Carried);
    expect(rf.phase).toBe(FlagPhase.Carried);
    // red carrier waits elsewhere; blue brings the red flag home: own flag gone -> no capture
    put(red, 30, 4);
    put(blue, bf.baseX, bf.baseY);
    stepWorld(world);
    expect(events(world, EventType.FlagCapture)).toHaveLength(0);
    expect(rf.phase).toBe(FlagPhase.Carried);
    // the red carrier dies: blue flag drops where it died
    killTank(world, red, blue.id, 'perun');
    stepWorld(world);
    expect(bf.phase).toBe(FlagPhase.Dropped);
    expect(events(world, EventType.FlagDrop)).toHaveLength(1);
    expect(bf.x).toBeCloseTo(30, 0);
    // blue touches its own dropped flag: home
    put(blue, 30, 4);
    stepWorld(world);
    expect(bf.phase).toBe(FlagPhase.Base);
    const ret = events(world, EventType.FlagReturn);
    expect(ret[0]!.tankId).toBe(blue.id);
    // now the capture counts
    put(blue, bf.baseX, bf.baseY);
    stepWorld(world);
    const cap = events(world, EventType.FlagCapture);
    expect(cap).toHaveLength(1);
    expect(cap[0]!.value).toBe(1);
    expect(rf.phase).toBe(FlagPhase.Base);
  });

  it('a dropped enemy flag is picked up again (not a steal), and returns by itself when untouched', () => {
    const { world, blue, blue2 } = setup();
    const rf = world.flags.flags[1];
    put(blue, rf.baseX, rf.baseY);
    stepWorld(world);
    put(blue, 40, 16);
    stepWorld(world);
    killTank(world, blue, -1, 'perun');
    stepWorld(world);
    expect(rf.phase).toBe(FlagPhase.Dropped);
    put(blue2, rf.x, rf.y);
    stepWorld(world);
    expect(rf.carrierId).toBe(blue2.id);
    expect(events(world, EventType.FlagTake)[0]!.value & FLAG_FROM_BASE).toBe(0);
    // drop again, wait out the auto return
    put(blue2, 40, 16);
    stepWorld(world);
    killTank(world, blue2, -1, 'perun');
    stepWorld(world);
    expect(rf.phase).toBe(FlagPhase.Dropped);
    put(blue, 4, 4);
    put(blue2, 4, 6);
    const ticks = Math.ceil(world.config.ctf.autoReturnMs / (1000 / 30));
    let returned = false;
    for (let i = 0; i < ticks + 2 && !returned; i++) {
      stepWorld(world);
      returned = events(world, EventType.FlagReturn).some((e) => e.tankId === -1);
    }
    expect(returned).toBe(true);
    expect(rf.phase).toBe(FlagPhase.Base);
  });

  it('a carrier falling into the void sends the flag straight home', () => {
    const { world, blue } = setup();
    const rf = world.flags.flags[1];
    put(blue, rf.baseX, rf.baseY);
    stepWorld(world);
    put(blue, 40, 16);
    stepWorld(world);
    blue.z = world.map.killZ - 1;
    fallKill(world, blue);
    stepUntil(world, 1);
    expect(rf.phase).toBe(FlagPhase.Base);
    const ret = events(world, EventType.FlagReturn);
    expect(ret[0]!.value & FLAG_VOID).toBeTruthy();
  });

  it('is off on a map without bases', () => {
    const w = createWorld(createDefaultConfig(), loadMap(BUILTIN_MAPS.arena!), 1);
    expect(enableFlags(w)).toBe(false);
    expect(w.flags.on).toBe(false);
  });
});

describe('ctf capture pool (mode/ctf.ts)', () => {
  function pool() {
    const world = createWorld(createDefaultConfig(), loadMap(ctfMap()), 3);
    enableFlags(world);
    for (let i = 0; i < 4; i++) addTank(world, { team: i < 3 ? 0 : 1, hullId: 'chumak', weaponId: 'perun', spawn: world.map.zones[0][i]! });
    const tr = createCtfTracker(world, createNavGrid(world.map));
    const got = new Map<number, number>();
    const credit = (id: number, p: number) => got.set(id, (got.get(id) ?? 0) + p);
    const teamOf = (id: number) => world.tanks.find((t) => t.id === id)?.team ?? -1;
    const rf = world.flags.flags[1];
    const ev = (type: number, tankId: number, value: number, x = rf.x, y = rf.y): GameEvent => ({ type: type as never, x, y, z: 0, x2: x, y2: y, z2: 0, tankId, sourceId: -1, value, weaponId: '' });
    const carry = (id: number, x: number) => {
      rf.phase = FlagPhase.Carried;
      rf.carrierId = id;
      rf.x = x;
      rf.y = 13;
      trackCarriers(tr, world);
    };
    return { world, tr, got, credit, teamOf, rf, ev, carry };
  }

  it('one carrier gets the whole pool', () => {
    const { world, tr, got, credit, teamOf, rf, ev, carry } = pool();
    onFlagEvent(tr, world, ev(EventType.FlagTake, 1, 1 | FLAG_FROM_BASE), credit, teamOf);
    for (let x = rf.baseX; x > 14; x -= 0.5) carry(1, x);
    onFlagEvent(tr, world, ev(EventType.FlagCapture, 1, 1, 11, 13), credit, teamOf);
    expect(got.get(1)).toBeCloseTo(50, 6);
    expect(tr.captures[0]).toBe(1);
  });

  it('several carriers split 70 % by the way each won; driving back takes nothing away; total = 50', () => {
    const { world, tr, got, credit, teamOf, rf, ev, carry } = pool();
    const start = rf.baseX;
    onFlagEvent(tr, world, ev(EventType.FlagTake, 1, 1 | FLAG_FROM_BASE), credit, teamOf);
    for (let x = start; x >= start - 10; x -= 0.5) carry(1, x);
    // tank 1 drives back 4 m: no minus
    for (let x = start - 10; x <= start - 6; x += 0.5) carry(1, x);
    onFlagEvent(tr, world, ev(EventType.FlagDrop, 1, 1), credit, teamOf);
    onFlagEvent(tr, world, ev(EventType.FlagTake, 2, 1, start - 6, 13), credit, teamOf);
    for (let x = start - 6; x > 14; x -= 0.5) carry(2, x);
    onFlagEvent(tr, world, ev(EventType.FlagCapture, 2, 1, 11, 13), credit, teamOf);
    const a = got.get(1)!;
    const b = got.get(2)!;
    expect(a + b).toBeCloseTo(50, 6);
    // tank 1: steal 5 + its path share; tank 2: capture 10 + the rest
    const pa = tr.progress; // reset after the capture
    expect(pa[1].every((v) => v === 0)).toBe(true);
    expect(a).toBeGreaterThan(5);
    expect(b).toBeGreaterThan(10);
    // tank 1 won 10 m (the 4 m back cost nothing), tank 2 the rest
    expect((a - 5) / 35).toBeGreaterThan(0.15);
    expect((a - 5) / 35).toBeLessThan(0.45);
  });

  it('returning the own flag and killing the carrier pay their points', () => {
    const { world, tr, got, credit, teamOf, ev } = pool();
    onFlagEvent(tr, world, ev(EventType.FlagReturn, 4, 1), credit, teamOf);
    expect(got.get(4)).toBe(world.config.ctf.returnScore);
    const drop = ev(EventType.FlagDrop, 4, 0);
    drop.sourceId = 4; // the blue flag dropped, credited to a red tank: not a carrier kill
    onFlagEvent(tr, world, drop, credit, teamOf);
    expect(got.get(4)).toBe(world.config.ctf.returnScore);
    drop.sourceId = 1; // blue tank 1 destroyed the red carrier of the blue flag
    onFlagEvent(tr, world, drop, credit, teamOf);
    expect(got.get(1)).toBe(world.config.ctf.carrierKillBonus);
  });
});

describe('ctf rounds', () => {
  const settings = (s = {}) => defaultMatchSettings({ mapId: 'ctf-test', mode: 'ctf', botsPerTeam: 1, ...s });

  it('ends at the capture limit or the time limit; equal captures = draw', () => {
    const st = createMatchState(0);
    const s = settings({ captureLimit: 2, timeLimitMs: 60_000 });
    expect(MODES.ctf.checkEnd(st, s, 10)).toBe(NO_WINNER);
    st.score[1] = 2;
    expect(MODES.ctf.checkEnd(st, s, 10)).toBe(1);
    st.score = [1, 1];
    expect(MODES.ctf.checkEnd(st, s, 1800)).toBe(DRAW);
    st.score = [2, 1];
    st.score[0] = 1;
    st.score[1] = 0;
    expect(MODES.ctf.checkEnd(st, settings({ captureLimit: undefined, timeLimitMs: 60_000 }), 1800)).toBe(0);
  });

  it('a capture in a Match adds to the team score, stats and points; kills do not score', () => {
    const map = ctfMap();
    const m = new Match({ settings: settings({ captureLimit: 1 }), seed: 9, map });
    const blue = m.seats[0][0]!;
    const [bf, rf] = m.world.flags.flags;
    for (let i = 0; i < 3 && rf.phase !== FlagPhase.Carried; i++) {
      put(blue, rf.baseX, rf.baseY);
      m.step();
    }
    expect(rf.carrierId).toBe(blue.id);
    for (let i = 0; i < 5 && m.result === null; i++) {
      put(blue, bf.baseX, bf.baseY);
      m.step();
    }
    expect(m.score[0]).toBe(1);
    expect(m.result?.winner).toBe(0);
    expect(m.result?.ctf?.captures).toEqual([1, 0]);
    const p = m.result!.participants.find((x) => x.tankId === blue.id)!;
    expect(p.captures).toBe(1);
    expect(p.steals).toBe(1);
    expect(p.score).toBeGreaterThanOrEqual(50);
    expect(MODES.ctf.killsScore).toBe(false);
  });

  it('flag state travels in the snapshot', () => {
    const m = new Match({ settings: settings(), seed: 9, map: ctfMap() });
    const blue = m.seats[0][0]!;
    const rf = m.world.flags.flags[1];
    put(blue, rf.baseX, rf.baseY);
    m.step();
    const snap = createSnapshot();
    expect(decodeSnapshot(m.snapshotFor(m.join('x')!), m.ids, snap)).toBe(true);
    expect(snap.flagCount).toBe(2);
    expect(snap.flags[0]!.phase).toBe(FlagPhase.Base);
    expect(snap.flags[1]!.phase).toBe(FlagPhase.Carried);
    expect(snap.flags[1]!.carrierId).toBe(blue.id);
    const tdm = new Match({ settings: defaultMatchSettings({ mapId: 'sandbox', botsPerTeam: 1 }), seed: 1 });
    expect(decodeSnapshot(tdm.snapshotFor(tdm.join('y')!), tdm.ids, snap)).toBe(true);
    expect(snap.flagCount).toBe(0);
  });
});

describe('ctf bots', () => {
  it('roles: the cautious third of each team defends, the reckless attack', () => {
    const m = new Match({ settings: defaultMatchSettings({ mapId: 'sandbox', mode: 'ctf', botsPerTeam: 5 }), seed: 4 });
    for (const team of [0, 1]) {
      const mine = m.bots.bots.filter((b) => b.tank.team === team);
      const def = mine.filter((b) => b.role === 'defend');
      expect(def).toHaveLength(2);
      const maxDef = Math.max(...def.map((b) => b.profile.aggression));
      expect(mine.filter((b) => b.role === 'attack').every((b) => b.profile.aggression >= maxDef)).toBe(true);
    }
    const tdm = new Match({ settings: defaultMatchSettings({ mapId: 'sandbox', botsPerTeam: 5 }), seed: 4 });
    expect(tdm.bots.bots.every((b) => b.role === 'attack')).toBe(true);
  });

  it('bot vs bot rounds end in captures, novices and veterans alike (not a deathmatch)', () => {
    for (const rank of [1, 20]) {
      let captures = 0;
      let steals = 0;
      for (const seed of [3, 29]) {
        const m = new Match({ settings: defaultMatchSettings({ mapId: 'sandbox', mode: 'ctf', botsPerTeam: 5, creatorRank: rank, botSkillRank: rank, timeLimitMs: 5 * 60_000, captureLimit: 99 }), seed });
        while (!m.result) m.step();
        captures += m.result.score[0] + m.result.score[1];
        steals += m.result.ctf!.steals[0] + m.result.ctf!.steals[1];
      }
      expect(steals, `rank ${rank}`).toBeGreaterThan(4);
      expect(captures, `rank ${rank}`).toBeGreaterThan(1);
    }
  }, 120_000);
});

describe('ctf maps and settings', () => {
  it('a map supports ctf with both bases; settings follow the mode', () => {
    expect(mapModes(ctfMap())).toEqual(['tdm', 'ctf']);
    expect(mapModes(BUILTIN_MAPS.arena!)).toEqual(['tdm']);
    expect(mapModes(BUILTIN_MAPS.sandbox!)).toEqual(['tdm', 'ctf', 'cp']);
    expect(parseMatchSettings(defaultMatchSettings({ mapId: 'sandbox', mode: 'ctf' })).ok).toBe(true);
    expect(defaultMatchSettings({ mode: 'ctf' }).captureLimit).toBe(3);
    const r = parseMatchSettings({ ...defaultMatchSettings({ mapId: 'arena', mode: 'ctf' }) }, { allowPractice: true });
    expect(r.ok).toBe(false);
    const both = parseMatchSettings({ ...defaultMatchSettings({ mapId: 'sandbox', mode: 'ctf' }), killLimit: 10 });
    expect(both.ok).toBe(false);
    const none = parseMatchSettings({ ...defaultMatchSettings({ mapId: 'sandbox', mode: 'ctf', timeLimitMs: undefined }), captureLimit: undefined });
    expect(none.ok).toBe(false);
  });

  it('map file: bases round-trip, a second base of a team and a base on a wall are errors', () => {
    const m = ctfMap();
    expect(m.modeObjects).toHaveLength(2);
    const dup = { ...m, modeObjects: [...m.modeObjects, { type: 'flag', team: 0, x: 8, y: 8 }] };
    expect(parseMapData(dup).ok).toBe(false);
    const wall = { ...m, modeObjects: [{ type: 'flag', team: 0, x: 0, y: 0 }, m.modeObjects[1]] };
    expect(parseMapData(wall).ok).toBe(false);
    const old = { ...m } as Partial<MapData>;
    delete old.modeObjects;
    const p = parseMapData(old);
    expect(p.ok && p.map.modeObjects).toEqual([]);
  });

  it('editor checks: one base, base in a zone, unreachable base, unfair ways', () => {
    const hulls = createDefaultConfig().hulls;
    const codes = (m: MapData) => checkMap(m, hulls).map((i) => `${i.level}:${i.code}`);
    expect(codes(ctfMap()).filter((c) => c.includes('ctf'))).toEqual([]);
    const one = { ...ctfMap(), modeObjects: [ctfMap().modeObjects[0]!] };
    expect(codes(one)).toContain('error:ctf-base-missing');
    const inZone = { ...ctfMap(), modeObjects: [{ type: 'flag' as const, team: 0 as const, x: 1, y: 5 }, ctfMap().modeObjects[1]!] };
    expect(codes(inZone)).toContain('error:ctf-base-in-zone');
    // red base walled in
    const rows = ctfRows().map((r, y) => (y === 5 || y === 7 ? r.slice(0, 23) + '###' + r.slice(26) : y === 6 ? r.slice(0, 23) + '#r#' + r.slice(26) : r));
    const walled = mapDataOrThrow(asciiToMapData(rows, 2, { id: 'w', teamSize: [3, 3] }), HULLS);
    expect(codes(walled)).toContain('error:ctf-base-unreachable');
    // red base far behind its zone corner vs blue base right in front of its zone
    const far = { ...ctfMap(), modeObjects: [ctfMap().modeObjects[0]!, { type: 'flag' as const, team: 1 as const, x: 16, y: 1 }] };
    expect(codes(far)).toContain('warning:ctf-unfair');
  });
});
