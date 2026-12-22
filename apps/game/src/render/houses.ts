import * as THREE from 'three';
import { designHouse, ENV_LAYERS, surfCode, type EnvLayer, type GridMap, type HouseDesign, type HouseFinish } from '@tanks/shared';
import { Geo } from './relief';

/**
 * Procedural houses (stage 14): low-poly models from `designHouse` (S/maps/houses.ts), all houses of a map in one
 * non-indexed geometry that the caller merges into the wall mesh (no extra draw calls). Vertex colors from the
 * design + env atlas layers on medium+ (stage 11 atlas: plaster / brick / planks map onto wall_top / wall_brick /
 * wall_top_2). Model space: sim (x, y) → three (x, z), up = +y.
 */

const ENV = Object.fromEntries(ENV_LAYERS.map((id) => [id, surfCode(ENV_LAYERS, id)])) as Record<EnvLayer, number>;
const WALL_SURF: Record<HouseFinish, number> = { plaster: ENV.wall_top, brick: ENV.wall_brick, planks: ENV.wall_top_2 };
const ROOF_SURF: Record<HouseFinish, number> = { plaster: ENV.dirt, brick: ENV.wall_top_2, planks: ENV.wall_top_2 };
const GLASS = new THREE.Color(0x34414e);
const DOOR = new THREE.Color(0x5a3d2a);
const CHIMNEY = new THREE.Color(0x8a6a5a);
const STEP = new THREE.Color(0x8e8a80);

const v = new THREE.Vector3();
const w = new THREE.Vector3();
const n = new THREE.Vector3();

/** Quad with its normal pointing away from `ref` (three coords), one color, one surf. */
function quadOut(geo: Geo, p: number[][], ref: readonly number[], c: THREE.Color, surf: readonly number[]): void {
  v.set(p[1]![0]! - p[0]![0]!, p[1]![1]! - p[0]![1]!, p[1]![2]! - p[0]![2]!);
  w.set(p[2]![0]! - p[0]![0]!, p[2]![1]! - p[0]![1]!, p[2]![2]! - p[0]![2]!);
  n.crossVectors(v, w);
  const cx = (p[0]![0]! + p[2]![0]!) / 2 - ref[0]!;
  const cy = (p[0]![1]! + p[2]![1]!) / 2 - ref[1]!;
  const cz = (p[0]![2]! + p[2]![2]!) / 2 - ref[2]!;
  const out = n.x * cx + n.y * cy + n.z * cz >= 0;
  const q = out ? p : [p[0]!, p[3]!, p[2]!, p[1]!];
  geo.quad(q[0]!, q[1]!, q[2]!, q[3]!, c, c, c, c, surf);
}

function triOut(geo: Geo, a: number[], b: number[], d: number[], ref: readonly number[], c: THREE.Color, surf: readonly number[]): void {
  v.set(b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!);
  w.set(d[0]! - a[0]!, d[1]! - a[1]!, d[2]! - a[2]!);
  n.crossVectors(v, w);
  const cx = (a[0]! + b[0]! + d[0]!) / 3 - ref[0]!;
  const cy = (a[1]! + b[1]! + d[1]!) / 3 - ref[1]!;
  const cz = (a[2]! + b[2]! + d[2]!) / 3 - ref[2]!;
  if (n.x * cx + n.y * cy + n.z * cz >= 0) geo.tri(a, b, d, c, c, c, surf);
  else geo.tri(a, d, b, c, c, c, surf);
}

/** Axis-aligned box (three coords), no bottom face. */
function box(geo: Geo, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, c: THREE.Color, side: number, top = side): void {
  const ref = [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2];
  const topC = c.clone().multiplyScalar(1.06);
  quadOut(geo, [[x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]], ref, topC, [top]);
  quadOut(geo, [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0]], ref, c, [side]);
  quadOut(geo, [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], ref, c, [side]);
  quadOut(geo, [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]], ref, c, [side]);
  quadOut(geo, [[x1, y0, z0], [x1, y0, z1], [x1, y1, z1], [x1, y1, z0]], ref, c, [side]);
}

/**
 * One house into `geo`: `cx`, `cz` = footprint center (three coords), `base` = ground. Openings sit on the
 * wall planes, slightly out (glass + trim frame + sill / threshold); roofs are double-sided (visible under the eaves).
 */
function addHouse(geo: Geo, d: HouseDesign, cx: number, cz: number, base: number): void {
  const wallC = new THREE.Color(d.wallColor);
  const roofC = new THREE.Color(d.roofColor);
  const trimC = new THREE.Color(d.trimColor);
  const wallSurf = WALL_SURF[d.finish];
  const roofSurf = ROOF_SURF[d.finish];
  const X = (x: number) => cx + x;
  const Z = (y: number) => cz + y;
  const Y = (y: number) => base + y;
  const x0 = X(d.x0), x1 = X(d.x1), z0 = Z(d.y0), z1 = Z(d.y1);
  const E = d.eaves;

  // body + a plinth band (+ a band at each floor)
  box(geo, x0, x1, Y(0), Y(E), z0, z1, wallC, wallSurf);
  box(geo, x0 - 0.04, x1 + 0.04, Y(0), Y(0.35), z0 - 0.04, z1 + 0.04, wallC.clone().multiplyScalar(0.72), wallSurf);
  for (let f = 1; f < d.floors; f++) {
    const y = (E / d.floors) * f;
    box(geo, x0 - 0.05, x1 + 0.05, Y(y - 0.08), Y(y + 0.08), z0 - 0.05, z1 + 0.05, trimC, 0);
  }

  // openings
  for (const o of d.openings) {
    const along = o.side === 0 || o.side === 2;
    const s = (along ? x0 : z0) + o.u;
    const plane = o.side === 0 ? z0 : o.side === 2 ? z1 : o.side === 1 ? x1 : x0;
    const out = o.side === 0 || o.side === 3 ? -1 : 1;
    const rect = (half: number, y0: number, y1: number, off: number, c: THREE.Color) => {
      const p = plane + out * off;
      const ref = along ? [s, (y0 + y1) / 2, plane] : [plane, (y0 + y1) / 2, s];
      const pts = along
        ? [[s - half, y0, p], [s + half, y0, p], [s + half, y1, p], [s - half, y1, p]]
        : [[p, y0, s - half], [p, y0, s + half], [p, y1, s + half], [p, y1, s - half]];
      quadOut(geo, pts, ref, c, [0]);
    };
    const yb = Y(o.z);
    const yt = Y(o.z + o.h);
    rect(o.w / 2 + 0.1, yb - (o.door ? 0 : 0.08), yt + 0.1, 0.02, trimC);
    rect(o.w / 2, yb, yt, 0.04, o.door ? DOOR : GLASS);
    if (!o.door) {
      // sill
      const sh = o.w / 2 + 0.14;
      if (along) box(geo, s - sh, s + sh, yb - 0.1, yb - 0.02, Math.min(plane, plane + out * 0.14), Math.max(plane, plane + out * 0.14), trimC, 0);
      else box(geo, Math.min(plane, plane + out * 0.14), Math.max(plane, plane + out * 0.14), yb - 0.1, yb - 0.02, s - sh, s + sh, trimC, 0);
    }
  }

  // porch: platform, two posts, a small sloped roof
  if (d.porch) {
    const p = d.porch;
    const px0 = X(p.x0), px1 = X(p.x1), pz0 = Z(p.y0), pz1 = Z(p.y1);
    box(geo, px0, px1, Y(0), Y(0.28), pz0, pz1, STEP, ENV.wall_top);
    const outer = p.side === 0 ? [[px0, pz0], [px1, pz0]] : p.side === 2 ? [[px0, pz1], [px1, pz1]] : p.side === 1 ? [[px1, pz0], [px1, pz1]] : [[px0, pz0], [px0, pz1]];
    const clamp = (a: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, a));
    for (const [ox, oz] of outer) {
      const ix = clamp(ox!, px0 + 0.14, px1 - 0.14);
      const iz = clamp(oz!, pz0 + 0.14, pz1 - 0.14);
      box(geo, ix - 0.08, ix + 0.08, Y(0.28), Y(p.roofZ), iz - 0.08, iz + 0.08, trimC, 0);
    }
    const lowY = Y(p.roofZ);
    const highY = Y(p.roofZ + 0.35);
    const ov = 0.15;
    const r = [px0 - ov, px1 + ov, pz0 - ov, pz1 + ov] as const;
    // slope rises toward the house wall
    const hi = (x: number, z: number) =>
      p.side === 0 ? (z === r[3] ? highY : lowY) : p.side === 2 ? (z === r[2] ? highY : lowY) : p.side === 1 ? (x === r[0] ? highY : lowY) : x === r[1] ? highY : lowY;
    const pts = [[r[0], 0, r[2]], [r[1], 0, r[2]], [r[1], 0, r[3]], [r[0], 0, r[3]]].map(([x, , z]) => [x!, hi(x!, z!), z!]);
    const mid = [(r[0] + r[1]) / 2, lowY - 1, (r[2] + r[3]) / 2];
    quadOut(geo, pts, mid, roofC, [roofSurf]);
    quadOut(geo, pts, [mid[0]!, lowY + 5, mid[2]!], roofC.clone().multiplyScalar(0.6), [0]);
  }

  addRoof(geo, d, x0, x1, z0, z1, Y(E), roofC, wallC, wallSurf, roofSurf);

  if (d.chimney) {
    const c = d.chimney;
    const s = c.size / 2;
    box(geo, X(c.x) - s, X(c.x) + s, Y(E), Y(c.top), Z(c.y) - s, Z(c.y) + s, CHIMNEY, ENV.wall_brick);
    box(geo, X(c.x) - s - 0.06, X(c.x) + s + 0.06, Y(c.top - 0.12), Y(c.top), Z(c.y) - s - 0.06, Z(c.y) + s + 0.06, CHIMNEY.clone().multiplyScalar(0.8), 0);
  }
}

/** Gable / hip roof (double-sided, gable ends in the wall color) or a flat roof with a parapet. */
function addRoof(
  geo: Geo,
  d: HouseDesign,
  x0: number,
  x1: number,
  z0: number,
  z1: number,
  eaves: number,
  roofC: THREE.Color,
  wallC: THREE.Color,
  wallSurf: number,
  roofSurf: number,
): void {
  if (d.roof === 'flat') {
    box(geo, x0, x1, eaves, eaves + 0.12, z0, z1, roofC, roofSurf);
    const t = 0.18;
    const top = eaves + 0.35;
    box(geo, x0, x1, eaves, top, z0, z0 + t, wallC, wallSurf);
    box(geo, x0, x1, eaves, top, z1 - t, z1, wallC, wallSurf);
    box(geo, x0, x0 + t, eaves, top, z0, z1, wallC, wallSurf);
    box(geo, x1 - t, x1, eaves, top, z0, z1, wallC, wallSurf);
    return;
  }
  // u = along the ridge, v = across; P maps (u, y, v) to three coords
  const along = d.ridgeAlongX;
  const P = (u: number, y: number, vv: number) => (along ? [u, y, vv] : [vv, y, u]);
  const u0 = along ? x0 : z0;
  const u1 = along ? x1 : z1;
  const v0 = along ? z0 : x0;
  const v1 = along ? z1 : x1;
  const half = (v1 - v0) / 2;
  const vc = (v0 + v1) / 2;
  const o = d.overhang;
  const ridge = eaves + d.rise;
  const low = eaves - (d.rise * o) / half; // the roof plane continued over the overhang
  const ref = P((u0 + u1) / 2, eaves, vc);
  const under = roofC.clone().multiplyScalar(0.55);
  const both = (pts: number[][]) => {
    quadOut(geo, pts, ref, roofC, [roofSurf]);
    quadOut(geo, pts, [ref[0]!, ref[1]! + 50, ref[2]!], under, [0]);
  };
  const bothTri = (a: number[], b: number[], c: number[]) => {
    triOut(geo, a, b, c, ref, roofC, [roofSurf]);
    triOut(geo, a, b, c, [ref[0]!, ref[1]! + 50, ref[2]!], under, [0]);
  };
  if (d.roof === 'gable') {
    both([P(u0 - o, low, v0 - o), P(u1 + o, low, v0 - o), P(u1 + o, ridge, vc), P(u0 - o, ridge, vc)]);
    both([P(u0 - o, low, v1 + o), P(u1 + o, low, v1 + o), P(u1 + o, ridge, vc), P(u0 - o, ridge, vc)]);
    // gable ends: wall triangles under the ridge
    triOut(geo, P(u0, eaves, v0), P(u0, eaves, v1), P(u0, ridge, vc), ref, wallC, [wallSurf]);
    triOut(geo, P(u1, eaves, v0), P(u1, eaves, v1), P(u1, ridge, vc), ref, wallC, [wallSurf]);
    return;
  }
  // hip: ridge shorter by half the span at each end (a pyramid when the house is square)
  const ra = Math.min((u0 + u1) / 2, u0 + half);
  const rb = Math.max((u0 + u1) / 2, u1 - half);
  both([P(u0 - o, low, v0 - o), P(u1 + o, low, v0 - o), P(rb, ridge, vc), P(ra, ridge, vc)]);
  both([P(u0 - o, low, v1 + o), P(u1 + o, low, v1 + o), P(rb, ridge, vc), P(ra, ridge, vc)]);
  bothTri(P(u0 - o, low, v0 - o), P(u0 - o, low, v1 + o), P(ra, ridge, vc));
  bothTri(P(u1 + o, low, v0 - o), P(u1 + o, low, v1 + o), P(rb, ridge, vc));
}

/** Every procedural house of the map, null when there are none. */
export function buildHousesGeometry(map: GridMap): THREE.BufferGeometry | null {
  if (!map.houses.length) return null;
  const geo = new Geo();
  for (const h of map.houses) {
    const d = designHouse(h.style, h.seed, h.x1 - h.x0, h.y1 - h.y0);
    addHouse(geo, d, (h.x0 + h.x1) / 2, (h.y0 + h.y1) / 2, h.base);
  }
  return geo.build();
}
