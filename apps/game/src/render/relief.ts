import * as THREE from 'three';
import {
  CELL_WALL,
  cellSurfaceAt,
  ENV_LAYERS,
  isVoidCell,
  surfCode,
  SURF_PATCHES,
  WALL_CLIFF,
  WALL_PLAIN,
  type EnvLayer,
  type GridMap,
} from '@tanks/shared';
import { SKY_HORIZON } from './sky';

/**
 * Stage 14 map relief, all procedural and deterministic (noise from world
 * coordinates, so the same map always looks the same and neighbouring faces
 * share their corners): plain walls with uneven edges, cliff ledges with a
 * grass top (continued past the map edge so the world has no visible cut),
 * and rock drops under holes / open map edges that fade into the fog.
 *
 * Every displacement goes INTO the solid side (wall / cliff / ground), never
 * over a cell a tank may drive on: collisions stay on the grid. Output is
 * non-indexed geometry with the attributes of the map meshes (position,
 * normal, uv, color, surf), merged into the wall mesh by the caller (no extra
 * draw calls). Model space: sim (x, y) → three (x, z), up = +y.
 */

const ENV = Object.fromEntries(ENV_LAYERS.map((id) => [id, surfCode(ENV_LAYERS, id)])) as Record<EnvLayer, number>;

/** Drops under holes / open edges reach this far below the ground (then the fog color has taken over). */
export const VOID_DROP = 28;
/** Cliff tops continue this far past the map edge, meters... */
export const CLIFF_SKIRT = 36;
/** ...rising by up to this much at the far end (hills, not a cut). */
const SKIRT_RISE = 7;
/** Plain walls: inset of uneven edges and depth of chips at the top (meters). */
const WALL_INSET = 0.06;
const WALL_CHIP = 0.22;

/** Wall face rows (fraction of the height) and how much each row may be displaced. */
const WALL_ROWS = [0, 0.5, 1];
const WALL_ENV = [0.4, 1, 1];
const CLIFF_ROWS = [0, 0.14, 0.36, 0.58, 0.8, 1];
const CLIFF_ENV = [0, 0.9, 1, 0.7, 1, 0];
const DROP_ROWS = [0, 0.1, 0.3, 0.55, 1];
const DROP_ENV = [0, 0.9, 1, 1, 1];

/** Integer hash → [0, 1). */
function hash3(x: number, y: number, z: number): number {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(z | 0, 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Noise of a world point (quantized to cm, so shared vertices agree exactly). */
const noise = (x: number, y: number, z: number, salt: number) => hash3(Math.round(x * 100) + salt * 7919, Math.round(y * 100), Math.round(z * 100));

const SIDES: readonly [number, number][] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

export class Geo {
  readonly pos: number[] = [];
  readonly nrm: number[] = [];
  readonly col: number[] = [];
  readonly srf: number[] = [];
  private readonly a = new THREE.Vector3();
  private readonly b = new THREE.Vector3();
  private readonly c = new THREE.Vector3();

  /** Triangle a → b → c (counter-clockwise seen from the front), per-vertex colors, surf (A, B, mix). */
  tri(p: number[], q: number[], r: number[], cp: THREE.Color, cq: THREE.Color, cr: THREE.Color, s: readonly number[]): void {
    this.a.set(q[0]! - p[0]!, q[1]! - p[1]!, q[2]! - p[2]!);
    this.b.set(r[0]! - p[0]!, r[1]! - p[1]!, r[2]! - p[2]!);
    this.c.crossVectors(this.a, this.b).normalize();
    for (const [v, c] of [
      [p, cp],
      [q, cq],
      [r, cr],
    ] as const) {
      this.pos.push(v[0]!, v[1]!, v[2]!);
      this.nrm.push(this.c.x, this.c.y, this.c.z);
      this.col.push(c.r, c.g, c.b);
      this.srf.push(s[0]!, s[1] ?? 0, s[2] ?? 0);
    }
  }

  quad(p0: number[], p1: number[], p2: number[], p3: number[], c0: THREE.Color, c1: THREE.Color, c2: THREE.Color, c3: THREE.Color, s: readonly number[]): void {
    this.tri(p0, p1, p2, c0, c1, c2, s);
    this.tri(p0, p2, p3, c0, c2, c3, s);
  }

  build(): THREE.BufferGeometry | null {
    if (!this.pos.length) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nrm, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array((this.pos.length / 3) * 2), 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute('surf', new THREE.Float32BufferAttribute(this.srf, 3));
    g.computeBoundingSphere();
    return g;
  }
}

type Solid = (cx: number, cy: number) => boolean;

/**
 * Direction into the solid side at grid corner (ix, iy): the mean of the
 * vectors to the centers of the solid cells around it (straight into a wall
 * along a flat face, diagonal at corners). Same answer for every face that
 * meets there, so their displaced corners coincide.
 */
function cornerInward(solid: Solid, ix: number, iy: number, out: [number, number]): [number, number] {
  let dx = 0;
  let dy = 0;
  for (const [ox, oy] of [
    [-1, -1],
    [0, -1],
    [-1, 0],
    [0, 0],
  ] as const) {
    if (!solid(ix + ox, iy + oy)) continue;
    dx += ox + 0.5;
    dy += oy + 0.5;
  }
  const l = Math.hypot(dx, dy);
  out[0] = l > 1e-6 ? dx / l : 0;
  out[1] = l > 1e-6 ? dy / l : 0;
  return out;
}

interface FaceStyle {
  rows: readonly number[];
  env: readonly number[];
  /** Max displacement into the solid side, meters. */
  inset: number;
  /** Horizontal segments per meter of edge (at least 1 per face). */
  perMeter: number;
  salt: number;
  color: (y01: number, out: THREE.Color, x: number, z: number) => THREE.Color;
  surf: readonly number[];
}

const corner: [number, number] = [0, 0];

/**
 * A vertical face along the cell edge a → b (sim coords), seen from the
 * open side; `low*` / `top*` = its bottom / top height at a and b. Vertices
 * move into the solid side by noise × style.inset × the row's envelope.
 */
function face(geo: Geo, solid: Solid, cs: number, ax: number, ay: number, bx: number, by: number, lowA: number, lowB: number, topA: number, topB: number, st: FaceStyle): void {
  const len = Math.hypot(bx - ax, by - ay);
  const segs = Math.max(1, Math.round(len * st.perMeter));
  // Inward normal of the face (into the solid cell): (a → b) turned so it points away from the open side.
  const ex = (bx - ax) / len;
  const ey = (by - ay) / len;
  const inX = ey;
  const inY = -ex;
  const rows = st.rows;
  const grid: number[][][] = [];
  const cols: THREE.Color[][] = [];
  for (let u = 0; u <= segs; u++) {
    const t = u / segs;
    const px = ax + (bx - ax) * t;
    const py = ay + (by - ay) * t;
    const low = lowA + (lowB - lowA) * t;
    const top = topA + (topB - topA) * t;
    let dx = inX;
    let dy = inY;
    if (u === 0 || u === segs) {
      cornerInward(solid, Math.round(px / cs), Math.round(py / cs), corner);
      dx = corner[0];
      dy = corner[1];
    }
    const column: number[][] = [];
    const ccol: THREE.Color[] = [];
    for (let v = 0; v < rows.length; v++) {
      const y = low + (top - low) * rows[v]!;
      const k = st.inset * st.env[v]! * (0.15 + 0.85 * noise(px, y, py, st.salt));
      column.push([px + dx * k, y, py + dy * k]);
      ccol.push(st.color(rows[v]!, new THREE.Color(), px, py));
    }
    grid.push(column);
    cols.push(ccol);
  }
  for (let u = 0; u < segs; u++) {
    for (let v = 0; v < rows.length - 1; v++) {
      const p0 = grid[u]![v]!;
      const p1 = grid[u + 1]![v]!;
      const p2 = grid[u + 1]![v + 1]!;
      const p3 = grid[u]![v + 1]!;
      // three's x = sim x, three's z = sim y
      geo.quad(sw(p0), sw(p1), sw(p2), sw(p3), cols[u]![v]!, cols[u + 1]![v]!, cols[u + 1]![v + 1]!, cols[u]![v + 1]!, st.surf);
    }
  }
}

/** [simX, up, simY] → three [x, y, z]. */
const sw = (p: number[]) => [p[0]!, p[1]!, p[2]!];

/** Edge of cell (cx, cy) toward neighbour (dx, dy), ordered so the face looks at the neighbour. */
function edgeOf(cx: number, cy: number, dx: number, dy: number, cs: number): [number, number, number, number] {
  const x0 = cx * cs;
  const x1 = x0 + cs;
  const y0 = cy * cs;
  const y1 = y0 + cs;
  if (dx > 0) return [x1, y1, x1, y0];
  if (dx < 0) return [x0, y0, x0, y1];
  if (dy > 0) return [x0, y1, x1, y1];
  return [x1, y0, x0, y0];
}

const inMap = (map: GridMap, cx: number, cy: number) => cx >= 0 && cy >= 0 && cx < map.width && cy < map.height;
const kindAt = (map: GridMap, cx: number, cy: number, kind: number) =>
  inMap(map, cx, cy) && map.cells[cy * map.width + cx] === CELL_WALL && map.wallKind[cy * map.width + cx] === kind;

/** Ground height where a face of a solid cell meets neighbour (nx, ny) at point (x, y); void → the solid's own floor. */
function lowAt(map: GridMap, cx: number, cy: number, nx: number, ny: number, x: number, y: number): number {
  if (isVoidCell(map, nx, ny) || !inMap(map, nx, ny)) return map.floor[cy * map.width + cx]!;
  if (map.cells[ny * map.width + nx] === CELL_WALL) return Math.max(map.floor[ny * map.width + nx]!, map.floor[cy * map.width + cx]!);
  return cellSurfaceAt(map, nx, ny, x, y);
}

const tmp = new THREE.Color();

// ------------------------------------------------------------------ plain walls

const WALL_COLOR = new THREE.Color(0x9a8f7d);
const WALL_BORDER = new THREE.Color(0x6e6a63);

/**
 * Plain walls (`#`) with uneven edges: faces toward open cells get a few
 * centimeters of displacement into the wall, the top corners random chips
 * (shared between neighbouring wall cells), the top a wall-top texture.
 */
export function buildWallReliefGeometry(map: GridMap): THREE.BufferGeometry | null {
  const cs = map.cellSize;
  const geo = new Geo();
  const plain: Solid = (cx, cy) => (inMap(map, cx, cy) ? kindAt(map, cx, cy, WALL_PLAIN) : !map.openEdges);
  /** Faces toward these neighbours stay hidden (inside walls / cliffs). */
  const hides: Solid = (cx, cy) => plain(cx, cy) || kindAt(map, cx, cy, WALL_CLIFF);
  const chip = (ix: number, iy: number) => {
    const n = hash3(ix * 3 + 11, iy * 5 + 7, 41);
    return n > 0.62 ? (n - 0.62) / 0.38 * WALL_CHIP : 0;
  };
  for (let cy = 0; cy < map.height; cy++) {
    for (let cx = 0; cx < map.width; cx++) {
      if (!kindAt(map, cx, cy, WALL_PLAIN)) continue;
      const i = cy * map.width + cx;
      const top = map.heights[i]!;
      const border = cx === 0 || cy === 0 || cx === map.width - 1 || cy === map.height - 1;
      const base = (border ? WALL_BORDER : WALL_COLOR).clone().multiplyScalar(1 + (hash3(cx * 7, cy * 13, 3) - 0.5) * 0.18);
      const tops = [chip(cx, cy), chip(cx + 1, cy), chip(cx + 1, cy + 1), chip(cx, cy + 1)].map((c) => top - c);
      const x0 = cx * cs;
      const x1 = x0 + cs;
      const y0 = cy * cs;
      const y1 = y0 + cs;
      const topStyle = [ENV.wall_top, ENV.wall_top_2, SURF_PATCHES];
      const top0 = base.clone().multiplyScalar(1.05);
      geo.quad([x0, tops[0]!, y0], [x0, tops[3]!, y1], [x1, tops[2]!, y1], [x1, tops[1]!, y0], top0, top0, top0, top0, topStyle);
      const st: FaceStyle = {
        rows: WALL_ROWS,
        env: WALL_ENV,
        inset: WALL_INSET,
        perMeter: 1,
        salt: 1,
        color: (_y, out) => out.copy(base),
        surf: [ENV.wall_brick],
      };
      for (const [dx, dy] of SIDES) {
        const nx = cx + dx;
        const ny = cy + dy;
        if (hides(nx, ny)) continue;
        const [ax, ay, bx, by] = edgeOf(cx, cy, dx, dy, cs);
        const ta = cornerTop(tops, cx, cy, ax, ay, cs);
        const tb = cornerTop(tops, cx, cy, bx, by, cs);
        const la = Math.min(ta, lowAt(map, cx, cy, nx, ny, ax, ay));
        const lb = Math.min(tb, lowAt(map, cx, cy, nx, ny, bx, by));
        face(geo, plain, cs, ax, ay, bx, by, la, lb, ta, tb, st);
        // Under a wall next to a hole / the open void: rock down into the fog.
        if (isVoidCell(map, nx, ny)) dropFace(geo, plain, cs, ax, ay, bx, by, la, lb, 2);
      }
    }
  }
  return geo.build();
}

/** Top height at a cell corner from the 4 corner tops [x0y0, x1y0, x1y1, x0y1]. */
function cornerTop(tops: number[], cx: number, cy: number, x: number, y: number, cs: number): number {
  const right = Math.round(x / cs) > cx;
  const down = Math.round(y / cs) > cy;
  return tops[right ? (down ? 2 : 1) : down ? 3 : 0]!;
}

// ------------------------------------------------------------------ rock drops

const ROCK = new THREE.Color(0x857c70);
const ROCK_DARK = new THREE.Color(0x6f675d);
const FOG = new THREE.Color(SKY_HORIZON);
const ROCK_SURF = [ENV.cliff, ENV.cliff_2, SURF_PATCHES] as const;

/** A rock face from the given top heights down VOID_DROP meters, fading into the fog color with depth. */
function dropFace(geo: Geo, solid: Solid, cs: number, ax: number, ay: number, bx: number, by: number, topA: number, topB: number, salt: number): void {
  face(geo, solid, cs, ax, ay, bx, by, topA - VOID_DROP, topB - VOID_DROP, topA, topB, {
    rows: DROP_ROWS,
    env: DROP_ENV,
    inset: Math.min(0.45, cs * 0.35),
    perMeter: 0.9,
    salt,
    color: (y01, out, x, z) => {
      out.copy(ROCK).lerp(ROCK_DARK, noise(x, 0, z, 9));
      // y01 = 0 at the bottom: fog takes over toward the depths
      return out.lerp(FOG, Math.pow(1 - y01, 1.3) * 0.95);
    },
    surf: ROCK_SURF,
  });
}

/**
 * Edges of holes and of an open-edged map: from every ground cell (and the
 * floor of walls / objects / houses next to them) a jagged rock face goes down
 * into the fog. Cliff cells next to a hole are handled by the cliff builder.
 */
export function buildVoidEdgeGeometry(map: GridMap): THREE.BufferGeometry | null {
  const cs = map.cellSize;
  const geo = new Geo();
  const ground: Solid = (cx, cy) => !isVoidCell(map, cx, cy);
  for (let cy = 0; cy < map.height; cy++) {
    for (let cx = 0; cx < map.width; cx++) {
      const i = cy * map.width + cx;
      if (isVoidCell(map, cx, cy) || kindAt(map, cx, cy, WALL_CLIFF) || kindAt(map, cx, cy, WALL_PLAIN)) continue;
      const solidCell = map.cells[i] === CELL_WALL;
      for (const [dx, dy] of SIDES) {
        if (!isVoidCell(map, cx + dx, cy + dy)) continue;
        const [ax, ay, bx, by] = edgeOf(cx, cy, dx, dy, cs);
        const ta = solidCell ? map.floor[i]! : cellSurfaceAt(map, cx, cy, ax, ay);
        const tb = solidCell ? map.floor[i]! : cellSurfaceAt(map, cx, cy, bx, by);
        dropFace(geo, ground, cs, ax, ay, bx, by, ta, tb, 3);
      }
    }
  }
  return geo.build();
}

// ------------------------------------------------------------------ cliffs

const GRASS = new THREE.Color(0x7d8f5a);
const GRASS_B = new THREE.Color(0x748652);
const GRASS_SURF = [ENV.grass, ENV.dirt, 0.15] as const;

/**
 * Cliff ledges (`^`): a grass top at the sim height, steep jagged rock faces
 * down to the ground next to them (or into the fog over a hole), and along
 * the map edge the top continues CLIFF_SKIRT meters outward, rising into
 * hills, so the world never shows its edge.
 */
export function buildCliffGeometry(map: GridMap): THREE.BufferGeometry | null {
  const cs = map.cellSize;
  const geo = new Geo();
  const cliff: Solid = (cx, cy) => (inMap(map, cx, cy) ? kindAt(map, cx, cy, WALL_CLIFF) : !map.openEdges && edgeCliff(map, cx, cy));
  const grass = (x: number, z: number) => tmp.copy((Math.floor(x / cs) + Math.floor(z / cs)) % 2 ? GRASS : GRASS_B).multiplyScalar(0.94 + noise(x, 0, z, 5) * 0.1).clone();
  for (let cy = 0; cy < map.height; cy++) {
    for (let cx = 0; cx < map.width; cx++) {
      if (!kindAt(map, cx, cy, WALL_CLIFF)) continue;
      const i = cy * map.width + cx;
      const top = map.heights[i]!;
      const x0 = cx * cs;
      const x1 = x0 + cs;
      const y0 = cy * cs;
      const y1 = y0 + cs;
      const g = grass(x0, y0);
      geo.quad([x0, top, y0], [x0, top, y1], [x1, top, y1], [x1, top, y0], g, g, g, g, GRASS_SURF);
      for (const [dx, dy] of SIDES) {
        const nx = cx + dx;
        const ny = cy + dy;
        if (cliff(nx, ny) && (!inMap(map, nx, ny) || map.heights[ny * map.width + nx]! >= top - 0.01)) continue;
        const [ax, ay, bx, by] = edgeOf(cx, cy, dx, dy, cs);
        if (!inMap(map, nx, ny) && !map.openEdges) continue; // the skirt continues the top outward
        const voidSide = isVoidCell(map, nx, ny);
        const la = voidSide ? map.floor[i]! : Math.min(top, lowAt(map, cx, cy, nx, ny, ax, ay));
        const lb = voidSide ? map.floor[i]! : Math.min(top, lowAt(map, cx, cy, nx, ny, bx, by));
        if (top - Math.max(la, lb) > 0.01) {
          face(geo, cliff, cs, ax, ay, bx, by, la, lb, top, top, {
            rows: CLIFF_ROWS,
            env: CLIFF_ENV,
            inset: Math.min(0.7, cs * 0.48),
            perMeter: 1,
            salt: 4,
            color: (y01, out, x, z) => out.copy(ROCK).lerp(ROCK_DARK, noise(x, y01, z, 8) * 0.8).multiplyScalar(0.92 + y01 * 0.12),
            surf: ROCK_SURF,
          });
        }
        if (voidSide) dropFace(geo, cliff, cs, ax, ay, bx, by, la, lb, 6);
      }
    }
  }
  if (!map.openEdges) skirt(map, geo);
  return geo.build();
}

/** Out-of-bounds cell next to a border cliff (the skirt continues it). */
function edgeCliff(map: GridMap, cx: number, cy: number): boolean {
  const x = Math.min(map.width - 1, Math.max(0, cx));
  const y = Math.min(map.height - 1, Math.max(0, cy));
  return kindAt(map, x, y, WALL_CLIFF);
}

/**
 * Outward continuation of the border cliffs: per border cell one strip of
 * two quads (flat, then rising into a hill), corners as squares, rock steps
 * where neighbouring strips differ in height.
 */
function skirt(map: GridMap, geo: Geo): void {
  const cs = map.cellSize;
  const W = map.width * cs;
  const H = map.height * cs;
  const L = CLIFF_SKIRT;
  const flat = L * 0.35;
  // Smooth value noise along the outline (x + z runs along every border), knots every 9 m: rolling hills, no spikes.
  const knot = (k: number) => hash3(k, 12, 77);
  const rise = (x: number, z: number) => {
    const t = (x + z) / 9;
    const k = Math.floor(t);
    const f = t - k;
    const s = f * f * (3 - 2 * f);
    return SKIRT_RISE * (0.45 + 0.55 * (knot(k) + (knot(k + 1) - knot(k)) * s));
  };
  const hAt = (cx: number, cy: number) => (kindAt(map, cx, cy, WALL_CLIFF) ? map.heights[cy * map.width + cx]! : NaN);
  const color = (x: number, z: number, far: number) =>
    new THREE.Color()
      .copy((Math.floor(x / 2) + Math.floor(z / 2)) % 2 ? GRASS : GRASS_B)
      .multiplyScalar(0.94 + noise(x, 0, z, 5) * 0.1)
      .lerp(FOG, far * 0.25);
  /** Strip outward from edge a → b (on the map border) along unit (ox, oz). */
  const strip = (ax: number, az: number, bx: number, bz: number, ox: number, oz: number, h: number) => {
    const p = (x: number, z: number, d: number) => [x + ox * d, d <= flat ? h : h + (d === L ? rise(x + ox * d, z + oz * d) : 0), z + oz * d];
    const a0 = [ax, h, az];
    const b0 = [bx, h, bz];
    const a1 = p(ax, az, flat);
    const b1 = p(bx, bz, flat);
    const a2 = p(ax, az, L);
    const b2 = p(bx, bz, L);
    const c0 = color(ax, az, 0);
    const c1 = color(ax + ox * flat, az + oz * flat, 0.3);
    const c2 = color(ax + ox * L, az + oz * L, 1);
    // order so the top faces up: (a0, a1, b1, b0) is counter-clockwise from above for outward = left of a → b
    quadUp(geo, a0, a1, b1, b0, c0, c1, c1, c0);
    quadUp(geo, a1, a2, b2, b1, c1, c2, c2, c1);
  };
  for (let cx = 0; cx < map.width; cx++) {
    const top = hAt(cx, 0);
    if (!Number.isNaN(top)) strip(cx * cs, 0, (cx + 1) * cs, 0, 0, -1, top);
    const bot = hAt(cx, map.height - 1);
    if (!Number.isNaN(bot)) strip(cx * cs, H, (cx + 1) * cs, H, 0, 1, bot);
  }
  for (let cy = 0; cy < map.height; cy++) {
    const l = hAt(0, cy);
    if (!Number.isNaN(l)) strip(0, cy * cs, 0, (cy + 1) * cs, -1, 0, l);
    const r = hAt(map.width - 1, cy);
    if (!Number.isNaN(r)) strip(W, cy * cs, W, (cy + 1) * cs, 1, 0, r);
  }
  // corners: L × L at the corner cell's height, as 2 × 2 quads whose edges match the strips next to them
  const ds = [0, flat, L];
  for (const [cx, cy, sx, sz] of [
    [0, 0, -1, -1],
    [map.width - 1, 0, 1, -1],
    [0, map.height - 1, -1, 1],
    [map.width - 1, map.height - 1, 1, 1],
  ] as const) {
    const h = hAt(cx, cy);
    if (Number.isNaN(h)) continue;
    const x = sx < 0 ? 0 : W;
    const z = sz < 0 ? 0 : H;
    const vert = (i: number, j: number) => {
      const px = x + sx * ds[i]!;
      const pz = z + sz * ds[j]!;
      return [px, Math.max(i, j) === 2 ? h + rise(px, pz) : h, pz];
    };
    const col = (i: number, j: number) => color(x + sx * ds[i]!, z + sz * ds[j]!, Math.max(i, j) / 2);
    for (let i = 0; i < 2; i++) {
      for (let j = 0; j < 2; j++) quadUp(geo, vert(i, j), vert(i + 1, j), vert(i + 1, j + 1), vert(i, j + 1), col(i, j), col(i + 1, j), col(i + 1, j + 1), col(i, j + 1));
    }
  }
  // steps between neighbouring border cliffs of different heights
  const step = (x: number, z: number, ox: number, oz: number, h1: number, h2: number) => {
    if (Number.isNaN(h1) || Number.isNaN(h2) || Math.abs(h1 - h2) < 0.01) return;
    const lo = Math.min(h1, h2);
    const hi = Math.max(h1, h2);
    const c = ROCK.clone();
    const p = [x, lo, z];
    const q = [x + ox * L, lo, z + oz * L];
    const r = [x + ox * L, hi, z + oz * L];
    const s = [x, hi, z];
    geo.quad(p, q, r, s, c, c, c, c, ROCK_SURF);
    geo.quad(q, p, s, r, c, c, c, c, ROCK_SURF);
  };
  for (let cx = 1; cx < map.width; cx++) {
    step(cx * cs, 0, 0, -1, hAt(cx - 1, 0), hAt(cx, 0));
    step(cx * cs, H, 0, 1, hAt(cx - 1, map.height - 1), hAt(cx, map.height - 1));
  }
  for (let cy = 1; cy < map.height; cy++) {
    step(0, cy * cs, -1, 0, hAt(0, cy - 1), hAt(0, cy));
    step(W, cy * cs, 1, 0, hAt(map.width - 1, cy - 1), hAt(map.width - 1, cy));
  }
}

/** A quad whose normal must point up: flips the winding when needed. */
function quadUp(geo: Geo, p0: number[], p1: number[], p2: number[], p3: number[], c0: THREE.Color, c1: THREE.Color, c2: THREE.Color, c3: THREE.Color): void {
  const ux = p1[0]! - p0[0]!;
  const uz = p1[2]! - p0[2]!;
  const vx = p2[0]! - p0[0]!;
  const vz = p2[2]! - p0[2]!;
  // y of (p1 - p0) × (p2 - p0)
  if (uz * vx - ux * vz >= 0) geo.quad(p0, p1, p2, p3, c0, c1, c2, c3, GRASS_SURF);
  else geo.quad(p0, p3, p2, p1, c0, c3, c2, c1, GRASS_SURF);
}
