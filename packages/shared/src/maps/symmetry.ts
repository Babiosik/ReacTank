import { forEachObjectCell, MAP_OBJECTS } from '../config/objects';
import type { MapData, MapHouse, MapRamp, PlacedObject, RampDirName } from './format';

/**
 * Map symmetry (stage 13b): the editor's symmetric drawing modes and the
 * «check symmetry» diff. Mirror X flips x (left ↔ right), mirror Y flips y
 * (top ↔ bottom), rotate = 180° around the map center. The mirrored half
 * belongs to the other team: spawn zones swap blue ↔ red.
 */
export const SYMMETRY_MODES = ['none', 'mirror-x', 'mirror-y', 'rotate'] as const;
export type SymmetryMode = (typeof SYMMETRY_MODES)[number];

const flipX = (m: SymmetryMode) => m === 'mirror-x' || m === 'rotate';
const flipY = (m: SymmetryMode) => m === 'mirror-y' || m === 'rotate';

/** Mirrored cell of (x, y) on a w × h map. */
export function mirrorCell(w: number, h: number, x: number, y: number, mode: SymmetryMode): [number, number] {
  return [flipX(mode) ? w - 1 - x : x, flipY(mode) ? h - 1 - y : y];
}

/** Zone value on the mirrored side: blue ↔ red. */
export const mirrorZone = (z: number) => (z === 1 ? 2 : z === 2 ? 1 : z);

const DIR_X: Record<RampDirName, RampDirName> = { E: 'W', W: 'E', N: 'N', S: 'S' };
const DIR_Y: Record<RampDirName, RampDirName> = { E: 'E', W: 'W', N: 'S', S: 'N' };

export function mirrorRamp(w: number, h: number, r: MapRamp, mode: SymmetryMode): MapRamp {
  let dir = r.dir;
  if (flipX(mode)) dir = DIR_X[dir];
  if (flipY(mode)) dir = DIR_Y[dir];
  return { ...r, x: flipX(mode) ? w - r.x - r.w : r.x, y: flipY(mode) ? h - r.y - r.h : r.y, dir };
}

/** Object centers are in cell units (continuous), so the mirror of x is w - x. */
export function mirrorObject(w: number, h: number, o: PlacedObject, mode: SymmetryMode): PlacedObject {
  let rot: number = o.rot;
  if (mode === 'mirror-x') rot = (360 - rot) % 360;
  else if (mode === 'mirror-y') rot = (540 - rot) % 360;
  else if (mode === 'rotate') rot = (rot + 180) % 360;
  return { ...o, x: flipX(mode) ? w - o.x : o.x, y: flipY(mode) ? h - o.y : o.y, rot: rot as PlacedObject['rot'] };
}

/** A house footprint mirrored (same style and seed). */
export function mirrorHouse(w: number, h: number, hs: MapHouse, mode: SymmetryMode): MapHouse {
  return { ...hs, x: flipX(mode) ? w - hs.x - hs.w : hs.x, y: flipY(mode) ? h - hs.y - hs.h : hs.y };
}

export const sameRamp = (a: MapRamp, b: MapRamp) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h && a.dir === b.dir && a.from === b.from && a.to === b.to;

function objectCellKey(map: Pick<MapData, 'width' | 'height' | 'cellSize'>, o: PlacedObject): string {
  const def = MAP_OBJECTS[o.type];
  if (!def) return '';
  const cells: number[] = [];
  forEachObjectCell(def, o.x, o.y, o.rot, map.cellSize, (cx, cy) => cells.push(cy * map.width + cx));
  return `${o.type}:${cells.sort((a, b) => a - b).join(',')}`;
}

/**
 * Cells where the map breaks the symmetry `mode`: terrain / walls differ
 * from the mirrored cell, a zone is not the other team's zone there, or a
 * ramp / object / house has no mirrored twin (its cells). Sorted, unique.
 */
export function symmetryDiff(map: MapData, mode: SymmetryMode): number[] {
  if (mode === 'none') return [];
  const { width: w, height: h } = map;
  const out = new Set<number>();
  const zone = (ch: string) => (ch === '1' ? 1 : ch === '2' ? 2 : 0);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [mx, my] = mirrorCell(w, h, x, y, mode);
      if (map.terrain[y]![x] !== map.terrain[my]![mx] || map.walls[y]![x] !== map.walls[my]![mx] || mirrorZone(zone(map.zones[y]![x]!)) !== zone(map.zones[my]![mx]!)) {
        out.add(y * w + x);
      }
    }
  }
  for (const r of map.ramps) {
    const twin = mirrorRamp(w, h, r, mode);
    if (!map.ramps.some((o) => sameRamp(o, twin))) for (let y = r.y; y < r.y + r.h; y++) for (let x = r.x; x < r.x + r.w; x++) out.add(y * w + x);
  }
  const houseKey = (hs: MapHouse) => `${hs.x},${hs.y},${hs.w},${hs.h},${hs.style}`;
  const houses = new Set(map.houses.map(houseKey));
  for (const hs of map.houses) {
    if (houses.has(houseKey(mirrorHouse(w, h, hs, mode)))) continue;
    for (let y = hs.y; y < hs.y + hs.h; y++) for (let x = hs.x; x < hs.x + hs.w; x++) out.add(y * w + x);
  }
  const keys = new Set(map.objects.map((o) => objectCellKey(map, o)));
  for (const o of map.objects) {
    if (keys.has(objectCellKey(map, mirrorObject(w, h, o, mode)))) continue;
    const def = MAP_OBJECTS[o.type];
    if (def) forEachObjectCell(def, o.x, o.y, o.rot, map.cellSize, (cx, cy) => cx >= 0 && cy >= 0 && cx < w && cy < h && out.add(cy * w + cx));
  }
  return [...out].sort((a, b) => a - b);
}
