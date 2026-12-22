import { describe, expect, it } from 'vitest';
import {
  addBot,
  addTank,
  barrelPose,
  createBarrelPose,
  createBotSystem,
  createDefaultConfig,
  createInput,
  createWorld,
  EventType,
  HullConfigSchema,
  orderMoveTo,
  parseMap,
  PLAYABLE_HULLS,
  setInput,
  stepWorld,
  TEAM_BLUE,
  TEAM_DUMMY,
  TICK_RATE,
  updateBots,
  type TankState,
  type World,
} from '../src';
import { botProfile } from './bot-helpers';

const config = createDefaultConfig();
/** Light -> heavy line (Отаман is off the line: high, narrower than Тур). */
const LINE = ['pereleshnyk', 'vovkulaka', 'kharakternyk', 'chumak', 'velet', 'tur'] as const;
const OPEN = ['##########', '#........#', '#........#', '#........#', '#........#', '##########'];

describe('hulls (stage 10b)', () => {
  it('seven playable hulls, valid by the Zod schema, each with M1..M3, all open by rank 12', () => {
    expect([...PLAYABLE_HULLS].sort()).toEqual([...LINE, 'otaman'].sort());
    for (const id of PLAYABLE_HULLS) {
      const h = config.hulls[id]!;
      expect(HullConfigSchema.safeParse(h).success, id).toBe(true);
      expect(h.mods, id).toHaveLength(3);
      expect(h.rankRequired, id).toBeLessThanOrEqual(12);
    }
    expect(config.hulls.kharakternyk!.rankRequired).toBe(1);
    expect(config.hulls.kharakternyk!.price).toBe(0);
  });

  it('the line is monotone: HP, size and mass grow, speed / turn / acceleration drop', () => {
    const hs = LINE.map((id) => config.hulls[id]!);
    for (let i = 1; i < hs.length; i++) {
      const [a, b] = [hs[i - 1]!, hs[i]!];
      const why = `${a.id} -> ${b.id}`;
      expect(b.maxHp, why).toBeGreaterThan(a.maxHp);
      expect(b.maxSpeed, why).toBeLessThan(a.maxSpeed);
      expect(b.turnRate, why).toBeLessThan(a.turnRate);
      expect(b.accel, why).toBeLessThan(a.accel);
      expect(b.brake, why).toBeLessThan(a.brake);
      expect(b.length, why).toBeGreaterThan(a.length);
      expect(b.width, why).toBeGreaterThan(a.width);
      expect(b.mass!, why).toBeGreaterThan(a.mass!);
      expect(b.suspensionStiffness!, why).toBeLessThan(a.suspensionStiffness!);
    }
  });

  it('Отаман: the tallest hull, narrower than Тур, turret mounted far back and high', () => {
    const o = config.hulls.otaman!;
    for (const id of LINE) {
      expect(o.height).toBeGreaterThan(config.hulls[id]!.height);
      expect(o.turretMountHeight).toBeGreaterThan(config.hulls[id]!.turretMountHeight);
    }
    expect(o.width).toBeLessThan(config.hulls.tur!.width);
    expect(o.turretMountX).toBeLessThan(-0.8);
    for (const id of LINE) expect(Math.abs(config.hulls[id]!.turretMountX), id).toBeLessThan(0.3);
  });
});

function world(rows = OPEN, seed = 1): World {
  return createWorld(createDefaultConfig(), parseMap(rows, 4), seed);
}

function fireEvent(w: World, t: TankState, ticks = 3) {
  for (let i = 0; i < ticks; i++) {
    setInput(t, { ...createInput(), fire: true });
    stepWorld(w);
    for (let k = 0; k < w.eventCount; k++) {
      const e = w.events[k]!;
      if (e.type === EventType.Fire && e.sourceId === t.id) return e;
    }
  }
  return null;
}

describe('turret mount: muzzle and line of fire', () => {
  for (const id of PLAYABLE_HULLS) {
    it(`${id}: the muzzle flash is at mount + muzzleLength along the turret (the model's barrel end)`, () => {
      const w = world();
      const h = w.config.hulls[id]!;
      const t = addTank(w, { team: TEAM_BLUE, hullId: id, weaponId: 'kotyhoroshko', spawn: { x: 16, y: 12, angle: 0.4 } });
      t.turretAngle = 0.9;
      t.prevTurretAngle = 0.9;
      const pose = barrelPose(t, createBarrelPose());
      expect(pose.ox).toBeCloseTo(t.x + Math.cos(t.angle) * h.turretMountX, 5);
      expect(pose.oy).toBeCloseTo(t.y + Math.sin(t.angle) * h.turretMountX, 5);
      expect(pose.oz - t.z).toBeCloseTo(h.turretMountHeight + 0.25, 5);
      const e = fireEvent(w, t)!;
      expect(e).not.toBeNull();
      const m = w.config.weapons.kotyhoroshko!.muzzleLength;
      const a = t.angle + t.turretAngle;
      expect(e.x).toBeCloseTo(t.x + Math.cos(t.angle) * h.turretMountX + Math.cos(a) * m, 1);
      expect(e.y).toBeCloseTo(t.y + Math.sin(t.angle) * h.turretMountX + Math.sin(a) * m, 1);
    });
  }

  it('the pivot follows the hull on a slope (mount offset along the tilted forward axis)', () => {
    const w = world();
    const t = addTank(w, { team: TEAM_BLUE, hullId: 'otaman', weaponId: 'kotyhoroshko', spawn: { x: 16, y: 12, angle: 0 } });
    t.tiltPitch = 0.2; // nose up
    const pose = barrelPose(t, createBarrelPose());
    const m = t.mountOffset;
    // pivot behind the center: lower than on level ground by |m| sin(pitch), and less far back
    expect(pose.ox).toBeCloseTo(t.x + m * Math.cos(0.2) - t.muzzleHeight * Math.sin(0.2), 5);
    expect(pose.oz).toBeCloseTo(t.z + m * Math.sin(0.2) + t.muzzleHeight * Math.cos(0.2), 5);
  });

  it('Отаман with a side turret shoots past a wall corner from its real (rear) mount point', () => {
    // wall cell at x 20..24, y 16..20; tank center x 21 (in line with the wall), pivot at x 19.9 (clear of it)
    const rows = ['##########', '#........#', '#........#', '#........#', '#....#...#', '#........#', '#........#', '#........#', '##########'];
    const w = world(rows);
    const o = addTank(w, { team: TEAM_BLUE, hullId: 'otaman', weaponId: 'vii', spawn: { x: 21, y: 9, angle: 0 } });
    o.turretAngle = o.prevTurretAngle = Math.PI / 2; // +y
    const pivotX = 21 + w.config.hulls.otaman!.turretMountX;
    expect(pivotX).toBeLessThan(20);
    const target = addTank(w, { team: TEAM_DUMMY, hullId: 'dummy', weaponId: 'kotyhoroshko', spawn: { x: pivotX, y: 27, angle: 0 } });
    const hp = target.hp;
    for (let i = 0; i < 3 * TICK_RATE && target.hp === hp; i++) {
      setInput(o, { ...createInput(), fire: true });
      o.turretAngle = Math.PI / 2;
      stepWorld(w);
    }
    expect(target.hp).toBeLessThan(hp);

    // the same shot from the hull center would hit the wall: move the mount to the center and retry
    const w2 = world(rows);
    w2.config.hulls.otaman!.turretMountX = 0;
    const o2 = addTank(w2, { team: TEAM_BLUE, hullId: 'otaman', weaponId: 'vii', spawn: { x: 21, y: 9, angle: 0 } });
    o2.turretAngle = o2.prevTurretAngle = Math.PI / 2;
    const t2 = addTank(w2, { team: TEAM_DUMMY, hullId: 'dummy', weaponId: 'kotyhoroshko', spawn: { x: 21, y: 27, angle: 0 } });
    for (let i = 0; i < 3 * TICK_RATE; i++) {
      setInput(o2, { ...createInput(), fire: true });
      o2.turretAngle = Math.PI / 2;
      stepWorld(w2);
    }
    expect(t2.hp).toBe(t2.maxHp);
  });
});

// Maze: snake right, down, left, down, right (corridors 2 cells = 8 m wide).
const MAZE = [
  '##############',
  '#............#',
  '#............#',
  '##########...#',
  '#............#',
  '#............#',
  '#...##########',
  '#............#',
  '#............#',
  '##############',
];

describe('bots on every hull', () => {
  for (const id of PLAYABLE_HULLS) {
    it(`${id}: a bot drives through the maze to a point`, () => {
      const w = createWorld(createDefaultConfig(), parseMap(MAZE, 4), 7);
      const sys = createBotSystem(w);
      const t = addTank(w, { team: TEAM_BLUE, hullId: id, weaponId: 'kotyhoroshko', spawn: { x: 6, y: 6, angle: 0 } });
      const bot = addBot(sys, t, botProfile(createDefaultConfig(), 'hard'));
      orderMoveTo(bot, 50, 32);
      const limit = 60 * TICK_RATE;
      let ticks = 0;
      while (ticks < limit && Math.hypot(t.x - 50, t.y - 32) >= 2.5) {
        updateBots(sys, w);
        stepWorld(w);
        ticks++;
      }
      expect(ticks, `${id} did not arrive`).toBeLessThan(limit);
    });
  }
});
