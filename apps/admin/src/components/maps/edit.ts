import {
  forEachObjectCell,
  LEVEL_CHARS,
  MAP_OBJECTS,
  MIN_HOUSE_SIDE,
  mirrorCell,
  mirrorHouse,
  mirrorObject,
  mirrorRamp,
  mirrorZone,
  POINT_LETTERS,
  POINT_RADIUS,
  sameRamp,
  type SymmetryMode,
  type MapData,
  type MapHouse,
  type MapRamp,
  type PlacedObject,
  type RampDirName,
} from '@tanks/shared';

/**
 * Map editor model (pure, no React / DOM): the map's grid layers as typed
 * arrays plus its ramp / object lists, and the edit operations the tools run.
 * Every operation mutates in place; the editor snapshots before each stroke
 * for undo (`clone`).
 */
export interface EditMap {
  /** Everything except the layers (name, size, levels...). */
  meta: Omit<MapData, 'terrain' | 'walls' | 'zones' | 'ramps' | 'objects' | 'houses'>;
  /** Level index per cell. */
  terrain: Uint8Array;
  /** Cell kind (CELL_KIND): 0 none, 1 wall, 2 cliff, 3 hole. */
  walls: Uint8Array;
  /** 0 none, 1 blue, 2 red. */
  zones: Uint8Array;
  ramps: MapRamp[];
  objects: PlacedObject[];
  houses: MapHouse[];
}

/** Values of the `walls` layer (stage 14) and their map file chars. */
export const CELL_KIND = { none: 0, wall: 1, cliff: 2, hole: 3 } as const;
const KIND_CHARS = ['.', '#', '^', 'o'];
/** The frame auto-frame moves: a ring of cliffs. */
const FRAME = CELL_KIND.cliff;

export type Layer = 'terrain' | 'walls' | 'zones';

export function toEdit(m: MapData): EditMap {
  const { terrain, walls, zones, ramps, objects, houses, ...meta } = m;
  const n = m.width * m.height;
  const t = new Uint8Array(n);
  const w = new Uint8Array(n);
  const z = new Uint8Array(n);
  for (let y = 0; y < m.height; y++) {
    for (let x = 0; x < m.width; x++) {
      const i = y * m.width + x;
      t[i] = Math.max(0, LEVEL_CHARS.indexOf(terrain[y]![x]!));
      w[i] = Math.max(0, KIND_CHARS.indexOf(walls[y]![x]!));
      z[i] = zones[y]![x] === '1' ? 1 : zones[y]![x] === '2' ? 2 : 0;
    }
  }
  return {
    meta: structuredClone(meta),
    terrain: t,
    walls: w,
    zones: z,
    ramps: ramps.map((r) => ({ ...r })),
    objects: objects.map((o) => ({ ...o })),
    houses: houses.map((h) => ({ ...h })),
  };
}

export function fromEdit(e: EditMap): MapData {
  const { width: w, height: h } = e.meta;
  const terrain: string[] = [];
  const walls: string[] = [];
  const zones: string[] = [];
  for (let y = 0; y < h; y++) {
    let t = '';
    let wl = '';
    let z = '';
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      t += LEVEL_CHARS[e.terrain[i]!] ?? '0';
      wl += KIND_CHARS[e.walls[i]!] ?? '.';
      z += e.zones[i] === 1 ? '1' : e.zones[i] === 2 ? '2' : '.';
    }
    terrain.push(t);
    walls.push(wl);
    zones.push(z);
  }
  const { targets, allies, modeObjects, ...rest } = structuredClone(e.meta);
  // Key order of the schema (houses before targets), so files round-trip byte for byte.
  return {
    ...rest,
    terrain,
    walls,
    zones,
    ramps: e.ramps.map((r) => ({ ...r })),
    objects: e.objects.map((o) => ({ ...o })),
    houses: e.houses.map((h) => ({ ...h })),
    targets,
    allies,
    modeObjects,
  };
}

export function clone(e: EditMap): EditMap {
  return {
    meta: structuredClone(e.meta),
    terrain: e.terrain.slice(),
    walls: e.walls.slice(),
    zones: e.zones.slice(),
    ramps: e.ramps.map((r) => ({ ...r })),
    objects: e.objects.map((o) => ({ ...o })),
    houses: e.houses.map((h) => ({ ...h })),
  };
}

export const inside = (e: EditMap, x: number, y: number) => x >= 0 && y >= 0 && x < e.meta.width && y < e.meta.height;

/** Cells of a square brush of `size` centered on (x, y) (even sizes lean right / down). */
export function brushCells(e: EditMap, x: number, y: number, size: number, out: number[] = []): number[] {
  out.length = 0;
  const r0 = -Math.floor((size - 1) / 2);
  for (let dy = r0; dy < r0 + size; dy++) {
    for (let dx = r0; dx < r0 + size; dx++) if (inside(e, x + dx, y + dy)) out.push((y + dy) * e.meta.width + x + dx);
  }
  return out;
}

/** Cells on the straight line between two cells (Bresenham): strokes between mouse samples have no gaps. */
export function lineCells(x0: number, y0: number, x1: number, y1: number): [number, number][] {
  const out: [number, number][] = [];
  const dx = Math.abs(x1 - x0);
  const dy = -Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  for (let x = x0, y = y0; ; ) {
    out.push([x, y]);
    if (x === x1 && y === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) {
      err += dy;
      x += sx;
    }
    if (e2 <= dx) {
      err += dx;
      y += sy;
    }
  }
  return out;
}

export function paint(e: EditMap, layer: Layer, cells: readonly number[], value: number): void {
  const a = e[layer];
  for (const i of cells) a[i] = value;
}

/** Flood fill (4-connected) of the region of equal values around (x, y). */
export function fill(e: EditMap, layer: Layer, x: number, y: number, value: number): number {
  if (!inside(e, x, y)) return 0;
  const a = e[layer];
  const w = e.meta.width;
  const from = a[y * w + x]!;
  if (from === value) return 0;
  const stack = [y * w + x];
  let n = 0;
  while (stack.length) {
    const i = stack.pop()!;
    if (a[i] !== from) continue;
    a[i] = value;
    n++;
    const cx = i % w;
    const cy = (i - cx) / w;
    if (cx > 0) stack.push(i - 1);
    if (cx < w - 1) stack.push(i + 1);
    if (cy > 0) stack.push(i - w);
    if (cy < e.meta.height - 1) stack.push(i + w);
  }
  return n;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Normalized rect between two cells (inclusive), clipped to the map. */
export function rectBetween(e: EditMap, x0: number, y0: number, x1: number, y1: number): Rect {
  const ax = Math.max(0, Math.min(x0, x1));
  const ay = Math.max(0, Math.min(y0, y1));
  const bx = Math.min(e.meta.width - 1, Math.max(x0, x1));
  const by = Math.min(e.meta.height - 1, Math.max(y0, y1));
  return { x: ax, y: ay, w: Math.max(0, bx - ax + 1), h: Math.max(0, by - ay + 1) };
}

const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

const STEP: Record<RampDirName, [number, number]> = { E: [1, 0], W: [-1, 0], S: [0, 1], N: [0, -1] };

/**
 * Ramp from a drag: the drag goes up the slope (start = foot, end = top).
 * The direction is the drag's main axis; a 1-cell-thin drag gets `width`
 * across. `from` = level under the foot; `to` = level just past the top, or
 * `fallbackTo` when that is the same level. Ramps it overlaps are replaced;
 * its cells' terrain becomes `from` (the editor paints the foot level under it).
 */
export function addRamp(e: EditMap, x0: number, y0: number, x1: number, y1: number, width: number, fallbackTo: number): MapRamp | string {
  const dx = x1 - x0;
  const dy = y1 - y0;
  if (dx === 0 && dy === 0) return 'Drag the ramp up the slope (from its foot to its top)';
  const dir: RampDirName = Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? 'E' : 'W') : dy > 0 ? 'S' : 'N';
  const along = dir === 'E' || dir === 'W';
  let r = rectBetween(e, x0, y0, x1, y1);
  // Thin drags: `width` across, centered on the drag line.
  if (along && r.h === 1 && width > 1) r = rectBetween(e, r.x, y0 - Math.floor((width - 1) / 2), r.x + r.w - 1, y0 - Math.floor((width - 1) / 2) + width - 1);
  if (!along && r.w === 1 && width > 1) r = rectBetween(e, x0 - Math.floor((width - 1) / 2), r.y, x0 - Math.floor((width - 1) / 2) + width - 1, r.y + r.h - 1);
  const w = e.meta.width;
  const [sx, sy] = STEP[dir];
  const footX = sx > 0 ? r.x : sx < 0 ? r.x + r.w - 1 : x0;
  const footY = sy > 0 ? r.y : sy < 0 ? r.y + r.h - 1 : y0;
  const from = e.terrain[Math.min(Math.max(footY, 0), e.meta.height - 1) * w + Math.min(Math.max(footX, 0), w - 1)]!;
  const topX = sx > 0 ? r.x + r.w : sx < 0 ? r.x - 1 : x0;
  const topY = sy > 0 ? r.y + r.h : sy < 0 ? r.y - 1 : y0;
  let to = inside(e, topX, topY) ? e.terrain[topY * w + topX]! : from;
  if (to === from) to = fallbackTo;
  if (to === from) return 'The ramp would rise from a level to the same level: pick another level first';
  const ramp: MapRamp = { ...r, dir, from, to };
  e.ramps = e.ramps.filter((o) => !overlaps(o, r));
  e.ramps.push(ramp);
  for (let y = r.y; y < r.y + r.h; y++) for (let x = r.x; x < r.x + r.w; x++) e.terrain[y * w + x] = from;
  return ramp;
}

/** Cells an object covers (clipped to the map). */
export function objectCells(e: EditMap, o: PlacedObject): number[] {
  const out: number[] = [];
  const def = MAP_OBJECTS[o.type];
  if (!def) return out;
  forEachObjectCell(def, o.x, o.y, o.rot, e.meta.cellSize, (cx, cy) => {
    if (inside(e, cx, cy)) out.push(cy * e.meta.width + cx);
  });
  return out;
}

/** Object center for a placement at cell (x, y): odd footprints sit on a cell center, even ones on its corner. */
export function objectCenter(e: EditMap, type: string, rot: PlacedObject['rot'], x: number, y: number): { x: number; y: number } {
  const def = MAP_OBJECTS[type]!;
  const cs = e.meta.cellSize;
  const s = def.shape;
  const turned = rot === 90 || rot === 270;
  const cw = Math.round((s.kind === 'box' ? (turned ? s.h : s.w) : s.r * 2) / cs);
  const ch = Math.round((s.kind === 'box' ? (turned ? s.w : s.h) : s.r * 2) / cs);
  return { x: cw % 2 ? x + 0.5 : x + 1, y: ch % 2 ? y + 0.5 : y + 1 };
}

/** Places an object if its footprint fits the map; objects it overlaps are replaced. */
export function addObject(e: EditMap, o: PlacedObject): boolean {
  const def = MAP_OBJECTS[o.type];
  if (!def) return false;
  let out = false;
  const cells = new Set<number>();
  forEachObjectCell(def, o.x, o.y, o.rot, e.meta.cellSize, (cx, cy) => {
    if (!inside(e, cx, cy)) out = true;
    else cells.add(cy * e.meta.width + cx);
  });
  if (out || !cells.size) return false;
  e.objects = e.objects.filter((p) => !objectCells(e, p).some((i) => cells.has(i)));
  e.houses = e.houses.filter((h) => !houseCells(e, h).some((i) => cells.has(i)));
  e.objects.push(o);
  return true;
}

// ------------------------------------------------------------- houses (14)

/** Cells of a house footprint (clipped to the map). */
export function houseCells(e: EditMap, h: Rect): number[] {
  const out: number[] = [];
  for (let y = h.y; y < h.y + h.h; y++) for (let x = h.x; x < h.x + h.w; x++) if (inside(e, x, y)) out.push(y * e.meta.width + x);
  return out;
}

/** Index of the house covering cell (x, y), or -1. */
export function houseAt(e: EditMap, x: number, y: number): number {
  return e.houses.findIndex((h) => inRect(h, x, y));
}

/**
 * Places a house filling rect `r` (style + seed): houses and objects it
 * overlaps go, and its cells lose walls / cliffs / holes / zones (the whole
 * footprint is the house). Refused (string) when a side is under MIN_HOUSE_SIDE meters.
 */
export function addHouse(e: EditMap, r: Rect, style: string, seed: number): MapHouse | string {
  if (r.w <= 0 || r.h <= 0) return 'Drag a rectangle for the house';
  if (Math.min(r.w, r.h) * e.meta.cellSize < MIN_HOUSE_SIDE) return `A house needs at least ${MIN_HOUSE_SIDE} m on each side`;
  const house: MapHouse = { x: r.x, y: r.y, w: r.w, h: r.h, style, seed };
  const cells = houseCells(e, r);
  const set = new Set(cells);
  e.houses = e.houses.filter((h) => !overlaps(h, r));
  e.objects = e.objects.filter((o) => !objectCells(e, o).some((i) => set.has(i)));
  e.ramps = e.ramps.filter((p) => !overlaps(p, r));
  for (const i of cells) {
    e.walls[i] = 0;
    e.zones[i] = 0;
  }
  e.houses.push(house);
  return house;
}

/** A fresh house seed (editor-side randomness: not the sim, so Math.random is fine here). */
export function randomHouseSeed(): number {
  return Math.floor(Math.random() * 0x7fffffff);
}

/** Places a house and its mirrored twin (same style and seed: the same height on both sides). */
export function addHouseSym(e: EditMap, r: Rect, style: string, seed: number, mode: SymmetryMode): MapHouse | string {
  const h = addHouse(e, r, style, seed);
  if (typeof h === 'string' || mode === 'none') return h;
  const twin = mirrorHouse(e.meta.width, e.meta.height, h, mode);
  if (!overlaps(twin, h)) addHouse(e, twin, style, seed);
  return h;
}

/** Eraser: walls, zones, ramps, objects and houses on these cells go; the ground level stays. */
export function erase(e: EditMap, cells: readonly number[]): void {
  const set = new Set(cells);
  const w = e.meta.width;
  for (const i of cells) {
    e.walls[i] = 0;
    e.zones[i] = 0;
  }
  e.ramps = e.ramps.filter((r) => {
    for (let y = r.y; y < r.y + r.h; y++) for (let x = r.x; x < r.x + r.w; x++) if (set.has(y * w + x)) return false;
    return true;
  });
  e.objects = e.objects.filter((o) => !objectCells(e, o).some((i) => set.has(i)));
  e.houses = e.houses.filter((h) => !houseCells(e, h).some((i) => set.has(i)));
  e.meta.modeObjects = e.meta.modeObjects.filter((o) => !set.has(o.y * w + o.x));
}

/** The first letter no control point of the map uses ('' when A..Z are all taken). */
export function nextPointLetter(e: EditMap): string {
  const used = new Set(e.meta.modeObjects.flatMap((o) => (o.type === 'point' ? [o.letter] : [])));
  for (const l of POINT_LETTERS) if (!used.has(l)) return l;
  return '';
}

/**
 * Control points (stage 16b): a click on a point removes it, elsewhere puts a
 * new one with the next free letter and `radius` meters (the default is not
 * written); with symmetry a second one goes on the mirrored cell (one point
 * when the mirror is the same cell). Returns the letters placed.
 */
export function placePointSym(e: EditMap, x: number, y: number, mode: SymmetryMode, radius = POINT_RADIUS): string[] {
  if (!inside(e, x, y)) return [];
  const at = e.meta.modeObjects.findIndex((o) => o.type === 'point' && o.x === x && o.y === y);
  if (at >= 0) {
    e.meta.modeObjects.splice(at, 1);
    return [];
  }
  const cells: [number, number][] = [[x, y]];
  if (mode !== 'none') {
    const [mx, my] = mirrorCell(e.meta.width, e.meta.height, x, y, mode);
    if (mx !== x || my !== y) cells.push([mx, my]);
  }
  const placed: string[] = [];
  for (const [cx, cy] of cells) {
    const letter = nextPointLetter(e);
    if (!letter) break;
    // one object per cell: a flag base there gives way
    e.meta.modeObjects = e.meta.modeObjects.filter((o) => !(o.x === cx && o.y === cy));
    e.meta.modeObjects.push({ type: 'point', letter, ...(radius !== POINT_RADIUS ? { radius } : {}), x: cx, y: cy });
    placed.push(letter);
  }
  return placed;
}

/**
 * Puts team `team`'s flag base (capture the flag) on cell (x, y), replacing
 * its old one; with symmetry the other team's base goes on the mirrored cell.
 */
export function placeFlagSym(e: EditMap, team: 0 | 1, x: number, y: number, mode: SymmetryMode): void {
  if (!inside(e, x, y)) return;
  const put = (t: 0 | 1, cx: number, cy: number) => {
    e.meta.modeObjects = e.meta.modeObjects.filter((o) => !(o.type === 'flag' && o.team === t) && !(o.x === cx && o.y === cy));
    e.meta.modeObjects.push({ type: 'flag', team: t, x: cx, y: cy });
  };
  put(team, x, y);
  if (mode !== 'none') {
    const [mx, my] = mirrorCell(e.meta.width, e.meta.height, x, y, mode);
    if (mx !== x || my !== y) put(team === 0 ? 1 : 0, mx, my);
  }
}

/** A copied region: its layers and the ramps / objects / houses fully inside it, relative to its corner. */
export interface Clip {
  w: number;
  h: number;
  terrain: Uint8Array;
  walls: Uint8Array;
  zones: Uint8Array;
  ramps: MapRamp[];
  objects: PlacedObject[];
  houses: MapHouse[];
}

const rampInside = (r: MapRamp, s: Rect) => r.x >= s.x && r.y >= s.y && r.x + r.w <= s.x + s.w && r.y + r.h <= s.y + s.h;
function objectInside(e: EditMap, o: PlacedObject, s: Rect): boolean {
  const cells = objectCells(e, o);
  const w = e.meta.width;
  return cells.length > 0 && cells.every((i) => {
    const x = i % w;
    const y = (i - x) / w;
    return x >= s.x && y >= s.y && x < s.x + s.w && y < s.y + s.h;
  });
}

export function copyRegion(e: EditMap, s: Rect): Clip {
  const n = s.w * s.h;
  const c: Clip = { w: s.w, h: s.h, terrain: new Uint8Array(n), walls: new Uint8Array(n), zones: new Uint8Array(n), ramps: [], objects: [], houses: [] };
  const w = e.meta.width;
  for (let y = 0; y < s.h; y++) {
    for (let x = 0; x < s.w; x++) {
      const i = (s.y + y) * w + s.x + x;
      c.terrain[y * s.w + x] = e.terrain[i]!;
      c.walls[y * s.w + x] = e.walls[i]!;
      c.zones[y * s.w + x] = e.zones[i]!;
    }
  }
  c.ramps = e.ramps.filter((r) => rampInside(r, s)).map((r) => ({ ...r, x: r.x - s.x, y: r.y - s.y }));
  c.objects = e.objects.filter((o) => objectInside(e, o, s)).map((o) => ({ ...o, x: o.x - s.x, y: o.y - s.y }));
  c.houses = e.houses.filter((h) => rampInside(h as unknown as MapRamp, s)).map((h) => ({ ...h, x: h.x - s.x, y: h.y - s.y }));
  return c;
}

/** Clears a region: ground back to level 0, no walls / zones; ramps and objects touching it go. */
export function clearRegion(e: EditMap, s: Rect): void {
  const cells: number[] = [];
  for (let y = s.y; y < s.y + s.h; y++) for (let x = s.x; x < s.x + s.w; x++) cells.push(y * e.meta.width + x);
  erase(e, cells);
  for (const i of cells) e.terrain[i] = 0;
}

/** Pastes a clip with its corner at (x, y); what falls outside the map is dropped. */
export function pasteClip(e: EditMap, c: Clip, x: number, y: number): void {
  const w = e.meta.width;
  const target = rectBetween(e, x, y, x + c.w - 1, y + c.h - 1);
  e.ramps = e.ramps.filter((r) => !overlaps(r, target));
  for (let cy = 0; cy < c.h; cy++) {
    for (let cx = 0; cx < c.w; cx++) {
      if (!inside(e, x + cx, y + cy)) continue;
      const i = (y + cy) * w + x + cx;
      e.terrain[i] = c.terrain[cy * c.w + cx]!;
      e.walls[i] = c.walls[cy * c.w + cx]!;
      e.zones[i] = c.zones[cy * c.w + cx]!;
    }
  }
  for (const r of c.ramps) {
    const moved = { ...r, x: r.x + x, y: r.y + y };
    if (moved.x >= 0 && moved.y >= 0 && moved.x + moved.w <= w && moved.y + moved.h <= e.meta.height) e.ramps.push(moved);
  }
  for (const o of c.objects) addObject(e, { ...o, x: o.x + x, y: o.y + y });
  for (const h of c.houses) {
    const r = { x: h.x + x, y: h.y + y, w: h.w, h: h.h };
    if (r.x >= 0 && r.y >= 0 && r.x + r.w <= w && r.y + r.h <= e.meta.height) addHouse(e, r, h.style, h.seed);
  }
}

/** Removes a level: cells / ramps on it fall back to `to` (lower indexes shift down). */
export function removeLevel(e: EditMap, level: number): void {
  if (e.meta.levels.length <= 1) return;
  e.meta.levels.splice(level, 1);
  const map = (l: number) => (l === level ? Math.max(0, level - 1) : l > level ? l - 1 : l);
  for (let i = 0; i < e.terrain.length; i++) e.terrain[i] = map(e.terrain[i]!);
  e.ramps = e.ramps.map((r) => ({ ...r, from: map(r.from), to: map(r.to) })).filter((r) => r.from !== r.to);
}

// --- map size ---

/** Resize anchor (as in image editors): 0 = left / top, 1 = center, 2 = right / bottom. The content sticks to it. */
export interface Anchor {
  x: 0 | 1 | 2;
  y: 0 | 1 | 2;
}

/** New bounds (in current cell coordinates, may start below 0) for a `w`×`h` map anchored at `a`. */
export function anchoredRect(e: EditMap, w: number, h: number, a: Anchor): Rect {
  const dw = w - e.meta.width;
  const dh = h - e.meta.height;
  const x = a.x === 0 ? 0 : a.x === 1 ? Math.floor(dw / 2) : dw;
  const y = a.y === 0 ? 0 : a.y === 1 ? Math.floor(dh / 2) : dh;
  return { x: -x, y: -y, w, h };
}

const onBorder = (x: number, y: number, w: number, h: number) => x === 0 || y === 0 || x === w - 1 || y === h - 1;

/** Every border cell is a cliff: the map has an outer cliff frame (the one auto-frame moves). */
export function hasFrame(e: EditMap): boolean {
  const { width: w, height: h } = e.meta;
  for (let x = 0; x < w; x++) if (e.walls[x] !== FRAME || e.walls[(h - 1) * w + x] !== FRAME) return false;
  for (let y = 0; y < h; y++) if (e.walls[y * w] !== FRAME || e.walls[y * w + w - 1] !== FRAME) return false;
  return true;
}

/** Puts / removes the cliff ring on the border (the «Без обмежувачів» switch); `on`: ring of cliffs, else plain ground. */
export function setFrame(e: EditMap, on: boolean): void {
  const { width: w, height: h } = e.meta;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!onBorder(x, y, w, h)) continue;
      const i = y * w + x;
      if (on) e.walls[i] = FRAME;
      else if (e.walls[i] === FRAME) e.walls[i] = 0;
    }
  }
  if (on) e.houses = e.houses.filter((hs) => !(hs.x === 0 || hs.y === 0 || hs.x + hs.w === w || hs.y + hs.h === h));
}

function forObjectCells(e: EditMap, o: PlacedObject, fn: (x: number, y: number) => void): boolean {
  const def = MAP_OBJECTS[o.type];
  if (!def) return false;
  forEachObjectCell(def, o.x, o.y, o.rot, e.meta.cellSize, fn);
  return true;
}

const inRect = (r: Rect, x: number, y: number) => x >= r.x && y >= r.y && x < r.x + r.w && y < r.y + r.h;

/** Whether a cell holds something (a level above 0, a wall, a spawn zone); with `frame`, border cells are the frame, not content. */
function cellHasContent(e: EditMap, x: number, y: number, frame: boolean): boolean {
  const { width: w, height: h } = e.meta;
  if (frame && onBorder(x, y, w, h)) return false;
  const i = y * w + x;
  return e.terrain[i] !== 0 || e.zones[i] !== 0 || e.walls[i] !== 0;
}

/** What a resize to `r` would cut away (cells as current indices, for highlighting). */
export interface ResizeLoss {
  cells: number[];
  ramps: MapRamp[];
  objects: PlacedObject[];
  houses: MapHouse[];
  points: number;
}

export function resizeLoss(e: EditMap, r: Rect, autoFrame: boolean): ResizeLoss {
  const frame = autoFrame && hasFrame(e);
  const { width: w, height: h } = e.meta;
  const out: ResizeLoss = { cells: [], ramps: [], objects: [], houses: [], points: 0 };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (!inRect(r, x, y) && cellHasContent(e, x, y, frame)) out.cells.push(y * w + x);
  out.ramps = e.ramps.filter((p) => !(inRect(r, p.x, p.y) && inRect(r, p.x + p.w - 1, p.y + p.h - 1)));
  out.objects = e.objects.filter((o) => {
    let cut = false;
    forObjectCells(e, o, (x, y) => {
      if (!inRect(r, x, y)) cut = true;
    });
    return cut;
  });
  out.houses = e.houses.filter((p) => !(inRect(r, p.x, p.y) && inRect(r, p.x + p.w - 1, p.y + p.h - 1)));
  out.points = [...e.meta.targets, ...e.meta.allies, ...e.meta.modeObjects].filter((p) => !inRect(r, p.x, p.y)).length;
  return out;
}

export const lossCount = (l: ResizeLoss) => l.cells.length + l.ramps.length + l.objects.length + l.houses.length + l.points;

/**
 * Resizes the map to the bounds `r` (current cell coordinates; a negative
 * corner adds cells left / top). Everything moves together: layers, ramps,
 * objects, targets; what falls outside goes, new cells are the lowest level,
 * empty. With `autoFrame` and an outer wall frame, the frame moves to the new
 * edge (inner walls stay). Returns the content shift (to move view / Тур).
 */
export function resizeMap(e: EditMap, r: Rect, autoFrame: boolean): { dx: number; dy: number } {
  const frame = autoFrame && hasFrame(e);
  const { width: ow, height: oh } = e.meta;
  if (frame) {
    for (let y = 0; y < oh; y++) for (let x = 0; x < ow; x++) if (onBorder(x, y, ow, oh)) e.walls[y * ow + x] = 0;
  }
  const n = r.w * r.h;
  const t = new Uint8Array(n);
  const wl = new Uint8Array(n);
  const z = new Uint8Array(n);
  for (let y = 0; y < r.h; y++) {
    const oy = y + r.y;
    if (oy < 0 || oy >= oh) continue;
    for (let x = 0; x < r.w; x++) {
      const ox = x + r.x;
      if (ox < 0 || ox >= ow) continue;
      t[y * r.w + x] = e.terrain[oy * ow + ox]!;
      wl[y * r.w + x] = e.walls[oy * ow + ox]!;
      z[y * r.w + x] = e.zones[oy * ow + ox]!;
    }
  }
  const dx = 0 - r.x;
  const dy = 0 - r.y;
  e.terrain = t;
  e.walls = wl;
  e.zones = z;
  e.meta.width = r.w;
  e.meta.height = r.h;
  e.ramps = e.ramps.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy })).filter((p) => p.x >= 0 && p.y >= 0 && p.x + p.w <= r.w && p.y + p.h <= r.h);
  e.objects = e.objects
    .map((o) => ({ ...o, x: o.x + dx, y: o.y + dy }))
    .filter((o) => {
      let ok = true;
      const known = forObjectCells(e, o, (x, y) => {
        if (!inside(e, x, y)) ok = false;
      });
      return known && ok;
    });
  e.houses = e.houses.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy })).filter((p) => p.x >= 0 && p.y >= 0 && p.x + p.w <= r.w && p.y + p.h <= r.h);
  const movePoints = (pts: { x: number; y: number }[]) => pts.map((p) => ({ x: p.x + dx, y: p.y + dy })).filter((p) => inside(e, p.x, p.y));
  e.meta.targets = movePoints(e.meta.targets);
  e.meta.allies = movePoints(e.meta.allies);
  e.meta.modeObjects = e.meta.modeObjects.map((o) => ({ ...o, x: o.x + dx, y: o.y + dy })).filter((o) => inside(e, o.x, o.y));
  if (frame) {
    for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) if (onBorder(x, y, r.w, r.h)) e.walls[y * r.w + x] = FRAME;
  }
  return { dx, dy };
}

/**
 * Bounds that take in cell (x, y) (a stroke outside the map), plus one cell
 * for the frame when `frame`; null when the cell is inside or the map would
 * pass `maxSide`.
 */
export function growRect(e: EditMap, x: number, y: number, frame: boolean, maxSide: number): Rect | null {
  if (inside(e, x, y)) return null;
  const m = frame ? 1 : 0;
  const x0 = Math.min(0, x - m);
  const y0 = Math.min(0, y - m);
  const x1 = Math.max(e.meta.width - 1, x + m);
  const y1 = Math.max(e.meta.height - 1, y + m);
  const r = { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
  return r.w > maxSide || r.h > maxSide ? null : r;
}

/**
 * «Crop to content»: the bounds of everything on the map (levels above 0,
 * walls, zones, ramps, objects, targets), plus a ring for the frame when
 * auto-frame applies, grown evenly to `minSide`. Null for an empty map.
 */
export function contentRect(e: EditMap, autoFrame: boolean, minSide: number): Rect | null {
  const frame = autoFrame && hasFrame(e);
  const { width: w, height: h } = e.meta;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  const add = (x: number, y: number) => {
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (cellHasContent(e, x, y, frame)) add(x, y);
  for (const r of e.ramps) {
    add(r.x, r.y);
    add(r.x + r.w - 1, r.y + r.h - 1);
  }
  for (const o of e.objects) forObjectCells(e, o, add);
  for (const hs of e.houses) {
    add(hs.x, hs.y);
    add(hs.x + hs.w - 1, hs.y + hs.h - 1);
  }
  for (const p of [...e.meta.targets, ...e.meta.allies, ...e.meta.modeObjects]) add(p.x, p.y);
  if (x0 === Infinity) return null;
  if (frame) {
    x0--;
    y0--;
    x1++;
    y1++;
  }
  const r = { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
  if (r.w < minSide) {
    r.x -= Math.floor((minSide - r.w) / 2);
    r.w = minSide;
  }
  if (r.h < minSide) {
    r.y -= Math.floor((minSide - r.h) / 2);
    r.h = minSide;
  }
  return r;
}

/** A tool used at cell (x, y) outside the map: grows it to take that cell in (see `growRect`). Null when it may not grow. */
export function growToCell(e: EditMap, x: number, y: number, autoFrame: boolean, maxSide: number): { dx: number; dy: number } | null {
  if (inside(e, x, y)) return { dx: 0, dy: 0 };
  const r = growRect(e, x, y, autoFrame && hasFrame(e), maxSide);
  return r ? resizeMap(e, r, autoFrame) : null;
}

// ------------------------------------------------------------- symmetry (13b)

/** Mirrored copies of `cells` (cells that are their own mirror are left out). */
export function mirrorCells(e: EditMap, cells: readonly number[], mode: SymmetryMode): number[] {
  if (mode === 'none') return [];
  const { width: w, height: h } = e.meta;
  const out: number[] = [];
  for (const i of cells) {
    const x = i % w;
    const [mx, my] = mirrorCell(w, h, x, (i - x) / w, mode);
    const j = my * w + mx;
    if (j !== i) out.push(j);
  }
  return out;
}

/** A brush dab / eraser stroke with its mirrored twin (zones swap teams there). */
export function paintSym(e: EditMap, layer: Layer, cells: readonly number[], value: number, mode: SymmetryMode): void {
  paint(e, layer, cells, value);
  paint(e, layer, mirrorCells(e, cells, mode), layer === 'zones' ? mirrorZone(value) : value);
}

export function eraseSym(e: EditMap, cells: readonly number[], mode: SymmetryMode): void {
  erase(e, [...cells, ...mirrorCells(e, cells, mode)]);
}

/** Flood fill at (x, y) and at its mirror (zones: the other team there). */
export function fillSym(e: EditMap, layer: Layer, x: number, y: number, value: number, mode: SymmetryMode): number {
  let n = fill(e, layer, x, y, value);
  if (mode !== 'none' && inside(e, x, y)) {
    const [mx, my] = mirrorCell(e.meta.width, e.meta.height, x, y, mode);
    n += fill(e, layer, mx, my, layer === 'zones' ? mirrorZone(value) : value);
  }
  return n;
}

/** Puts a ready ramp on the map: ramps it overlaps go, its cells get the foot level. */
export function placeRamp(e: EditMap, r: MapRamp): void {
  const w = e.meta.width;
  e.ramps = e.ramps.filter((o) => !overlaps(o, r));
  e.ramps.push(r);
  for (let y = r.y; y < r.y + r.h; y++) for (let x = r.x; x < r.x + r.w; x++) e.terrain[y * w + x] = r.from;
}

/** After `addRamp` placed `r`: its mirrored twin too (unless the ramp is its own mirror or overlaps it). */
export function addRampTwin(e: EditMap, r: MapRamp, mode: SymmetryMode): MapRamp | null {
  if (mode === 'none') return null;
  const twin = mirrorRamp(e.meta.width, e.meta.height, r, mode);
  if (sameRamp(twin, r) || overlaps(twin, r)) return null;
  placeRamp(e, twin);
  return twin;
}

/** Places an object and its mirrored twin; false if the first one doesn't fit. */
export function addObjectSym(e: EditMap, o: PlacedObject, mode: SymmetryMode): boolean {
  if (!addObject(e, o)) return false;
  if (mode === 'none') return true;
  const twin = mirrorObject(e.meta.width, e.meta.height, o, mode);
  const cells = new Set(objectCells(e, o));
  // Its own mirror (an object on the axis / center): one is enough.
  if (objectCells(e, twin).some((i) => cells.has(i))) return true;
  addObject(e, twin);
  return true;
}
