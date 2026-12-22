import { describe, expect, it } from 'vitest';
import {
  addTank,
  createDefaultConfig,
  createInput,
  createWorld,
  EventType,
  parseMap,
  setInput,
  setLoadout,
  stepWorld,
  TEAM_DUMMY,
  TEAM_BLUE,
  TICK_RATE,
  type TankState,
  type World,
} from '../src';

// 10x6 cells of 4 m (40 x 24 m), open interior.
const OPEN = ['##########', '#........#', '#........#', '#........#', '#........#', '##########'];
// Same, with wall cells at (5,2) and (5,3) splitting the middle (x 20..24).
const SPLIT = ['##########', '#........#', '#....#...#', '#....#...#', '#........#', '##########'];

function setup(rows = OPEN, weaponId = 'kotyhoroshko') {
  const world = createWorld(createDefaultConfig(), parseMap(rows, 4));
  const shooter = addTank(world, { team: TEAM_BLUE, hullId: 'kharakternyk', weaponId, spawn: { x: 6, y: 12, angle: 0 } });
  return { world, shooter };
}

function dummyAt(world: World, x: number, y: number, team = TEAM_DUMMY): TankState {
  return addTank(world, { team, hullId: 'dummy', weaponId: 'kotyhoroshko', spawn: { x, y, angle: Math.PI } });
}

/** Runs `ticks` steps with the trigger held (or released); returns event types seen. */
function hold(world: World, tank: TankState, ticks: number, fire = true): number[] {
  const events: number[] = [];
  for (let i = 0; i < ticks; i++) {
    setInput(tank, { ...createInput(), fire });
    stepWorld(world);
    for (let k = 0; k < world.eventCount; k++) events.push(world.events[k]!.type);
  }
  return events;
}

describe('hulls', () => {
  it('light is faster than heavy, heavy has more HP', () => {
    const cfg = createDefaultConfig();
    expect(cfg.hulls.vovkulaka!.maxSpeed).toBeGreaterThan(cfg.hulls.kharakternyk!.maxSpeed);
    expect(cfg.hulls.kharakternyk!.maxSpeed).toBeGreaterThan(cfg.hulls.velet!.maxSpeed);
    expect(cfg.hulls.velet!.maxHp).toBeGreaterThan(cfg.hulls.vovkulaka!.maxHp);
  });

  it('setLoadout keeps the HP ratio and swaps radius', () => {
    const { world, shooter } = setup();
    shooter.hp = 100; // half of medium 200
    setLoadout(world, shooter, 'velet', 'karachun');
    expect(shooter.maxHp).toBe(300);
    expect(shooter.hp).toBe(150);
    expect(shooter.radius).toBe(world.config.hulls.velet!.radius);
    expect(shooter.energy).toBe(world.config.weapons.karachun!.energyMax);
  });
});

describe('kotyhoroshko', () => {
  it('has no splash: a dummy next to the target is untouched', () => {
    const { world, shooter } = setup();
    const a = dummyAt(world, 20, 12);
    const b = dummyAt(world, 20, 16.5);
    hold(world, shooter, 1);
    hold(world, shooter, TICK_RATE, false);
    expect(a.hp).toBe(a.maxHp - 30);
    expect(b.hp).toBe(b.maxHp);
  });
});

describe('perun', () => {
  it('splashes nearby tanks with falloff', () => {
    const { world, shooter } = setup(OPEN, 'perun');
    const a = dummyAt(world, 20, 12);
    const b = dummyAt(world, 20, 16.5);
    hold(world, shooter, 1);
    hold(world, shooter, TICK_RATE, false);
    expect(a.hp).toBe(a.maxHp - 40);
    expect(b.hp).toBeLessThan(b.maxHp);
    expect(b.hp).toBeGreaterThan(a.hp);
  });
});

describe('didky', () => {
  it('alternates barrels', () => {
    const { world, shooter } = setup(OPEN, 'didky');
    hold(world, shooter, 1);
    const y1 = world.projectiles.find((p) => p.active)!.y;
    hold(world, shooter, Math.ceil(0.28 * TICK_RATE) + 1);
    const ys = world.projectiles.filter((p) => p.active).map((p) => p.y);
    expect(ys.length).toBeGreaterThanOrEqual(2);
    expect(ys.some((y) => Math.abs(y - y1) > 0.3)).toBe(true);
  });
});

describe('vii', () => {
  it('fires only after the charge, cannot be cancelled, pierces with falloff', () => {
    const { world, shooter } = setup(OPEN, 'vii');
    const a = dummyAt(world, 16, 12);
    const b = dummyAt(world, 26, 12);
    const first = hold(world, shooter, 1);
    expect(first).toContain(EventType.Charge);
    expect(a.hp).toBe(a.maxHp);
    const rest = hold(world, shooter, Math.ceil(0.9 * TICK_RATE) + 1, false);
    expect(rest).toContain(EventType.Pierce);
    expect(a.hp).toBe(a.maxHp - 80);
    expect(b.hp).toBe(b.maxHp - 40);
  });

  it('is stopped by walls', () => {
    const { world, shooter } = setup(SPLIT, 'vii');
    const behind = dummyAt(world, 30, 12);
    hold(world, shooter, 1);
    hold(world, shooter, TICK_RATE * 2, false);
    expect(behind.hp).toBe(behind.maxHp);
  });
});

describe('karachun (cone)', () => {
  it('damages and slows enemies in the cone only', () => {
    const { world, shooter } = setup(OPEN, 'karachun');
    const front = dummyAt(world, 14, 13);
    const far = dummyAt(world, 34, 12);
    const side = dummyAt(world, 6, 20);
    hold(world, shooter, TICK_RATE); // 1 s
    expect(front.hp).toBeCloseTo(front.maxHp - 30, 0);
    expect(front.slowFactor).toBe(0.5);
    expect(far.hp).toBe(far.maxHp);
    expect(side.hp).toBe(side.maxHp);
  });

  it('cannot reach through walls', () => {
    const { world, shooter } = setup(SPLIT, 'karachun');
    shooter.x = shooter.prevX = 16;
    const t = dummyAt(world, 28, 12);
    hold(world, shooter, TICK_RATE);
    expect(t.hp).toBe(t.maxHp);
  });

  it('runs out of energy and must recover before firing again', () => {
    const { world, shooter } = setup(OPEN, 'karachun');
    hold(world, shooter, TICK_RATE * 5); // 100 / 25 = 4 s of fire
    expect(shooter.overheated).toBe(true);
    expect(shooter.firing).toBe(false);
    hold(world, shooter, TICK_RATE * 2, false); // regen 20/s -> 40 >= 25
    hold(world, shooter, 1);
    expect(shooter.firing).toBe(true);
  });
});

describe('zmii', () => {
  it('keeps burning after the flame stops, and the burn fades', () => {
    const { world, shooter } = setup(OPEN, 'zmii');
    const t = dummyAt(world, 14, 12);
    hold(world, shooter, TICK_RATE); // 1 s of flame
    expect(t.burnDps).toBeGreaterThan(10);
    expect(t.slowFactor).toBe(1);
    const hpAfterFlame = t.hp;
    hold(world, shooter, TICK_RATE, false);
    expect(t.hp).toBeLessThan(hpAfterFlame - 5);
    hold(world, shooter, TICK_RATE * 6, false);
    expect(t.burnDps).toBe(0);
    const settled = t.hp;
    hold(world, shooter, TICK_RATE, false);
    expect(t.hp).toBe(settled);
  });

  it('frost extinguishes fire', () => {
    const { world, shooter } = setup(OPEN, 'zmii');
    const t = dummyAt(world, 14, 12);
    hold(world, shooter, TICK_RATE);
    setLoadout(world, shooter, 'kharakternyk', 'karachun');
    hold(world, shooter, 2);
    expect(t.burnDps).toBe(0);
  });
});

describe('mavka (beam)', () => {
  it('damages enemies', () => {
    const { world, shooter } = setup(OPEN, 'mavka');
    const t = dummyAt(world, 14, 12);
    hold(world, shooter, TICK_RATE);
    expect(shooter.beamTargetId).toBe(t.id);
    expect(t.hp).toBeCloseTo(t.maxHp - 32, 0);
  });

  it('heals allies', () => {
    const { world, shooter } = setup(OPEN, 'mavka');
    const ally = dummyAt(world, 14, 12, TEAM_BLUE);
    ally.hp = 50;
    hold(world, shooter, TICK_RATE);
    expect(ally.hp).toBeCloseTo(90, 0);
  });

  it('ends at the wall when there is no target', () => {
    const { world, shooter } = setup(SPLIT, 'mavka');
    shooter.x = shooter.prevX = 14;
    hold(world, shooter, 2);
    expect(shooter.beamTargetId).toBe(-1);
    expect(shooter.beamEndX).toBeCloseTo(20, 1);
  });
});
