import { describe, expect, it } from 'vitest';
import {
  addBot,
  addTank,
  blankMap,
  buffSlot,
  canSee,
  createBotSystem,
  createDefaultConfig,
  createInput,
  createWorld,
  DropPhase,
  enableDrops,
  EventType,
  FALL_WEAPON,
  groundHeight,
  HULLS,
  loadMap,
  mapDataOrThrow,
  orderMoveTo,
  resolveBotSkill,
  setInput,
  stepWorld,
  TEAM_BLUE,
  TEAM_RED,
  updateBots,
  type BotBrain,
  type BotProfile,
  type BotSystem,
  type MapData,
  type TankState,
  type World,
} from '../src';

/**
 * Stage 15b: every bot feature on a small test map where it fires, and the
 * control: one rank below the feature's rank it does not.
 */
const CFG = createDefaultConfig();
const RANK = CFG.botSkill.features;

function paint(m: MapData, layer: 'walls' | 'terrain', x0: number, y0: number, x1: number, y1: number, ch: string): void {
  for (let y = y0; y <= y1; y++) {
    const row = [...m[layer][y]!];
    for (let x = x0; x <= x1; x++) row[x] = ch;
    m[layer][y] = row.join('');
  }
}

function mapWith(w: number, h: number, edit: (m: MapData) => void = () => {}): MapData {
  const m = blankMap({ id: 't', name: 't', width: w, height: h, cellSize: 1 });
  edit(m);
  return mapDataOrThrow(m, HULLS);
}

function world(m: MapData, seed = 7): World {
  return createWorld(createDefaultConfig(), loadMap(m), seed);
}

function tank(w: World, x: number, y: number, angle: number, team: number, hullId = 'kharakternyk', weaponId = 'kotyhoroshko'): TankState {
  const t = addTank(w, { team, hullId, weaponId, spawn: { x, y, angle } });
  t.protectMs = 0;
  return t;
}

/** A practice target that doesn't fight back: huge HP, no input. */
function sitter(w: World, x: number, y: number, hullId = 'kharakternyk'): TankState {
  const t = tank(w, x, y, Math.PI, TEAM_RED, hullId);
  t.maxHp = t.hp = 1e7;
  return t;
}

function profile(rank: number, aggression = 0.5, edit?: (p: BotProfile) => void): BotProfile {
  const p = resolveBotSkill(CFG, rank, aggression);
  edit?.(p);
  return p;
}

function run(w: World, sys: BotSystem, ticks: number, each?: () => void): void {
  for (let i = 0; i < ticks; i++) {
    updateBots(sys, w);
    stepWorld(w);
    each?.();
  }
}

function fallKills(w: World, id: number): number {
  let n = 0;
  for (let k = 0; k < w.eventCount; k++) {
    const e = w.events[k]!;
    if (e.type === EventType.Kill && e.tankId === id && e.weaponId === FALL_WEAPON) n++;
  }
  return n;
}

describe('ramming (push a target off a ledge)', () => {
  // a hole east of the target, 2 m from its hull
  const HOLE = (m: MapData) => paint(m, 'walls', 25, 8, 34, 31, 'o');

  function ramScene(rank: number, weaponId: string, hullId: string) {
    const w = world(mapWith(40, 40, HOLE));
    const sys = createBotSystem(w);
    const me = tank(w, 8, 20, 0, TEAM_BLUE, hullId, weaponId);
    const b = addBot(sys, me, profile(rank, 0.5));
    const enemy = sitter(w, 21.5, 20, 'pereleshnyk');
    let enemyFell = 0;
    let meFell = 0;
    const tactics = new Set<string>();
    run(w, sys, 30 * 25, () => {
      enemyFell += fallKills(w, enemy.id);
      meFell += fallKills(w, me.id);
      tactics.add(b.tactic);
    });
    return { enemyFell, meFell, tactics };
  }

  it('a heavy hull rams the target into the hole and stays out of it itself', () => {
    const on = ramScene(RANK.ramming, 'karachun', 'tur');
    expect(on.tactics.has('ram')).toBe(true);
    expect(on.enemyFell).toBeGreaterThan(0);
    expect(on.meFell).toBe(0);
  });

  it('a weapon with a push is fired from the far side of the target', () => {
    const on = ramScene(RANK.ramming, 'perun', 'kharakternyk');
    expect(on.tactics.has('push')).toBe(true);
    expect(on.enemyFell).toBeGreaterThan(0);
    expect(on.meFell).toBe(0);
  });

  it('control: one rank below, no ram, the target stays on the ground', () => {
    const off = ramScene(RANK.ramming - 1, 'karachun', 'tur');
    expect(off.tactics.has('ram')).toBe(false);
    expect(off.enemyFell).toBe(0);
  });
});

describe('buffs nearby', () => {
  function dropScene(rank: number, id: string, x: number, hp = 1) {
    const w = world(mapWith(60, 40));
    w.config.drops.intervalMs = 1e9;
    w.config.drops.eventIntervalMs = 1e9;
    enableDrops(w);
    const sys = createBotSystem(w);
    const me = tank(w, 10, 20, 0, TEAM_BLUE);
    me.hp = me.maxHp * hp;
    const b = addBot(sys, me, profile(rank));
    orderMoveTo(b, 10, 20); // stay put unless something is worth the detour
    const slot = w.drops.pool.find((p) => p.phase === DropPhase.Free)!;
    Object.assign(slot, { phase: DropPhase.Ground, type: Object.keys(w.config.drops.types).indexOf(id), id: 77, x, y: 20, z: groundHeight(w.map, x, 20), ms: 30_000 });
    run(w, sys, 30 * 10);
    return { me, taken: slot.phase === DropPhase.Free };
  }

  it('drives over to a buff box in reach', () => {
    const on = dropScene(RANK.buffs, 'power', 22);
    expect(on.taken).toBe(true);
    expect(on.me.buffMs[buffSlot('damage')]).toBeGreaterThan(0);
  });

  it('a medkit at low HP is fetched from twice as far', () => {
    expect(dropScene(RANK.buffs, 'medkit', 36, 0.3).taken).toBe(true);
    expect(dropScene(RANK.buffs, 'power', 36).taken).toBe(false); // a plain buff that far: no
  });

  it('crystal boxes are never sought', () => {
    expect(dropScene(RANK.buffs, 'crystal', 22).taken).toBe(false);
  });

  it('control: one rank below, the bot keeps its spot', () => {
    expect(dropScene(RANK.buffs - 1, 'power', 22).taken).toBe(false);
  });
});

describe('grouping', () => {
  function groupScene(rank: number) {
    const w = world(mapWith(80, 60));
    const sys = createBotSystem(w);
    const lead = tank(w, 10, 10, 0, TEAM_BLUE);
    const lb = addBot(sys, lead, profile(rank, 0.2));
    orderMoveTo(lb, 66, 48);
    const follower = tank(w, 66, 10, Math.PI, TEAM_BLUE);
    addBot(sys, follower, profile(rank, 0.2));
    let near = 0;
    let tooClose = 0;
    let n = 0;
    run(w, sys, 30 * 40, () => {
      if (w.tick < 30 * 15) return;
      const d = Math.hypot(lead.x - follower.x, lead.y - follower.y);
      n++;
      if (d < 20) near++;
      if (d < 4) tooClose++;
    });
    return { near: near / n, tooClose: tooClose / n };
  }

  it('a follower keeps near its leader, but not in a heap', () => {
    const on = groupScene(RANK.grouping);
    expect(on.near).toBeGreaterThan(0.7);
    expect(on.tooClose).toBeLessThan(0.05);
  });

  it('control: one rank below, it patrols on its own', () => {
    expect(groupScene(RANK.grouping - 1).near).toBeLessThan(0.5);
  });
});

describe('dodge', () => {
  /** A Дідько tank keeps firing at a bot that does not notice it (sight 1 m). */
  function dodgeScene(rank: number) {
    const w = world(mapWith(60, 40));
    const sys = createBotSystem(w);
    const me = tank(w, 15, 20, Math.PI / 2, TEAM_BLUE);
    me.maxHp = me.hp = 1e6;
    const b = addBot(sys, me, profile(rank, 0.5, (p) => (p.sightRange = 1)));
    orderMoveTo(b, 15, 20);
    const gunner = tank(w, 45, 20, Math.PI, TEAM_RED, 'kharakternyk', 'didky');
    let dodged = 0;
    run(w, sys, 30 * 8, () => {
      setInput(gunner, { ...createInput(), fire: true });
      if (b.dodgeMs > 0) dodged++;
    });
    return { lost: 1e6 - me.hp, dodged };
  }

  it('sidesteps slow shells coming at it and takes less damage', () => {
    const on = dodgeScene(RANK.dodge);
    const off = dodgeScene(RANK.dodge - 1);
    expect(on.dodged).toBeGreaterThan(0);
    expect(off.dodged).toBe(0);
    expect(on.lost).toBeLessThan(off.lost * 0.6);
  });
});

describe('cover', () => {
  // a wall block between the bot's side and the target
  const WALL = (m: MapData) => paint(m, 'walls', 28, 12, 30, 24, '#');

  function coverScene(rank: number, weaponId: string, hp = 1) {
    const w = world(mapWith(70, 40, WALL));
    const sys = createBotSystem(w);
    const me = tank(w, 22, 28, 0, TEAM_BLUE, 'kharakternyk', weaponId);
    me.maxHp = 1e6;
    me.hp = me.maxHp * hp;
    const b: BotBrain = addBot(sys, me, profile(rank, 0.4));
    const enemy = sitter(w, 48, 18);
    let hidden = 0;
    let n = 0;
    let hiddenCharges = 0;
    let charging = false;
    const tactics = new Set<string>();
    run(w, sys, 30 * 25, () => {
      if (!charging && me.chargeMs > 0 && !canSee(w, enemy, me)) hiddenCharges++;
      charging = me.chargeMs > 0;
      tactics.add(b.tactic);
      if (w.tick < 30 * 5) return;
      n++;
      if (!canSee(w, enemy, me)) hidden++;
    });
    return { hidden: hidden / n, damage: 1e7 - enemy.hp, hiddenCharges, tactics };
  }

  // hurt (40 % HP, above the retreat line of aggression 0.4): any discrete gun fights from cover
  const HURT = 0.4;

  it('hides behind the wall while reloading and peeks out to shoot', () => {
    const on = coverScene(RANK.cover, 'perun', HURT);
    expect(on.tactics.has('cover')).toBe(true);
    expect(on.tactics.has('peek')).toBe(true);
    expect(on.hidden).toBeGreaterThan(0.3);
    expect(on.damage).toBeGreaterThan(0);
  });

  it('control: one rank below, it fights in the open', () => {
    const off = coverScene(RANK.cover - 1, 'perun', HURT);
    expect(off.tactics.has('cover')).toBe(false);
    expect(off.hidden).toBeLessThan(0.15);
  });

  it('Вій charges in cover and comes out at the end of the charge (charge feature)', () => {
    const on = coverScene(RANK.charge, 'vii');
    expect(on.hiddenCharges).toBeGreaterThan(0);
    expect(on.damage).toBeGreaterThan(0);
    const off = coverScene(RANK.charge - 1, 'vii');
    expect(off.hiddenCharges).toBe(0);
  });
});

describe('flank and high ground', () => {
  function flankScene(rank: number, aggression: number) {
    const w = world(mapWith(90, 60));
    const sys = createBotSystem(w);
    const me = tank(w, 8, 30, 0, TEAM_BLUE);
    me.maxHp = me.hp = 1e6;
    const b = addBot(sys, me, profile(rank, aggression));
    const enemy = sitter(w, 80, 30);
    let side = 0;
    const tactics = new Set<string>();
    run(w, sys, 30 * 12, () => {
      // on the way in (circling at the fighting distance is not a flank)
      if (Math.hypot(enemy.x - me.x, enemy.y - me.y) > 36) side = Math.max(side, Math.abs(me.y - 30));
      tactics.add(b.tactic);
    });
    return { side, tactics };
  }

  it('an aggressive bot comes in from the flank instead of head-on', () => {
    const on = flankScene(RANK.flank, 0.9);
    expect(on.tactics.has('flank')).toBe(true);
    expect(on.side).toBeGreaterThan(12);
  });

  it('control: a cautious bot (not a flanker) and a bot one rank below go straight', () => {
    expect(flankScene(RANK.flank, 0.3).tactics.has('flank')).toBe(false);
    const off = flankScene(RANK.flank - 1, 0.9);
    expect(off.tactics.has('flank')).toBe(false);
    expect(off.side).toBeLessThan(8);
  });

  /** A plateau (level 1) north of an open field, a ramp up from the west. */
  const PLATEAU = (m: MapData) => {
    paint(m, 'terrain', 20, 1, 60, 14, '1');
    m.ramps.push({ x: 10, y: 6, w: 10, h: 5, dir: 'E', from: 0, to: 1 });
  };

  function highScene(rank: number) {
    const w = world(mapWith(80, 50, PLATEAU));
    const sys = createBotSystem(w);
    const me = tank(w, 12, 30, 0, TEAM_BLUE);
    me.maxHp = me.hp = 1e6;
    const b = addBot(sys, me, profile(rank, 0.2));
    sitter(w, 45, 36);
    let up = 0;
    const tactics = new Set<string>();
    run(w, sys, 30 * 25, () => {
      tactics.add(b.tactic);
      if (me.z > 1.5) up++;
    });
    return { up, tactics };
  }

  it('drives up the ramp onto the plateau to fight from above', () => {
    const on = highScene(RANK.flank);
    expect(on.tactics.has('high')).toBe(true);
    expect(on.up).toBeGreaterThan(30 * 3);
  });

  it('control: one rank below, it stays down', () => {
    expect(highScene(RANK.flank - 1).up).toBe(0);
  });
});
