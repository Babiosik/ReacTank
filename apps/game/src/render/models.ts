import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { cellSurfaceAt, isWallCell, turretPivotHeight, type GridMap, type HullConfig } from '@tanks/shared';

/**
 * Procedural low-poly geometry. Everything keeps UVs (Box/Cylinder generate
 * them) so textures/atlases can be added later without re-modelling.
 * Model space: forward = +X, up = +Y; sim (x, y) maps to three (x, z).
 */

const tmpColor = new THREE.Color();

function paint(geo: THREE.BufferGeometry, color: number, jitter = 0, seed = 0): THREE.BufferGeometry {
  const count = geo.getAttribute('position').count;
  const colors = new Float32Array(count * 3);
  tmpColor.setHex(color);
  if (jitter) {
    const k = 1 + (hash(seed) - 0.5) * jitter;
    tmpColor.multiplyScalar(k);
  }
  for (let i = 0; i < count; i++) {
    colors[i * 3] = tmpColor.r;
    colors[i * 3 + 1] = tmpColor.g;
    colors[i * 3 + 2] = tmpColor.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
}

function hash(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
}

function box(w: number, h: number, d: number, x: number, y: number, z: number, color: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(x, y, z);
  return paint(g, color);
}

function merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const merged = mergeGeometries(parts, false);
  if (!merged) throw new Error('mergeGeometries failed');
  parts.forEach((p) => p.dispose());
  merged.computeBoundingSphere();
  return merged;
}

export interface TankPalette {
  hull: number;
  hullDark: number;
  track: number;
  turret: number;
  barrel: number;
}

export const PALETTES = {
  player: { hull: 0x5d7a3a, hullDark: 0x46602a, track: 0x2b2b2b, turret: 0x6b8a44, barrel: 0x3a3a3a },
  ally: { hull: 0x3a6a8a, hullDark: 0x2a506a, track: 0x2b2b2b, turret: 0x4a7ea0, barrel: 0x3a3a3a },
  enemy: { hull: 0x8a3a32, hullDark: 0x6a2a24, track: 0x2b2b2b, turret: 0xa04a3e, barrel: 0x3a3a3a },
  dummy: { hull: 0x8a7a68, hullDark: 0x6a5d4f, track: 0x3a3632, turret: 0x9c8b76, barrel: 0x4a4540 },
} satisfies Record<string, TankPalette>;

/** Height of the turret pivot above ground for a medium hull; projectiles fly near BARREL_Y. */
export const TURRET_Y = 1.3;
export const BARREL_Y = TURRET_Y + 0.25;

/**
 * Render scale of the base (medium) hull model, derived from the sim's
 * collision box so the model always matches the hit box: base model is
 * 4.0 long, 3.0 wide (track to track), 2.0 tall with the turret.
 */
export function hullDims(h: HullConfig): { sx: number; sy: number; sz: number } {
  return { sx: h.length / 4, sy: h.height / 2, sz: h.width / 3 };
}

/** Turret pivot height for a hull (same formula as the sim's muzzle height). */
export function turretY(h: HullConfig): number {
  return turretPivotHeight(h);
}

/** ~150 triangles. */
export function buildHullGeometry(p: TankPalette, hullId: string, hull: HullConfig): THREE.BufferGeometry {
  const parts = [
    // tracks
    box(4.0, 0.7, 0.7, 0, 0.35, 1.15, p.track),
    box(4.0, 0.7, 0.7, 0, 0.35, -1.15, p.track),
    // lower body
    box(3.6, 0.6, 1.7, 0, 0.6, 0, p.hullDark),
    // upper body + front glacis
    box(3.2, 0.4, 2.3, -0.1, 1.0, 0, p.hull),
    box(0.5, 0.25, 2.0, 1.55, 0.85, 0, p.hullDark),
    // engine deck
    box(0.9, 0.12, 1.4, -1.25, 1.26, 0, p.hullDark),
  ];
  if (hullId === 'heavy') {
    // side skirts + extra front armour
    parts.push(box(3.4, 0.35, 0.12, 0, 0.75, 1.52, p.hullDark), box(3.4, 0.35, 0.12, 0, 0.75, -1.52, p.hullDark));
    parts.push(box(0.35, 0.3, 2.2, 1.75, 0.6, 0, p.hull));
  } else if (hullId === 'light') {
    // low sloped nose
    parts.push(box(0.6, 0.18, 1.6, 1.7, 0.55, 0, p.hull));
  }
  const g = merge(parts);
  const d = hullDims(hull);
  g.scale(d.sx, d.sy, d.sz);
  g.computeBoundingSphere();
  return g;
}

interface TurretSpec {
  barrels: number;
  spacing: number;
  thickness: number;
  accent: number;
  /** Wide nozzle at the muzzle end (flame / frost / heal beam). */
  nozzle?: { w: number; h: number; len: number };
  /** Extra side rails along the barrel (Vii). */
  rails?: boolean;
  /** Bigger muzzle brake. */
  brake?: number;
}

const TURRETS: Record<string, TurretSpec> = {
  kotyhoroshko: { barrels: 1, spacing: 0, thickness: 0.2, accent: 0x3a3a3a },
  perun: { barrels: 1, spacing: 0, thickness: 0.32, accent: 0x40332a, brake: 0.5 },
  blud: { barrels: 1, spacing: 0, thickness: 0.24, accent: 0x8a5a20, nozzle: { w: 0.4, h: 0.4, len: 0.3 } },
  didky: { barrels: 2, spacing: 0.44, thickness: 0.16, accent: 0x2a4a5a },
  karachun: { barrels: 1, spacing: 0, thickness: 0.3, accent: 0x5a8aa0, nozzle: { w: 0.7, h: 0.32, len: 0.45 } },
  mavka: { barrels: 1, spacing: 0, thickness: 0.22, accent: 0x2f7a4a, nozzle: { w: 0.55, h: 0.55, len: 0.25 } },
  zmii: { barrels: 1, spacing: 0, thickness: 0.3, accent: 0x8a3a1a, nozzle: { w: 0.7, h: 0.32, len: 0.45 } },
  vii: { barrels: 1, spacing: 0, thickness: 0.14, accent: 0x4a3a7a, rails: true },
};

/** Turret = hex base + weapon-specific barrel(s). Barrel ends at `muzzleLength`. */
export function buildTurretGeometry(p: TankPalette, weaponId: string, muzzleLength: number): THREE.BufferGeometry {
  const spec = TURRETS[weaponId] ?? TURRETS.kotyhoroshko!;
  const base = new THREE.CylinderGeometry(0.8, 0.95, 0.5, 6);
  base.rotateY(Math.PI / 6);
  base.translate(-0.1, 0.25, 0);
  paint(base, p.turret);
  const parts: THREE.BufferGeometry[] = [base, box(0.8, 0.35, 1.0, -0.85, 0.25, 0, p.turret)];

  const startX = 0.55;
  const tip = spec.nozzle?.len ?? spec.brake ?? 0.3;
  const len = Math.max(0.3, muzzleLength - startX - tip);
  const t = spec.thickness;
  for (let i = 0; i < spec.barrels; i++) {
    const z = spec.barrels > 1 ? -spec.spacing / 2 + (spec.spacing * i) / (spec.barrels - 1) : 0;
    parts.push(box(len, t, t, startX + len / 2, 0.25, z, p.barrel));
    if (!spec.nozzle) {
      const b = spec.brake ?? 0.3;
      parts.push(box(b, t * 1.4, t * 1.4, muzzleLength - b / 2, 0.25, z, spec.accent));
    }
  }
  if (spec.nozzle) {
    const n = spec.nozzle;
    parts.push(box(n.len, n.h, n.w, muzzleLength - n.len / 2, 0.25, 0, spec.accent));
  }
  if (spec.rails) {
    parts.push(box(len, 0.08, 0.08, startX + len / 2, 0.25, 0.16, spec.accent));
    parts.push(box(len, 0.08, 0.08, startX + len / 2, 0.25, -0.16, spec.accent));
    parts.push(box(0.5, 0.3, 0.5, startX + 0.25, 0.25, 0, spec.accent));
  }
  return merge(parts);
}

/**
 * Terrain in one mesh: every floor / plateau / ramp cell's top surface, plus
 * vertical faces wherever a cell is higher than its neighbor (plateau cliffs,
 * ramp sides). Colors: grass on the floor, concrete on raised ground.
 */
export function buildGroundGeometry(map: GridMap): THREE.BufferGeometry {
  const cs = map.cellSize;
  const w = map.width;
  const h = map.height;
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const grassA = new THREE.Color(0x7d8f5a);
  const grassB = new THREE.Color(0x748652);
  const concrete = new THREE.Color(0x9b9a92);
  const concreteB = new THREE.Color(0x929189);
  const ramp = new THREE.Color(0x85847c);
  const side = new THREE.Color(0x77736a);
  const c = new THREE.Color();
  const v0 = new THREE.Vector3();
  const v1 = new THREE.Vector3();
  const v2 = new THREE.Vector3();
  const n = new THREE.Vector3();

  const tri = (a: number[], b: number[], d: number[], col: THREE.Color) => {
    v0.set(a[0]!, a[1]!, a[2]!);
    v1.set(b[0]!, b[1]!, b[2]!);
    v2.set(d[0]!, d[1]!, d[2]!);
    n.subVectors(v2, v1).cross(v0.clone().sub(v1)).normalize();
    for (const p of [a, b, d]) {
      positions.push(p[0]!, p[1]!, p[2]!);
      normals.push(n.x, n.y, n.z);
      uvs.push(p[3]!, p[4]!);
      colors.push(col.r, col.g, col.b);
    }
  };
  /** Quad p0..p3, counter-clockwise when seen from its front. */
  const quad = (p0: number[], p1: number[], p2: number[], p3: number[], col: THREE.Color) => {
    tri(p0, p1, p2, col);
    tri(p0, p2, p3, col);
  };
  const surf = (cx: number, cy: number, x: number, y: number) => cellSurfaceAt(map, cx, cy, x, y);

  for (let cy = 0; cy < h; cy++) {
    for (let cx = 0; cx < w; cx++) {
      if (isWallCell(map, cx, cy)) continue;
      const i = cy * w + cx;
      const x0 = cx * cs, x1 = x0 + cs, z0 = cy * cs, z1 = z0 + cs;
      const h00 = surf(cx, cy, x0, z0), h10 = surf(cx, cy, x1, z0), h01 = surf(cx, cy, x0, z1), h11 = surf(cx, cy, x1, z1);
      const raised = Math.max(h00, h10, h01, h11) > 0.01;
      const base = map.rampDir[i] ? ramp : raised ? ((cx + cy) % 2 === 0 ? concrete : concreteB) : (cx + cy) % 2 === 0 ? grassA : grassB;
      c.copy(base).multiplyScalar(0.94 + hash(cx * 31 + cy * 17) * 0.1);
      // top, seen from +Y: (x0,z0) -> (x0,z1) -> (x1,z1) -> (x1,z0)
      quad([x0, h00, z0, 0, 0], [x0, h01, z1, 0, 1], [x1, h11, z1, 1, 1], [x1, h10, z0, 1, 0], c);

      // Side faces toward lower neighbors (walls hide their own sides).
      const sides: [number, number, number, number, number, number][] = [
        // neighbor dx, dy, edge start (x, z), edge end (x, z) — ordered so the face points to the neighbor
        [1, 0, x1, z1, x1, z0],
        [-1, 0, x0, z0, x0, z1],
        [0, 1, x0, z1, x1, z1],
        [0, -1, x1, z0, x0, z0],
      ];
      for (const [dx, dy, ax, az, bx, bz] of sides) {
        const nx = cx + dx;
        const ny = cy + dy;
        if (isWallCell(map, nx, ny)) continue;
        const ta = surf(cx, cy, ax, az), tb = surf(cx, cy, bx, bz);
        const la = surf(nx, ny, ax, az), lb = surf(nx, ny, bx, bz);
        if (ta - la < 0.01 && tb - lb < 0.01) continue;
        c.copy(side).multiplyScalar(0.92 + hash(cx * 7 + cy * 3 + dx) * 0.1);
        quad([ax, Math.min(la, ta), az, 0, 0], [bx, Math.min(lb, tb), bz, 1, 0], [bx, tb, bz, 1, 1], [ax, ta, az, 0, 1], c);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  g.computeBoundingSphere();
  return g;
}

/**
 * All wall cells merged into one mesh (1 draw call). Hidden inner faces are
 * skipped. Each wall reaches its sim top (map.heights), so walls standing on
 * the plateau are taller.
 */
export function buildWallGeometry(map: GridMap): THREE.BufferGeometry {
  const cs = map.cellSize;
  const parts: THREE.BufferGeometry[] = [];
  for (let cy = 0; cy < map.height; cy++) {
    for (let cx = 0; cx < map.width; cx++) {
      if (!isWallCell(map, cx, cy)) continue;
      const border = cx === 0 || cy === 0 || cx === map.width - 1 || cy === map.height - 1;
      const height = map.heights[cy * map.width + cx]!;
      const g = new THREE.BoxGeometry(cs, height, cs);
      g.translate((cx + 0.5) * cs, height / 2, (cy + 0.5) * cs);
      paint(g, border ? 0x6e6a63 : 0x9a8f7d, 0.18, cx * 7 + cy * 13);
      parts.push(dropHiddenFaces(g, map, cx, cy));
    }
  }
  return merge(parts);
}

/**
 * BoxGeometry groups: +x, -x, +y, -y, +z, -z (6 indices each = 1 face).
 * Removes faces touching a neighbouring wall and the bottom face.
 */
function dropHiddenFaces(g: THREE.BufferGeometry, map: GridMap, cx: number, cy: number): THREE.BufferGeometry {
  const keep = [
    !isWallCell(map, cx + 1, cy),
    !isWallCell(map, cx - 1, cy),
    true,
    false,
    !isWallCell(map, cx, cy + 1),
    !isWallCell(map, cx, cy - 1),
  ];
  const index = g.getIndex()!;
  const out: number[] = [];
  for (let f = 0; f < 6; f++) {
    if (!keep[f]) continue;
    for (let i = f * 6; i < f * 6 + 6; i++) out.push(index.getX(i));
  }
  g.setIndex(out);
  g.clearGroups();
  return g;
}

export function buildBlobGeometry(radius: number): THREE.BufferGeometry {
  const g = new THREE.PlaneGeometry(radius * 2.4, radius * 2.4);
  g.rotateX(-Math.PI / 2);
  g.translate(0, 0.03, 0);
  return g;
}
