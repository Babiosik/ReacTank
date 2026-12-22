import { blankMap, BUILTIN_MAPS, HULLS, mapModes, mapToJson, parseMapData, symmetryDiff, type SymmetryMode } from '@tanks/shared';
import { describe, expect, it } from 'vitest';
import {
  addHouse,
  addHouseSym,
  addObject,
  addObjectSym,
  addRamp,
  addRampTwin,
  brushCells,
  clearRegion,
  clone,
  copyRegion,
  erase,
  eraseSym,
  fill,
  fillSym,
  fromEdit,
  houseAt,
  objectCenter,
  paint,
  paintSym,
  pasteClip,
  rectBetween,
  removeLevel,
  resizeMap,
  toEdit,
  CELL_KIND,
} from '@/components/maps/edit';

const blank = () => toEdit(blankMap({ id: 'test', name: 'Test', width: 30, height: 20 }));
const at = (e: ReturnType<typeof blank>, x: number, y: number) => y * e.meta.width + x;

describe('map editor model', () => {
  it('round-trips a map file exactly', () => {
    for (const m of Object.values(BUILTIN_MAPS)) expect(mapToJson(fromEdit(toEdit(m)))).toBe(mapToJson(m));
  });

  it('brush, fill and the new map stay valid', () => {
    const e = blank();
    paint(e, 'terrain', brushCells(e, 10, 10, 3), 1);
    expect([e.terrain[at(e, 9, 9)], e.terrain[at(e, 11, 11)], e.terrain[at(e, 12, 10)]]).toEqual([1, 1, 0]);
    // fill the lowland around the 3×3 plateau, the plateau stays
    expect(fill(e, 'terrain', 1, 1, 1)).toBe(30 * 20 - 9);
    expect(fill(e, 'terrain', 1, 1, 1)).toBe(0);
    expect(parseMapData(fromEdit(e), HULLS).ok).toBe(true);
  });

  it('ramps: drag up the slope; direction, levels and width come from the drag', () => {
    const e = blank();
    paint(e, 'terrain', brushCells(e, 20, 10, 9), 1); // plateau x 16..24
    const r = addRamp(e, 8, 10, 15, 10, 3, 1);
    expect(r).toEqual({ x: 8, y: 9, w: 8, h: 3, dir: 'E', from: 0, to: 1 });
    // dragging north on flat ground: rises to the selected level
    const n = addRamp(e, 4, 15, 4, 12, 1, 1);
    expect(n).toMatchObject({ dir: 'N', from: 0, to: 1, w: 1, h: 4 });
    expect(addRamp(e, 4, 15, 4, 12, 1, 0)).toMatch(/same level/);
    // a new ramp over an old one replaces it
    addRamp(e, 8, 10, 15, 10, 3, 1);
    expect(e.ramps.filter((x) => x.dir === 'E')).toHaveLength(1);
    expect(parseMapData(fromEdit(e), HULLS).ok).toBe(true);
  });

  it('objects snap to the grid, replace what they overlap and stay inside the map', () => {
    const e = blank();
    const tower = { type: 'tower', rot: 0 as const, ...objectCenter(e, 'tower', 0, 10, 10) };
    expect(tower).toMatchObject({ x: 11, y: 11 }); // 6 m across: centered on a grid corner
    expect(addObject(e, tower)).toBe(true);
    expect(addObject(e, { type: 'crate', rot: 0, ...objectCenter(e, 'crate', 0, 10, 10) })).toBe(true);
    expect(e.objects.map((o) => o.type)).toEqual(['crate']);
    expect(addObject(e, { type: 'tower', rot: 0, x: 2, y: 2 })).toBe(false);
    erase(e, brushCells(e, 10, 10, 1));
    expect(e.objects).toEqual([]);
  });

  it('cell kinds round-trip: wall #, cliff ^, hole o', () => {
    const e = blank();
    paint(e, 'walls', [5 * e.meta.width + 5], CELL_KIND.wall);
    paint(e, 'walls', [5 * e.meta.width + 6], CELL_KIND.cliff);
    paint(e, 'walls', [5 * e.meta.width + 7], CELL_KIND.hole);
    const m = fromEdit(e);
    expect(m.walls[5]!.slice(5, 8)).toBe('#^o');
    expect(toEdit(m).walls).toEqual(e.walls);
  });

  it('houses: a dragged rectangle, replaced by overlaps, erased, mirrored, kept by resize', () => {
    const e = blank();
    expect(addHouse(e, { x: 10, y: 10, w: 2, h: 6 }, 'hata', 1)).toMatch(/at least 3 m/);
    paint(e, 'walls', brushCells(e, 12, 12, 1), CELL_KIND.wall);
    addObject(e, { type: 'crate', rot: 0, x: 11.5, y: 11.5 });
    const h = addHouse(e, { x: 10, y: 10, w: 6, h: 5 }, 'barn', 42);
    expect(h).toEqual({ x: 10, y: 10, w: 6, h: 5, style: 'barn', seed: 42 });
    expect(e.objects).toEqual([]); // the crate under it went
    expect(e.walls[12 * e.meta.width + 12]).toBe(0); // so did the wall
    expect(houseAt(e, 15, 14)).toBe(0);
    expect(houseAt(e, 16, 14)).toBe(-1);
    addHouse(e, { x: 12, y: 12, w: 4, h: 4 }, 'hata', 7);
    expect(e.houses.map((x) => x.seed)).toEqual([7]);
    expect(parseMapData(fromEdit(e), HULLS).ok).toBe(true);
    erase(e, brushCells(e, 13, 13, 1));
    expect(e.houses).toEqual([]);
    addHouseSym(e, { x: 4, y: 4, w: 4, h: 4 }, 'house2', 5, 'mirror-x');
    expect(e.houses.map((x) => [x.x, x.y, x.seed])).toEqual([
      [4, 4, 5],
      [e.meta.width - 8, 4, 5],
    ]);
    resizeMap(e, { x: -2, y: -1, w: e.meta.width + 2, h: e.meta.height + 1 }, true);
    expect(e.houses[0]).toMatchObject({ x: 6, y: 5 });
  });

  it('select: copy / paste / clear move a region with its ramps and objects', () => {
    const e = blank();
    paint(e, 'walls', brushCells(e, 5, 5, 2), 1);
    addObject(e, { type: 'crate', rot: 0, x: 6.5, y: 6.5 });
    addRamp(e, 3, 8, 6, 8, 1, 1);
    const sel = rectBetween(e, 2, 3, 8, 9);
    const clip = copyRegion(e, sel);
    expect([clip.ramps.length, clip.objects.length]).toEqual([1, 1]);
    const before = clone(e);
    clearRegion(e, sel);
    expect([e.ramps.length, e.objects.length, e.walls[at(e, 5, 5)]]).toEqual([0, 0, 0]);
    pasteClip(e, clip, 15, 5);
    expect(e.walls[at(e, 15 + 5 - 2, 5 + 5 - 3)]).toBe(1);
    expect(e.objects[0]).toMatchObject({ x: 6.5 - 2 + 15, y: 6.5 - 3 + 5 });
    expect(e.ramps[0]).toMatchObject({ x: 3 - 2 + 15, y: 8 - 3 + 5, dir: 'E' });
    // undo snapshots are independent copies
    expect(before.walls[at(before, 5, 5)]).toBe(1);
    expect(parseMapData(fromEdit(e), HULLS).ok).toBe(true);
  });

  it('removing a level moves its cells one level down and drops flat ramps', () => {
    const e = blank();
    paint(e, 'terrain', brushCells(e, 10, 10, 3), 1);
    addRamp(e, 2, 10, 5, 10, 1, 1);
    removeLevel(e, 1);
    expect(e.meta.levels).toHaveLength(1);
    expect(e.terrain[at(e, 10, 10)]).toBe(0);
    expect(e.ramps).toEqual([]);
  });
});

describe('symmetric drawing (13b)', () => {
  // 30×20 map: mirror X maps x -> 29 - x, mirror Y maps y -> 19 - y.
  const twin: Record<Exclude<SymmetryMode, 'none'>, [number, number]> = { 'mirror-x': [26, 5], 'mirror-y': [3, 14], rotate: [26, 14] };
  const empty = () => {
    const e = blank();
    e.zones.fill(0);
    return e;
  };

  it('a brush dab is duplicated on the mirrored cell in every mode (zones swap teams)', () => {
    for (const [mode, [tx, ty]] of Object.entries(twin) as [SymmetryMode, [number, number]][]) {
      const e = empty();
      paintSym(e, 'terrain', [at(e, 3, 5)], 1, mode);
      paintSym(e, 'walls', [at(e, 4, 6)], 1, mode);
      paintSym(e, 'zones', [at(e, 5, 7)], 1, mode);
      expect([...e.terrain].filter((v) => v === 1).length, mode).toBe(2);
      expect(e.terrain[at(e, tx, ty)], mode).toBe(1);
      const [wx, wy] = mode === 'mirror-x' ? [25, 6] : mode === 'mirror-y' ? [4, 13] : [25, 13];
      expect(e.walls[at(e, wx, wy)], mode).toBe(1);
      const [zx, zy] = mode === 'mirror-x' ? [24, 7] : mode === 'mirror-y' ? [5, 12] : [24, 12];
      expect(e.zones[at(e, 5, 7)], mode).toBe(1);
      expect(e.zones[at(e, zx, zy)], mode).toBe(2);
      // The outer frame of the blank map is symmetric and every dab has its twin: no difference.
      expect(symmetryDiff(fromEdit(e), mode), mode).toEqual([]);
    }
  });

  it('no symmetry: only the cell itself', () => {
    const e = empty();
    paintSym(e, 'terrain', [at(e, 3, 5)], 1, 'none');
    expect([...e.terrain].filter((v) => v === 1).length).toBe(1);
  });

  it('a cell on the mirror axis is painted once', () => {
    const e = toEdit(blankMap({ id: 'odd', name: 'Odd', width: 31, height: 21 }));
    paintSym(e, 'terrain', [10 * 31 + 15], 1, 'rotate');
    expect([...e.terrain].filter((v) => v === 1).length).toBe(1);
  });

  it('eraser and fill work on both sides', () => {
    const e = empty();
    paintSym(e, 'walls', brushCells(e, 5, 5, 3), 1, 'mirror-x');
    eraseSym(e, [at(e, 5, 5)], 'mirror-x');
    expect([e.walls[at(e, 5, 5)], e.walls[at(e, 24, 5)], e.walls[at(e, 4, 5)]]).toEqual([0, 0, 1]);
    const f = empty();
    paintSym(f, 'terrain', brushCells(f, 5, 5, 3).filter((i) => i !== at(f, 5, 5)), 1, 'mirror-x');
    expect(fillSym(f, 'terrain', 5, 5, 1, 'mirror-x')).toBe(2);
    expect([f.terrain[at(f, 5, 5)], f.terrain[at(f, 24, 5)], f.terrain[at(f, 15, 10)]]).toEqual([1, 1, 0]);
  });

  it('a ramp gets its mirrored twin with the direction turned', () => {
    const dirs: Partial<Record<SymmetryMode, { x: number; y: number; dir: string }>> = {
      'mirror-x': { x: 22, y: 8, dir: 'W' },
      rotate: { x: 22, y: 8, dir: 'W' },
    };
    for (const [mode, want] of Object.entries(dirs) as [SymmetryMode, { x: number; y: number; dir: string }][]) {
      const e = empty();
      const r = addRamp(e, 4, 9, 7, 9, 4, 1);
      expect(typeof r, mode).toBe('object');
      if (typeof r === 'string') continue;
      expect(r).toMatchObject({ x: 4, y: 8, w: 4, h: 4, dir: 'E' });
      const t = addRampTwin(e, r, mode);
      expect(t, mode).toMatchObject({ ...want, w: 4, h: 4, from: r.from, to: r.to });
      expect(e.ramps, mode).toHaveLength(2);
    }
    // Mirror Y of a ramp across the middle rows is the ramp itself: no twin.
    const e = empty();
    const r = addRamp(e, 4, 9, 7, 9, 4, 1);
    if (typeof r === 'string') throw new Error(r);
    expect(addRampTwin(e, r, 'mirror-y')).toBeNull();
    expect(e.ramps).toHaveLength(1);
  });

  it('a vertical ramp flips N / S under mirror Y and rotation', () => {
    const e = empty();
    const r = addRamp(e, 10, 2, 10, 5, 3, 1);
    if (typeof r === 'string') throw new Error(r);
    expect(r.dir).toBe('S');
    expect(addRampTwin(e, r, 'mirror-y')).toMatchObject({ x: 9, y: 14, dir: 'N' });
    expect(addRampTwin(clone(e), r, 'rotate')).toMatchObject({ x: 18, y: 14, dir: 'N' });
  });

  it('an object gets its mirrored twin; one on the axis stays single', () => {
    const e = empty();
    expect(addObjectSym(e, { type: 'block', x: 5.5, y: 4.5, rot: 0 }, 'rotate')).toBe(true);
    expect(e.objects).toEqual([
      { type: 'block', x: 5.5, y: 4.5, rot: 0 },
      { type: 'block', x: 24.5, y: 15.5, rot: 180 },
    ]);
    expect(addObjectSym(e, { type: 'crates', x: 15, y: 10, rot: 0 }, 'mirror-x')).toBe(true);
    expect(e.objects.filter((o) => o.type === 'crates')).toHaveLength(1);
    expect(symmetryDiff(fromEdit(e), 'rotate')).toEqual([]);
  });

  it('check symmetry highlights exactly the differing cells', () => {
    const e = empty();
    paint(e, 'walls', [at(e, 3, 5)], 1);
    paint(e, 'zones', [at(e, 3, 7)], 1);
    paint(e, 'zones', [at(e, 26, 7)], 1); // same team on both sides: not symmetric
    const m = fromEdit(e);
    expect(symmetryDiff(m, 'mirror-x')).toEqual([at(e, 3, 5), at(e, 3, 7), at(e, 26, 5), at(e, 26, 7)].sort((a, b) => a - b));
    expect(symmetryDiff(m, 'none')).toEqual([]);
    addObject(e, { type: 'block', x: 5.5, y: 4.5, rot: 0 });
    expect(symmetryDiff(fromEdit(e), 'mirror-x')).toEqual(expect.arrayContaining([at(e, 4, 4), at(e, 5, 4), at(e, 6, 4)]));
  });
});

describe('capture the flag bases (stage 16a)', () => {
  it('a base per team, mirrored with symmetry, erased, moved with a resize, saved in the file', async () => {
    const { placeFlagSym, erase, resizeMap } = await import('@/components/maps/edit');
    const e = toEdit(blankMap({ id: 'f', name: 'f', width: 40, height: 30 }));
    placeFlagSym(e, 0, 10, 15, 'mirror-x');
    expect(e.meta.modeObjects).toEqual([
      { type: 'flag', team: 0, x: 10, y: 15 },
      { type: 'flag', team: 1, x: 29, y: 15 },
    ]);
    placeFlagSym(e, 0, 12, 14, 'none');
    expect(e.meta.modeObjects.filter((o) => o.type === 'flag' && o.team === 0)).toEqual([{ type: 'flag', team: 0, x: 12, y: 14 }]);
    const m = fromEdit(e);
    expect(parseMapData(m, HULLS).ok).toBe(true);
    expect(mapToJson(m)).toContain('"modeObjects"');
    resizeMap(e, { x: 2, y: 0, w: 38, h: 30 }, false);
    expect(e.meta.modeObjects.find((o) => o.type === 'flag' && o.team === 0)).toMatchObject({ x: 10, y: 14 });
    erase(e, [14 * 38 + 10]);
    expect(e.meta.modeObjects.map((o) => (o.type === 'flag' ? o.team : -1))).toEqual([1]);
  });

  it('control points: next free letter, mirrored, radius, removed by a click, saved in the file (stage 16b)', async () => {
    const { placePointSym, nextPointLetter } = await import('@/components/maps/edit');
    const e = toEdit(blankMap({ id: 'p', name: 'p', width: 40, height: 30 }));
    expect(placePointSym(e, 10, 15, 'mirror-x')).toEqual(['A', 'B']);
    expect(placePointSym(e, 20, 15, 'none', 7)).toEqual(['C']);
    expect(e.meta.modeObjects).toEqual([
      { type: 'point', letter: 'A', x: 10, y: 15 },
      { type: 'point', letter: 'B', x: 29, y: 15 },
      { type: 'point', letter: 'C', radius: 7, x: 20, y: 15 },
    ]);
    // a click on a point removes it; its letter is free again
    expect(placePointSym(e, 29, 15, 'none')).toEqual([]);
    expect(nextPointLetter(e)).toBe('B');
    expect(placePointSym(e, 29, 15, 'none')).toEqual(['B']);
    const m = fromEdit(e);
    const r = parseMapData(m, HULLS);
    expect(r.ok).toBe(true);
    expect(mapToJson(m)).toContain('"letter": "C"');
    expect(r.ok && mapModes(r.map)).toContain('cp');
  });
});
