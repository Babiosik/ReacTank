import { describe, expect, it } from 'vitest';
import {
  addTank,
  createDefaultConfig,
  createInput,
  createRayHit,
  createWorld,
  EventType,
  parseMap,
  MAPS,
  loadMap,
  raycastGrid,
  setInput,
  stepWorld,
  TEAM_DUMMY,
  TEAM_BLUE,
  TICK_RATE,
  type World,
} from '../src';

// 6x6 cells of 4 m, open interior, one pillar at cell (3,2)
const SMALL = ['######', '#....#', '#..#.#', '#....#', '#....#', '######'];

function smallWorld(): World {
  return createWorld(createDefaultConfig(), parseMap(SMALL, 4));
}

function eventsOf(world: World, type: number) {
  return world.events.slice(0, world.eventCount).filter((e) => e.type === type);
}

describe('map', () => {
  it('parses the arena', () => {
    const map = loadMap(MAPS.arena!);
    expect(map.width).toBe(24);
    expect(map.height).toBe(24);
    expect(map.zones[0].length).toBeGreaterThan(0);
    expect(map.zones[1].length).toBeGreaterThan(0);
    expect(map.targetSpawns.length).toBeGreaterThan(1);
  });

  it('rejects ragged rows', () => {
    expect(() => parseMap(['###', '##'], 4)).toThrow();
  });
});

describe('raycast', () => {
  it('hits a wall face with the right distance and normal', () => {
    const map = parseMap(SMALL, 4);
    const hit = createRayHit();
    // From (6, 10) heading +x: pillar cell (3,2) starts at x=12
    expect(raycastGrid(map, 6, 10, 1, 0, 100, hit)).toBe(true);
    expect(hit.dist).toBeCloseTo(6);
    expect(hit.nx).toBe(-1);
    expect(hit.ny).toBe(0);
  });

  it('respects maxDist', () => {
    const map = parseMap(SMALL, 4);
    expect(raycastGrid(map, 6, 10, 1, 0, 5, createRayHit())).toBe(false);
  });
});

describe('tank movement', () => {
  it('accelerates forward along its heading', () => {
    const world = smallWorld();
    const tank = addTank(world, { team: 0, hullId: 'kharakternyk', weaponId: 'kotyhoroshko', spawn: { x: 6, y: 18, angle: 0 } });
    setInput(tank, { ...createInput(), throttle: 1 });
    for (let i = 0; i < 15; i++) stepWorld(world);
    expect(tank.x).toBeGreaterThan(6.5);
    expect(tank.y).toBeCloseTo(18);
    expect(tank.speed).toBeGreaterThan(0);
  });

  it('never penetrates walls', () => {
    const world = smallWorld();
    const tank = addTank(world, { team: 0, hullId: 'kharakternyk', weaponId: 'kotyhoroshko', spawn: { x: 10, y: 18, angle: Math.PI / 2 } });
    setInput(tank, { ...createInput(), throttle: 1 });
    for (let i = 0; i < TICK_RATE * 3; i++) stepWorld(world);
    // Bottom wall row starts at y = 20
    expect(tank.y).toBeLessThanOrEqual(20 - tank.radius + 1e-6);
    expect(Math.abs(tank.speed)).toBeLessThan(0.5);
  });

  it('rotates the turret and re-centers it', () => {
    const world = smallWorld();
    const tank = addTank(world, { team: 0, hullId: 'kharakternyk', weaponId: 'kotyhoroshko', spawn: { x: 10, y: 14, angle: 0 } });
    setInput(tank, { ...createInput(), turret: 1 });
    for (let i = 0; i < 10; i++) stepWorld(world);
    expect(tank.turretAngle).toBeGreaterThan(0.3);
    setInput(tank, { ...createInput(), centerTurret: true });
    stepWorld(world);
    setInput(tank, createInput());
    for (let i = 0; i < TICK_RATE; i++) stepWorld(world);
    expect(tank.turretAngle).toBe(0);
  });
});

describe('shooting', () => {
  it('fires a projectile that damages and eventually kills a dummy, which respawns', () => {
    const world = smallWorld();
    const shooter = addTank(world, { team: TEAM_BLUE, hullId: 'kharakternyk', weaponId: 'kotyhoroshko', spawn: { x: 6, y: 18, angle: 0 } });
    const dummy = addTank(world, { team: TEAM_DUMMY, hullId: 'dummy', weaponId: 'kotyhoroshko', spawn: { x: 16, y: 18, angle: Math.PI } });

    setInput(shooter, { ...createInput(), fire: true });
    stepWorld(world);
    expect(eventsOf(world, EventType.Fire)).toHaveLength(1);
    // 500 m/s: the shell may already have hit the dummy 10 m away within the firing tick.
    expect(world.projectiles.filter((p) => p.active).length + eventsOf(world, EventType.Hit).length).toBe(1);

    let kills = 0;
    for (let i = 0; i < TICK_RATE * 10 && kills === 0; i++) {
      stepWorld(world);
      kills += eventsOf(world, EventType.Kill).length;
    }
    expect(kills).toBe(1);
    expect(dummy.alive).toBe(false);

    setInput(shooter, createInput());
    let respawned = false;
    for (let i = 0; i < TICK_RATE * 4 && !respawned; i++) {
      stepWorld(world);
      respawned = eventsOf(world, EventType.Respawn).length > 0;
    }
    expect(respawned).toBe(true);
    expect(dummy.hp).toBe(dummy.maxHp);
  });

  it('point-blank shots into a wall explode instead of tunnelling', () => {
    const world = smallWorld();
    // Facing the pillar (x=12) from 2 m away; the muzzle is 2.5 m.
    const tank = addTank(world, { team: 0, hullId: 'kharakternyk', weaponId: 'kotyhoroshko', spawn: { x: 9.9, y: 10, angle: 0 } });
    setInput(tank, { ...createInput(), fire: true });
    stepWorld(world);
    expect(world.projectiles.some((p) => p.active)).toBe(false);
    expect(eventsOf(world, EventType.Explode)).toHaveLength(1);
  });

  it('bounces off walls when configured with bounces', () => {
    const config = createDefaultConfig();
    config.weapons.kotyhoroshko!.bounces = 2;
    const world = createWorld(config, parseMap(SMALL, 4));
    const tank = addTank(world, { team: 0, hullId: 'kharakternyk', weaponId: 'kotyhoroshko', spawn: { x: 6, y: 18, angle: 0 } });
    setInput(tank, { ...createInput(), fire: true });
    stepWorld(world);
    setInput(tank, createInput());
    let bounces = 0;
    for (let i = 0; i < TICK_RATE; i++) {
      stepWorld(world);
      bounces += eventsOf(world, EventType.Bounce).length;
    }
    expect(bounces).toBeGreaterThanOrEqual(1);
  });

  it('is deterministic', () => {
    const run = () => {
      const world = createWorld(createDefaultConfig(), loadMap(MAPS.arena!));
      const t = addTank(world, { team: 0, hullId: 'kharakternyk', weaponId: 'kotyhoroshko', spawn: world.map.zones[0][0]! });
      for (const s of world.map.targetSpawns) addTank(world, { team: TEAM_DUMMY, hullId: 'dummy', weaponId: 'kotyhoroshko', spawn: s });
      for (let i = 0; i < 300; i++) {
        setInput(t, { throttle: i % 90 < 60 ? 1 : -1, steer: i % 50 < 20 ? 1 : 0, turret: i % 70 < 10 ? -1 : 0, centerTurret: false, fire: i % 7 === 0, aimTurret: i % 200 > 150, aimAngle: i * 0.07 });
        stepWorld(world);
      }
      return world.tanks.map((k) => [k.x, k.y, k.angle, k.hp]);
    };
    expect(run()).toEqual(run());
  });
});
