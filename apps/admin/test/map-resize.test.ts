import { blankMap, HULLS, MAP_SIZE, mapToJson, mapWeight, parseMapData } from '@tanks/shared';
import { describe, expect, it } from 'vitest';
import {
  addObject,
  addRamp,
  anchoredRect,
  brushCells,
  clone,
  contentRect,
  fromEdit,
  growToCell,
  hasFrame,
  lossCount,
  paint,
  resizeLoss,
  resizeMap,
  toEdit,
  type Anchor,
  type EditMap,
} from '@/components/maps/edit';

/** 30×20, outer wall frame, spawn strips; plus a plateau, a wall, a ramp, a crate and a target at known places. */
function sample(): EditMap {
  const e = toEdit(blankMap({ id: 'test', name: 'Test', width: 30, height: 20 }));
  paint(e, 'terrain', brushCells(e, 15, 10, 3), 1); // plateau 14..16 × 9..11
  paint(e, 'walls', brushCells(e, 20, 5, 1), 1);
  addRamp(e, 10, 10, 13, 10, 1, 1);
  addObject(e, { type: 'crate', rot: 0, x: 22.5, y: 14.5 });
  e.meta.targets = [{ x: 8, y: 3 }];
  return e;
}
const at = (e: EditMap, x: number, y: number) => e.terrain[y * e.meta.width + x];
const wall = (e: EditMap, x: number, y: number) => e.walls[y * e.meta.width + x];

/** Checks the sample's content sits shifted by (dx, dy). */
function expectShifted(e: EditMap, dx: number, dy: number) {
  expect(at(e, 15 + dx, 10 + dy)).toBe(1);
  expect(at(e, 13 + dx, 8 + dy)).toBe(0);
  expect(wall(e, 20 + dx, 5 + dy)).toBe(1);
  expect(e.ramps).toEqual([{ x: 10 + dx, y: 10 + dy, w: 4, h: 1, dir: 'E', from: 0, to: 1 }]);
  expect(e.objects).toEqual([{ type: 'crate', rot: 0, x: 22.5 + dx, y: 14.5 + dy }]);
  expect(e.meta.targets).toEqual([{ x: 8 + dx, y: 3 + dy }]);
}

describe('map resize', () => {
  it('grows from each side / anchor keeping the content in place', () => {
    const cases: [Anchor, number, number][] = [
      [{ x: 0, y: 0 }, 0, 0],
      [{ x: 1, y: 0 }, 5, 0],
      [{ x: 2, y: 0 }, 10, 0],
      [{ x: 0, y: 1 }, 0, 3],
      [{ x: 1, y: 1 }, 5, 3],
      [{ x: 2, y: 1 }, 10, 3],
      [{ x: 0, y: 2 }, 0, 6],
      [{ x: 1, y: 2 }, 5, 6],
      [{ x: 2, y: 2 }, 10, 6],
    ];
    for (const [anchor, dx, dy] of cases) {
      const e = sample();
      const r = anchoredRect(e, 40, 26, anchor);
      expect(lossCount(resizeLoss(e, r, true))).toBe(0);
      expect(resizeMap(e, r, true)).toEqual({ dx, dy });
      expect([e.meta.width, e.meta.height, e.terrain.length]).toEqual([40, 26, 40 * 26]);
      expectShifted(e, dx, dy);
      expect(parseMapData(fromEdit(e), HULLS).ok).toBe(true);
    }
  });

  it('auto-frame moves the outer walls to the new edge, inner walls stay', () => {
    const e = sample();
    expect(hasFrame(e)).toBe(true);
    resizeMap(e, anchoredRect(e, 36, 24, { x: 1, y: 1 }), true);
    expect(hasFrame(e)).toBe(true);
    expect([wall(e, 3, 2), wall(e, 3 + 29, 12), wall(e, 15, 2)]).toEqual([0, 0, 0]); // the old frame is gone
    expect(wall(e, 20 + 3, 5 + 2)).toBe(1);
    // without auto-frame the walls stay where they were drawn: the new edge is open
    const f = sample();
    resizeMap(f, anchoredRect(f, 36, 24, { x: 1, y: 1 }), false);
    expect(hasFrame(f)).toBe(false);
    expect([wall(f, 3, 2), wall(f, 32, 12)]).toEqual([2, 2]); // the cliff frame stays put
    // no frame to move: auto-frame does not invent one
    resizeMap(f, anchoredRect(f, 40, 24, { x: 0, y: 0 }), true);
    expect(hasFrame(f)).toBe(false);
  });

  it('shrinking warns about what it cuts and drops it', () => {
    const e = sample();
    const r = anchoredRect(e, 18, 20, { x: 0, y: 1 }); // keeps x 0..17
    const loss = resizeLoss(e, r, true);
    expect(loss.cells).toContain(5 * 30 + 20); // the wall at (20, 5)
    expect(loss.cells).not.toContain(0); // frame walls are not content with auto-frame
    expect(loss.objects).toHaveLength(1);
    expect(loss.ramps).toHaveLength(0);
    resizeMap(e, r, true);
    expect(e.objects).toEqual([]);
    expect(e.ramps).toHaveLength(1);
    expect(hasFrame(e)).toBe(true);
    // a ramp cut in half goes
    const f = sample();
    const cut = { x: 12, y: 0, w: 20, h: 20 };
    expect(resizeLoss(f, cut, true).ramps).toHaveLength(1);
    resizeMap(f, cut, true);
    expect(f.ramps).toEqual([]);
  });

  it('a stroke outside the map grows it exactly to the cell (+1 for the frame)', () => {
    const e = toEdit(blankMap({ id: 'test', name: 'Test', width: 30, height: 20 }));
    // no frame: exactly to the cell
    const f = clone(e);
    paint(f, 'walls', [0], 0); // break the frame
    expect(growToCell(f, 33, 5, true, MAP_SIZE.max)).toEqual({ dx: 0, dy: 0 });
    expect([f.meta.width, f.meta.height]).toEqual([34, 20]);
    expect(growToCell(f, -2, -1, true, MAP_SIZE.max)).toEqual({ dx: 2, dy: 1 });
    expect([f.meta.width, f.meta.height]).toEqual([36, 21]);
    // framed: one more cell so the frame lands past the painted cell
    expect(growToCell(e, 31, 5, true, MAP_SIZE.max)).toEqual({ dx: 0, dy: 0 });
    expect(e.meta.width).toBe(33);
    expect(wall(e, 31, 5)).toBe(0);
    expect(wall(e, 32, 5)).toBe(2);
    expect(hasFrame(e)).toBe(true);
    // inside: nothing; past the limit: refused
    expect(growToCell(e, 3, 3, true, MAP_SIZE.max)).toEqual({ dx: 0, dy: 0 });
    expect(growToCell(e, MAP_SIZE.max + 5, 3, true, MAP_SIZE.max)).toBeNull();
    expect(e.meta.width).toBe(33);
  });

  it('crop to content removes empty edges, keeping the frame ring', () => {
    const e = toEdit(blankMap({ id: 'test', name: 'Test', width: 60, height: 40 }));
    e.zones.fill(0);
    paint(e, 'zones', brushCells(e, 20, 15, 1), 1);
    paint(e, 'zones', brushCells(e, 30, 18, 1), 2);
    paint(e, 'terrain', brushCells(e, 25, 25, 1), 1);
    const r = contentRect(e, true, MAP_SIZE.min)!;
    expect(r).toEqual({ x: 19, y: 14, w: 13, h: 13 });
    resizeMap(e, r, true);
    expect(hasFrame(e)).toBe(true);
    expect(e.zones[1 * 13 + 1]).toBe(1);
    expect(at(e, 25 - 19, 25 - 14)).toBe(1);
    // ground painted under the frame is not content: cropping never grows past the frame
    const g = toEdit(blankMap({ id: 'test', name: 'Test', width: 20, height: 20 }));
    paint(g, 'terrain', brushCells(g, 0, 10, 1), 1);
    expect(contentRect(g, true, MAP_SIZE.min)!.x).toBeGreaterThanOrEqual(0);
    // nothing but a frame: nothing to crop to; tiny content grows to the minimum size
    const empty = toEdit(blankMap({ id: 'test', name: 'Test', width: 20, height: 20 }));
    empty.zones.fill(0);
    expect(contentRect(empty, true, MAP_SIZE.min)).toBeNull();
    paint(empty, 'walls', brushCells(empty, 10, 10, 1), 1);
    expect(contentRect(empty, true, MAP_SIZE.min)).toEqual({ x: 7, y: 7, w: 8, h: 8 });
  });

  it('undo / redo snapshots bring back size and content', () => {
    const e = sample();
    const before = clone(e);
    const json = mapToJson(fromEdit(e));
    resizeMap(e, anchoredRect(e, 20, 30, { x: 2, y: 2 }), true);
    const after = clone(e);
    expect(mapToJson(fromEdit(before))).toBe(json);
    expect([after.meta.width, after.meta.height]).toEqual([20, 30]);
    expect(mapToJson(fromEdit(e))).toBe(mapToJson(fromEdit(after)));
  });

  it('flags heavy maps from the size limits', () => {
    expect(mapWeight(78, 78, 1).heavy).toEqual([]);
    expect(mapWeight(24, 24, 4).heavy).toEqual([]);
    expect(mapWeight(156, 156, 1).heavy).toHaveLength(2);
    expect(MAP_SIZE.max).toBeGreaterThanOrEqual(156);
  });
});
