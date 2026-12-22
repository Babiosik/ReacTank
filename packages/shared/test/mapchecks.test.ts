import { describe, expect, it } from 'vitest';
import { blankMap, BUILTIN_MAPS, checkMap, HULLS, mapErrors, type MapData, type MapIssueCode } from '../src';

/**
 * Stage 13b map checks: every check fires on a deliberately broken map and
 * stays quiet on a correct one.
 */

const setCell = (rows: string[], x: number, y: number, ch: string) => {
  rows[y] = rows[y]!.slice(0, x) + ch + rows[y]!.slice(x + 1);
};
const rect = (rows: string[], x0: number, y0: number, x1: number, y1: number, ch: string) => {
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) setCell(rows, x, y, ch);
};

/**
 * 40×30 cells of 2 m: outer walls, wide spawn zones on the west / east, a
 * plateau (level 1) in the middle with a ramp on each side. Mirror-symmetric.
 */
function goodMap(): MapData {
  const m = blankMap({ id: 'checks', name: 'Checks', width: 40, height: 30, cellSize: 2 });
  m.zones = Array.from({ length: 30 }, () => '.'.repeat(40));
  rect(m.zones, 3, 7, 7, 22, '1');
  rect(m.zones, 32, 7, 36, 22, '2');
  rect(m.terrain, 16, 11, 23, 18, '1');
  m.ramps = [
    { x: 12, y: 13, w: 4, h: 4, dir: 'E', from: 0, to: 1 },
    { x: 24, y: 13, w: 4, h: 4, dir: 'W', from: 0, to: 1 },
  ];
  return m;
}

const codes = (m: MapData) => checkMap(m, HULLS).map((i) => `${i.level}:${i.code}`);
const has = (m: MapData, level: 'error' | 'warning', code: MapIssueCode) => codes(m).includes(`${level}:${code}`);

describe('map checks', () => {
  it('a correct map has no errors or warnings', () => {
    expect(codes(goodMap())).toEqual([]);
  });

  it('the built-in battle map has no errors', () => {
    expect(mapErrors(checkMap(BUILTIN_MAPS.sandbox!, HULLS))).toEqual([]);
  });

  it('open edge: a gap in the outer wall', () => {
    const m = goodMap();
    setCell(m.walls, 10, 0, '.');
    const issue = checkMap(m, HULLS).find((i) => i.code === 'open-edge');
    expect(issue?.level).toBe('error');
    expect(issue?.cells).toEqual([10]);
  });

  it("ramp ends: a ramp that doesn't reach its top level", () => {
    const m = goodMap();
    m.ramps.push({ x: 18, y: 24, w: 4, h: 2, dir: 'E', from: 0, to: 1 });
    const issue = checkMap(m, HULLS).find((i) => i.code === 'ramp-ends');
    expect(issue?.level).toBe('error');
    expect(issue?.cells).toContain(24 * 40 + 18);
    expect(has(goodMap(), 'error', 'ramp-ends')).toBe(false);
  });

  it('steep ramp: one cell long up a plateau', () => {
    const m = goodMap();
    m.ramps[0] = { x: 15, y: 13, w: 1, h: 4, dir: 'E', from: 0, to: 1 };
    expect(has(m, 'error', 'ramp-steep')).toBe(true);
    expect(has(m, 'error', 'ramp-ends')).toBe(false);
  });

  it('spawn room: a zone too small for 5 tanks', () => {
    const m = goodMap();
    rect(m.zones, 3, 7, 7, 22, '.');
    rect(m.zones, 3, 7, 5, 12, '1');
    const issue = checkMap(m, HULLS).find((i) => i.code === 'spawn-room');
    expect(issue?.level).toBe('error');
    expect(issue?.message).toContain('blue');
  });

  it('spawn room is only a warning on a practice map', () => {
    const m = goodMap();
    m.battle = false;
    rect(m.zones, 3, 7, 7, 22, '.');
    rect(m.zones, 3, 7, 5, 12, '1');
    expect(has(m, 'warning', 'spawn-room')).toBe(true);
    expect(mapErrors(checkMap(m, HULLS))).toEqual([]);
  });

  it('object in a spawn zone', () => {
    const m = goodMap();
    m.objects.push({ type: 'crate', x: 5.5, y: 10.5, rot: 0 });
    const issue = checkMap(m, HULLS).find((i) => i.code === 'object-in-zone');
    expect(issue?.level).toBe('error');
    expect(issue?.cells).toEqual([10 * 40 + 5]);
  });

  it('unreachable: a yard closed by walls is an error', () => {
    const m = goodMap();
    rect(m.walls, 17, 2, 23, 8, '#');
    rect(m.walls, 18, 3, 22, 7, '.');
    const issue = checkMap(m, HULLS).find((i) => i.code === 'unreachable');
    expect(issue?.level).toBe('error');
    expect(issue?.cells).toContain(5 * 40 + 20);
  });

  it('unreachable: a raised block with no ramp is only a warning (cover)', () => {
    const m = goodMap();
    rect(m.terrain, 16, 22, 23, 27, '1');
    const issue = checkMap(m, HULLS).find((i) => i.code === 'unreachable');
    expect(issue?.level).toBe('warning');
    expect(mapErrors(checkMap(m, HULLS))).toEqual([]);
  });

  it('unfair: one team spawns much closer to the center and the ramps', () => {
    const m = goodMap();
    rect(m.zones, 3, 7, 7, 22, '.');
    rect(m.zones, 7, 7, 11, 22, '1');
    expect(has(m, 'warning', 'unfair')).toBe(true);
  });

  it('narrow: a pass where only small hulls fit', () => {
    const m = goodMap();
    // 1.5 m cells: a walled room in the top middle with a 4.5 m door — Перелесник passes, Тур doesn't.
    m.cellSize = 1.5;
    m.ramps = [];
    m.terrain = blankMap({ id: 'x', name: 'x', width: 40, height: 30 }).terrain;
    rect(m.walls, 15, 1, 24, 8, '#');
    rect(m.walls, 16, 1, 23, 7, '.');
    rect(m.walls, 19, 8, 21, 8, '.');
    const issue = checkMap(m, HULLS).find((i) => i.code === 'narrow');
    expect(issue?.level).toBe('warning');
    expect(issue?.cells).toContain(4 * 40 + 20);
    m.walls = goodMap().walls;
    expect(has(m, 'warning', 'narrow')).toBe(false);
  });

  it('few drops: a field crowded with walls', () => {
    const m = goodMap();
    for (let y = 2; y < 28; y += 2) for (let x = 2; x < 38; x += 2) if (m.zones[y]![x] === '.') setCell(m.walls, x, y, '#');
    expect(has(m, 'warning', 'few-drops')).toBe(true);
  });

  // ---- stage 14: cliffs, holes, open edges

  it('a map with cliffs must be closed; «Без обмежувачів» (open edges) is only a warning', () => {
    const open = goodMap();
    open.openEdges = true;
    open.walls = open.walls.map((r) => r.replace(/\^/g, '.'));
    expect(codes(open)).toEqual(['warning:open-edge']);
    const gap = goodMap();
    setCell(gap.walls, 10, 29, '.');
    expect(checkMap(gap, HULLS).find((i) => i.code === 'open-edge')).toMatchObject({ level: 'error', cells: [29 * 40 + 10] });
    // a hole at the border is not a way out (it is a fall)
    const hole = goodMap();
    setCell(hole.walls, 10, 29, 'o');
    expect(has(hole, 'error', 'open-edge')).toBe(false);
  });

  it('a ramp up to a cliff is an error', () => {
    const m = goodMap();
    rect(m.walls, 16, 11, 23, 18, '^');
    expect(has(m, 'error', 'ramp-cliff')).toBe(true);
    expect(has(goodMap(), 'error', 'ramp-cliff')).toBe(false);
  });

  it('a hole cutting the only way between the spawn zones is a warning', () => {
    const m = goodMap();
    rect(m.walls, 10, 1, 11, 28, 'o');
    expect(has(m, 'warning', 'hole-cut')).toBe(true);
    const side = goodMap();
    rect(side.walls, 10, 1, 11, 10, 'o');
    expect(has(side, 'warning', 'hole-cut')).toBe(false);
  });
});
