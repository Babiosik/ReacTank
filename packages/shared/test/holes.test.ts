import { describe, expect, it } from 'vitest';
import {
  addBot,
  addTank,
  blankMap,
  buildDropSpots,
  CELL_HOLE,
  CELL_WALL,
  createBotSystem,
  createDefaultConfig,
  createInput,
  createNavGrid,
  createRayHit,
  createWorld,
  damageTank,
  designHouse,
  EventType,
  FALL_MARGIN,
  FALL_WEAPON,
  findPath,
  HULLS,
  impulseHit,
  isVoidCell,
  loadMap,
  mapDataOrThrow,
  raycastTerrain,
  setInput,
  stepWorld,
  TEAM_BLUE,
  TEAM_RED,
  updateBots,
  upgradeMapData,
  WALL_CLIFF,
  WALL_HOUSE,
  type MapData,
  type TankState,
  type World,
} from '../src';
import { botProfile } from './bot-helpers';

const SIZE = 40;

function paint(m: MapData, x0: number, y0: number, x1: number, y1: number, ch: string): void {
  for (let y = y0; y <= y1; y++) {
    const row = [...m.walls[y]!];
    for (let x = x0; x <= x1; x++) row[x] = ch;
    m.walls[y] = row.join('');
  }
}

function mapWith(edit: (m: MapData) => void): MapData {
  const m = blankMap({ id: 't', name: 't', width: SIZE, height: SIZE, cellSize: 1 });
  edit(m);
  return mapDataOrThrow(m, HULLS);
}

function world(m: MapData): World {
  return createWorld(createDefaultConfig(), loadMap(m), 7);
}

function tankAt(w: World, x: number, y: number, angle = 0, team = TEAM_BLUE): TankState {
  return addTank(w, { team, hullId: 'vovkulaka', weaponId: 'kotyhoroshko', spawn: { x, y, angle } });
}

/** Drives `t` forward for `ticks`; returns the Kill events of `t`. */
function drive(w: World, t: TankState, ticks: number, throttle = 1): { sourceId: number; weaponId: string }[] {
  const kills: { sourceId: number; weaponId: string }[] = [];
  for (let i = 0; i < ticks; i++) {
    setInput(t, { ...createInput(), throttle });
    stepWorld(w);
    for (let k = 0; k < w.eventCount; k++) {
      const e = w.events[k]!;
      if (e.type === EventType.Kill && e.tankId === t.id) kills.push({ sourceId: e.sourceId, weaponId: e.weaponId });
    }
    if (!t.alive) break;
  }
  return kills;
}

const HOLE = (m: MapData) => paint(m, 24, 12, 30, 27, 'o');

describe('holes and falls', () => {
  it('a hole is a no-ground cell: a tank driving in falls below killZ and destroys itself (no credit)', () => {
    const m = mapWith(HOLE);
    const w = world(m);
    expect(w.map.cells[20 * SIZE + 26]).toBe(CELL_HOLE);
    expect(w.map.killZ).toBe(-FALL_MARGIN);
    const t = tankAt(w, 18.5, 20.5);
    const kills = drive(w, t, 300);
    expect(t.alive).toBe(false);
    expect(kills).toEqual([{ sourceId: t.id, weaponId: FALL_WEAPON }]);
  });

  it('a fall right after an enemy hit / push is credited to that enemy; after the window it is a self-kill', () => {
    for (const [how, waitMs, credited] of [
      ['damage', 0, true],
      ['push', 0, true],
      ['damage', 3500, false],
    ] as const) {
      const w = world(mapWith(HOLE));
      const t = tankAt(w, 18.5, 20.5);
      const enemy = tankAt(w, 10.5, 34.5, 0, TEAM_RED);
      t.protectMs = 0;
      if (how === 'damage') damageTank(w, t, 10, enemy.id, 'kotyhoroshko');
      else impulseHit(w, t, enemy.id, enemy.team, { ...w.config.weapons.kotyhoroshko!, impulse: 1 }, 1, 0, 1);
      drive(w, t, Math.round(waitMs / 33.4), 0);
      const kills = drive(w, t, 300);
      expect(kills, `${how} ${waitMs}`).toEqual([{ sourceId: credited ? enemy.id : t.id, weaponId: FALL_WEAPON }]);
    }
  });

  it('killZ can be set per map', () => {
    const w = world(mapWith((m) => (HOLE(m), (m.killZ = -20))));
    expect(w.map.killZ).toBe(-20);
    expect(w.map.voidZ).toBeLessThan(-20);
  });

  it('open edges: driving off the map is a fall; with cliffs the edge stops the tank', () => {
    const open = world(mapWith((m) => ((m.openEdges = true), (m.walls = m.walls.map((r) => r.replace(/\^/g, '.'))))));
    expect(isVoidCell(open.map, -1, 5)).toBe(true);
    const a = tankAt(open, 33.5, 20.5);
    expect(drive(open, a, 400)).toEqual([{ sourceId: a.id, weaponId: FALL_WEAPON }]);

    const closed = world(mapWith(() => {}));
    const b = tankAt(closed, 33.5, 20.5);
    expect(drive(closed, b, 400)).toEqual([]);
    expect(b.alive).toBe(true);
    expect(b.x).toBeLessThan(SIZE - 1);
  });

  it('terrain-hugging shells (Блуд, not aimed at anyone) fly across a hole instead of dropping into it', () => {
    const w = world(mapWith(HOLE));
    const shooter = addTank(w, { team: TEAM_BLUE, hullId: 'vovkulaka', weaponId: 'blud', spawn: { x: 18.5, y: 20.5, angle: 0 } });
    shooter.protectMs = 0;
    let minZ = Infinity;
    let maxX = 0;
    for (let i = 0; i < 40; i++) {
      setInput(shooter, { ...createInput(), fire: i === 0 });
      stepWorld(w);
      for (const p of w.projectiles) {
        if (!p.active || p.hug <= 0) continue;
        minZ = Math.min(minZ, p.z);
        maxX = Math.max(maxX, p.x);
      }
    }
    expect(maxX).toBeGreaterThan(31);
    expect(minZ).toBeGreaterThan(0);
  });
});

describe('cliffs', () => {
  it('cliff cells of any shape stop tanks and shots like walls, 8 m above their ground', () => {
    // An L-shaped cliff wall inside the map.
    const m = mapWith((mm) => {
      paint(mm, 22, 5, 23, 34, '^');
      paint(mm, 22, 33, 36, 34, '^');
    });
    const w = world(m);
    const i = 20 * SIZE + 22;
    expect(w.map.cells[i]).toBe(CELL_WALL);
    expect(w.map.wallKind[i]).toBe(WALL_CLIFF);
    expect(w.map.heights[i]).toBe(m.cliffHeight);
    const t = tankAt(w, 16.5, 20.5);
    drive(w, t, 200);
    expect(t.x).toBeLessThan(22);
    const hit = createRayHit();
    expect(raycastTerrain(w.map, 16.5, 20.5, 6, 1, 0, 0, 30, hit)).toBe(true);
    expect(hit.x).toBeCloseTo(22, 5);
  });
});

describe('bots and drops near holes', () => {
  it('paths go around a hole; no nav cell inside it is passable', () => {
    const w = world(mapWith((m) => paint(m, 15, 3, 24, 30, 'o')));
    const nav = createNavGrid(w.map);
    for (let i = 0; i < nav.width * nav.height; i++) {
      const x = ((i % nav.width) + 0.5) * nav.cellSize;
      const y = (Math.floor(i / nav.width) + 0.5) * nav.cellSize;
      if (isVoidCell(w.map, Math.floor(x), Math.floor(y))) expect(nav.clearance[i]).toBe(0);
    }
    const out = new Float32Array(256);
    const n = findPath(nav, 8, 15, 32, 15, 1.4, out);
    expect(n).toBeGreaterThan(0);
    for (let k = 0; k < n; k++) expect(isVoidCell(w.map, Math.floor(out[k * 2]!), Math.floor(out[k * 2 + 1]!))).toBe(false);
  });

  it('bots fighting across a map with holes never fall in', () => {
    const w = world(mapWith((m) => (paint(m, 17, 8, 22, 16, 'o'), paint(m, 17, 23, 22, 31, 'o'))));
    const sys = createBotSystem(w);
    for (let k = 0; k < 3; k++) {
      addBot(sys, tankAt(w, 5.5, 14.5 + k * 4, 0, TEAM_BLUE), botProfile(w.config, 'normal'));
      addBot(sys, tankAt(w, 34.5, 14.5 + k * 4, Math.PI, TEAM_RED), botProfile(w.config, 'normal'));
    }
    let falls = 0;
    for (let i = 0; i < 30 * 40; i++) {
      updateBots(sys, w);
      stepWorld(w);
      for (let k = 0; k < w.eventCount; k++) {
        const e = w.events[k]!;
        if (e.type === EventType.Kill && e.weaponId === FALL_WEAPON) falls++;
      }
    }
    expect(falls).toBe(0);
  });

  it('drop spots are never in a hole or within one cell of it', () => {
    const map = loadMap(mapWith((m) => paint(m, 15, 10, 24, 28, 'o')));
    const spots = buildDropSpots(map, 1.5);
    expect(spots.length).toBeGreaterThan(0);
    for (let k = 0; k < spots.length; k += 2) {
      const cx = Math.floor(spots[k]!);
      const cy = Math.floor(spots[k + 1]!);
      for (let y = cy - 1; y <= cy + 1; y++) for (let x = cx - 1; x <= cx + 1; x++) expect(isVoidCell(map, x, y)).toBe(false);
    }
  });
});

describe('procedural houses', () => {
  it('the design is deterministic per seed; other seeds look different', () => {
    expect(designHouse('hata', 42, 8, 6)).toEqual(designHouse('hata', 42, 8, 6));
    const looks = new Set<string>();
    for (let s = 0; s < 12; s++) {
      const d = designHouse('house2', s * 7919, 10, 8);
      looks.add(JSON.stringify([d.roof, d.wallColor, d.roofColor, d.openings.length, !!d.porch, !!d.chimney, d.rise.toFixed(2)]));
    }
    expect(looks.size).toBeGreaterThan(6);
    expect(designHouse('house2', 1, 10, 8).floors).toBe(2);
  });

  it('collision = the whole footprint, solid up to the design top', () => {
    const m = mapWith((mm) => mm.houses.push({ x: 15, y: 15, w: 7, h: 5, style: 'barn', seed: 99 }));
    const map = loadMap(m);
    const top = designHouse('barn', 99, 7, 5).top;
    for (let y = 14; y <= 20; y++) {
      for (let x = 14; x <= 22; x++) {
        const inside = x >= 15 && x < 22 && y >= 15 && y < 20;
        const i = y * SIZE + x;
        expect(map.wallKind[i] === WALL_HOUSE, `${x},${y}`).toBe(inside);
        if (inside) expect(map.heights[i]).toBeCloseTo(top, 5);
      }
    }
    expect(map.houses).toEqual([{ x0: 15, y0: 15, x1: 22, y1: 20, style: 'barn', seed: 99, base: 0 }]);
  });
});

describe('format 1 → 2 upgrade', () => {
  it('outer ring walls become cliffs, inner walls stay, catalog houses become procedural houses', () => {
    const v2 = blankMap({ id: 'old', name: 'Old', width: 20, height: 20, cellSize: 1 });
    const v1: Record<string, unknown> = { ...v2, format: 1 };
    delete v1.cliffHeight;
    delete v1.openEdges;
    delete v1.killZ;
    delete v1.houses;
    v1.walls = v2.walls.map((r, y) => r.replace(/\^/g, '#').replace(/^(.{10})\./, y === 5 ? '$1#' : '$1.'));
    v1.objects = [
      { type: 'house', x: 10, y: 12, rot: 0 },
      { type: 'crate', x: 4.5, y: 4.5, rot: 0 },
    ];
    const r = mapDataOrThrow(upgradeMapData(v1), HULLS);
    expect(r.format).toBe(2);
    expect(r.walls[0]).toBe('^'.repeat(20));
    expect(r.walls[5]![0]).toBe('^');
    expect(r.walls[5]![10]).toBe('#');
    expect(r.objects).toEqual([{ type: 'crate', x: 4.5, y: 4.5, rot: 0 }]);
    expect(r.houses).toEqual([{ x: 6, y: 8, w: 8, h: 8, style: 'hata', seed: expect.any(Number) }]);
    expect([r.cliffHeight, r.openEdges, r.killZ]).toEqual([8, false, null]);
    // A current map passes through untouched.
    expect(upgradeMapData(r)).toBe(r);
  });
});
