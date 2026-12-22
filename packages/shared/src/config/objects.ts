import { z } from 'zod';

/**
 * Map object catalog (data, not code): props a map places on its grid
 * (houses are procedural since stage 14: `S/config/houses.ts`, map `houses`). To the
 * sim an object is a block of wall cells (its footprint rasterized at the
 * map's cell size) whose top is `height` above the ground under it, so shots
 * lower than that hit it. Render picks the model by `model`.
 *
 * Sizes are meters; `w` along x and `h` along y before rotation (90° steps
 * swap them). A circle covers the cells whose centers lie within `r` of the
 * object's center (a round tower at 1 m cells).
 */
export const MapObjectSchema = z.object({
  name: z.string().min(1).max(40),
  shape: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('box'), w: z.number().positive().max(64), h: z.number().positive().max(64) }),
    z.object({ kind: z.literal('circle'), r: z.number().positive().max(32) }),
  ]),
  /** Solid top above the ground, meters (shots below it hit the object). */
  height: z.number().positive().max(40),
  model: z.enum(['tower', 'block', 'crate']),
});
export type MapObjectDef = z.infer<typeof MapObjectSchema>;

export const MAP_OBJECTS: Record<string, MapObjectDef> = {
  /** Solid up to the top of the tank: shots never pass between the legs. */
  tower: { name: 'Водонапірна вежа', shape: { kind: 'circle', r: 3 }, height: 9, model: 'tower' },
  block: { name: 'Бетонний блок', shape: { kind: 'box', w: 3, h: 1 }, height: 1.6, model: 'block' },
  crate: { name: 'Ящик', shape: { kind: 'box', w: 1, h: 1 }, height: 1.2, model: 'crate' },
  crates: { name: 'Ящики (стос)', shape: { kind: 'box', w: 2, h: 2 }, height: 2, model: 'crate' },
};

export type ObjectRotation = 0 | 90 | 180 | 270;

/**
 * Calls `fn(cx, cy)` for every cell an object covers. `x`, `y` = object center
 * in cell units (grid corners are integers), `cs` = cell size in meters.
 */
export function forEachObjectCell(
  def: MapObjectDef,
  x: number,
  y: number,
  rot: ObjectRotation,
  cs: number,
  fn: (cx: number, cy: number) => void,
): void {
  const s = def.shape;
  if (s.kind === 'circle') {
    const r = s.r / cs;
    for (let cy = Math.floor(y - r); cy <= Math.ceil(y + r); cy++) {
      for (let cx = Math.floor(x - r); cx <= Math.ceil(x + r); cx++) {
        const dx = cx + 0.5 - x;
        const dy = cy + 0.5 - y;
        if (dx * dx + dy * dy <= r * r) fn(cx, cy);
      }
    }
    return;
  }
  const turned = rot === 90 || rot === 270;
  const hw = (turned ? s.h : s.w) / cs / 2;
  const hh = (turned ? s.w : s.h) / cs / 2;
  // Cells whose centers are inside the box (a 1e-9 slack keeps exact edges stable).
  const x0 = Math.ceil(x - hw - 0.5 - 1e-9);
  const x1 = Math.floor(x + hw - 0.5 + 1e-9);
  const y0 = Math.ceil(y - hh - 0.5 - 1e-9);
  const y1 = Math.floor(y + hh - 0.5 + 1e-9);
  for (let cy = y0; cy <= y1; cy++) for (let cx = x0; cx <= x1; cx++) fn(cx, cy);
}
