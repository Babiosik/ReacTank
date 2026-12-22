import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { buildHousesGeometry } from './houses';
import { buildCliffGeometry, buildVoidEdgeGeometry, buildWallReliefGeometry } from './relief';
import {
  cellSurfaceAt,
  ENV_LAYERS,
  forEachObjectCell,
  GROUND_SURFACES,
  isWallCell,
  MAP_OBJECTS,
  RAMP_EAST,
  RAMP_WEST,
  surfCode,
  SURF_PATCHES,
  TANK_LAYERS,
  isVoidCell,
  turretMountOffset,
  turretPivotHeight,
  type DropSymbol,
  type EnvLayer,
  type GridMap,
  type HullConfig,
  type MapObjectInstance,
  type PaintConfig,
  type TankLayer,
} from '@tanks/shared';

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

/**
 * `paintShade` per vertex (tank parts only): > 0 = painted part, the paint
 * pattern replaces its color on medium+ times this brightness; 0 = keeps the
 * vertex color (tracks, barrel, marks). See render/paintShader.ts.
 */
function shade(geo: THREE.BufferGeometry, value: number): THREE.BufferGeometry {
  const count = geo.getAttribute('position').count;
  geo.setAttribute('paintShade', new THREE.BufferAttribute(new Float32Array(count).fill(value), 1));
  // texture layer (stage 11): painted armor gets the panel metal, the rest dark metal; overridden per part below
  return surf(geo, TANK_SURF[value > 0 ? 'hull_metal' : 'dark_metal']);
}

/** Tank texture codes (S/texture/layout.ts `surfCode`); 0 = plain vertex color. */
const TANK_SURF = Object.fromEntries(TANK_LAYERS.map((id) => [id, surfCode(TANK_LAYERS, id)])) as Record<TankLayer, number>;
const ENV_SURF = Object.fromEntries(ENV_LAYERS.map((id) => [id, surfCode(ENV_LAYERS, id)])) as Record<EnvLayer, number>;
/** Added to layer A: the shader turns the texture 90° (ramps along x). */
const SURF_ROTATED = 16;

/** Sets the `surf` attribute (layer A code, layer B code, mix of B) on every vertex. */
function surf(geo: THREE.BufferGeometry, a: number, b = 0, mix = 0): THREE.BufferGeometry {
  const count = geo.getAttribute('position').count;
  const data = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) data.set([a, b, mix], i * 3);
  geo.setAttribute('surf', new THREE.BufferAttribute(data, 3));
  return geo;
}

/** `surf` by face direction: layer `top` where the normal points up, `sides` elsewhere (|n.z| > 0.7 for `across`). */
function surfByNormal(geo: THREE.BufferGeometry, top: number, sides: number, across = sides): THREE.BufferGeometry {
  if (!geo.getAttribute('normal')) geo.computeVertexNormals();
  const n = geo.getAttribute('normal');
  const data = new Float32Array(n.count * 3);
  for (let i = 0; i < n.count; i++) data[i * 3] = n.getY(i) > 0.5 ? top : Math.abs(n.getZ(i)) > 0.7 ? across : sides;
  geo.setAttribute('surf', new THREE.BufferAttribute(data, 3));
  return geo;
}

/** Where layer A is `layer`, adds `alt` as layer B in big world-space patches (two variants of one surface). */
function withPatches(geo: THREE.BufferGeometry, layer: number, alt: number): THREE.BufferGeometry {
  const a = geo.getAttribute('surf') as THREE.BufferAttribute;
  for (let i = 0; i < a.count; i++) if (a.getX(i) === layer) a.setXYZ(i, layer, alt, SURF_PATCHES);
  return geo;
}

function box(w: number, h: number, d: number, x: number, y: number, z: number, color: number, paintShade?: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(x, y, z);
  paint(g, color);
  return paintShade === undefined ? g : shade(g, paintShade);
}

/** Brightness of painted parts under the pattern (paintShade). */
const SHADE_TOP = 1;
const SHADE_DARK = 0.8;
const SHADE_TURRET = 1.05;

function merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  // extruded / polyhedron parts are non-indexed: then everything goes non-indexed (mergeGeometries needs one kind)
  const mixed = parts.some((p) => !p.index) && parts.some((p) => p.index);
  const list = mixed ? parts.map((p) => (p.index ? p.toNonIndexed() : p)) : parts;
  if (mixed) parts.forEach((p, i) => p !== list[i] && p.dispose());
  const merged = mergeGeometries(list, false);
  if (!merged) throw new Error('mergeGeometries failed');
  list.forEach((p) => p.dispose());
  merged.computeBoundingSphere();
  return merged;
}

export interface TankPalette {
  hull: number;
  hullDark: number;
  track: number;
  turret: number;
  barrel: number;
  /** Team band around the turret (who is who, whatever the paint). */
  mark: number;
}

export type TankSide = 'blue' | 'red' | 'dummy';

/** Team band colors: the tank's own team (blue / red), whoever looks at it. */
export const TEAM_MARKS: Record<TankSide, number> = { blue: 0x3a8ae8, red: 0xe0382a, dummy: 0x8a7a68 };

/** Side of a team number (TEAM_DUMMY and unknown = dummy). */
export function teamSide(team: number): TankSide {
  return team === 0 ? 'blue' : team === 1 ? 'red' : 'dummy';
}

const DUMMY: TankPalette = { hull: 0x8a7a68, hullDark: 0x6a5d4f, track: 0x3a3632, turret: 0x9c8b76, barrel: 0x4a4540, mark: TEAM_MARKS.dummy };

/**
 * Vertex colors of a tank: the paint's primary on the hull top and turret,
 * its secondary on the lower hull (the low preset look; medium+ draws the
 * pattern over the painted parts), the team band by side. Dummies ignore paint.
 */
export function tankPalette(paint: PaintConfig | null, side: TankSide): TankPalette {
  if (side === 'dummy' || !paint) return side === 'dummy' ? DUMMY : { ...DUMMY, mark: TEAM_MARKS[side] };
  return { hull: paint.primary, hullDark: paint.secondary, track: 0x2b2b2b, turret: paint.primary, barrel: 0x3a3a3a, mark: TEAM_MARKS[side] };
}

/** Geometry cache key part of a palette + paint (colors, so a hot-reloaded paint rebuilds). */
export function paletteKey(p: TankPalette): string {
  return `${p.hull.toString(16)}.${p.hullDark.toString(16)}.${p.mark.toString(16)}`;
}

/** Default turret pivot height (Характерник); projectiles fly near BARREL_Y. */
export const TURRET_Y = 1.3;
export const BARREL_Y = TURRET_Y + 0.25;

/** Turret pivot height for a hull (same value the sim uses for the muzzle). */
export function turretY(h: HullConfig): number {
  return turretPivotHeight(h);
}

/** Turret pivot along the hull from its center, meters (+ = forward), as in the sim. */
export function turretX(h: HullConfig): number {
  return turretMountOffset(h);
}

type P2 = readonly (readonly [number, number])[];

/** Side profile (x, y) extruded across the tank (z), centered on `z`. Flat faces, with UVs. */
function side(pts: P2, width: number, z: number, color: number, paintShade: number): THREE.BufferGeometry {
  const g = new THREE.ExtrudeGeometry(new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y))), { depth: width, bevelEnabled: false });
  g.translate(0, 0, z - width / 2);
  paint(g, color);
  return shade(g, paintShade);
}

/** Cylinder along +X (radius r0 at the back, r1 at the front), centered at (x, y, z). */
function cylX(r0: number, r1: number, len: number, seg: number, x: number, y: number, z: number, color: number, paintShade: number): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(r1, r0, len, seg);
  g.rotateZ(-Math.PI / 2);
  g.translate(x, y, z);
  paint(g, color);
  return shade(g, paintShade);
}

/** Upright cylinder centered at (x, y, z). */
function cylY(rTop: number, rBottom: number, h: number, seg: number, x: number, y: number, z: number, color: number, paintShade: number): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(rTop, rBottom, h, seg);
  g.translate(x, y, z);
  paint(g, color);
  return shade(g, paintShade);
}

/** Track pair: a six-sided side profile (raised front = `lift`) at z = ±(W - tw) / 2. */
function tracks(L: number, W: number, tw: number, th: number, lift: number, color: number): THREE.BufferGeometry[] {
  const h = L / 2;
  const prof: P2 = [
    [-h, th * 0.45],
    [-h + th * 0.5, 0],
    [h - th * 0.5, 0],
    [h, th * 0.45 + lift],
    [h - 0.15, th + lift * 0.6],
    [-h + 0.15, th],
  ];
  const z = (W - tw) / 2;
  // tread on the running surfaces, rubber on the flanks (where road wheels would be)
  return [side(prof, tw, z, color, 0), side(prof, tw, -z, color, 0)].map((g) => surfByNormal(g, TANK_SURF.tread, TANK_SURF.tread, TANK_SURF.rubber));
}

/**
 * Hull models, each in its own nominal size (= the built-in config). The
 * geometry is scaled to the configured length / width, and vertically so its
 * turret deck meets the configured turret mount height. Silhouettes must stay
 * readable at low quality and from afar: proportions first, then one feature.
 */
interface HullModel {
  L: number;
  W: number;
  mountX: number;
  mount: number;
  parts(p: TankPalette): THREE.BufferGeometry[];
}

/** Turret ring under the pivot (sits on the deck). */
const ring = (p: TankPalette, x: number, mount: number) => cylY(0.7, 0.78, 0.14, 8, x, mount - 0.07, 0, p.hullDark, SHADE_DARK);

const HULL_MODELS: Record<string, HullModel> = {
  // thin low wedge with swept tail fins
  pereleshnyk: {
    L: 3.1, W: 2.4, mountX: -0.15, mount: 0.9,
    parts: (p) => [
      ...tracks(3.1, 2.4, 0.5, 0.42, 0, p.track),
      box(2.7, 0.3, 1.4, 0, 0.33, 0, p.hullDark, SHADE_DARK),
      side([[1.55, 0.3], [1.5, 0.42], [-0.3, 0.83], [-1.45, 0.83], [-1.55, 0.62], [-1.55, 0.3]], 1.7, 0, p.hull, SHADE_TOP),
      side([[1.55, 0.42], [1.4, 0.5], [-1.5, 0.6], [-1.55, 0.42]], 0.5, 0.95, p.hullDark, SHADE_DARK),
      side([[1.55, 0.42], [1.4, 0.5], [-1.5, 0.6], [-1.55, 0.42]], 0.5, -0.95, p.hullDark, SHADE_DARK),
      side([[-0.85, 0.8], [-1.5, 0.8], [-1.55, 1.3], [-1.3, 1.3]], 0.08, 0.72, p.hull, SHADE_TOP),
      side([[-0.85, 0.8], [-1.5, 0.8], [-1.55, 1.3], [-1.3, 1.3]], 0.08, -0.72, p.hull, SHADE_TOP),
      ring(p, -0.15, 0.9),
    ],
  },
  // short, nose turned up
  vovkulaka: {
    L: 3.36, W: 2.58, mountX: 0, mount: 1.07,
    parts: (p) => [
      ...tracks(3.36, 2.58, 0.62, 0.58, 0.3, p.track),
      box(2.9, 0.45, 1.34, 0, 0.45, 0, p.hullDark, SHADE_DARK),
      side([[1.68, 0.5], [1.66, 1.2], [1.3, 1.24], [0.85, 1.0], [-1.4, 1.0], [-1.68, 0.84], [-1.68, 0.5]], 2.0, 0, p.hull, SHADE_TOP),
      box(0.25, 0.12, 2.0, 1.55, 1.25, 0, p.hullDark, SHADE_DARK),
      ring(p, 0, 1.07),
    ],
  },
  // classic balanced tank
  kharakternyk: {
    L: 4.0, W: 3.0, mountX: 0, mount: 1.3,
    parts: (p) => [
      ...tracks(4.0, 3.0, 0.7, 0.68, 0.1, p.track),
      box(3.6, 0.6, 1.6, 0, 0.6, 0, p.hullDark, SHADE_DARK),
      side([[2.0, 0.5], [1.45, 1.22], [-1.7, 1.22], [-1.95, 1.0], [-1.95, 0.5]], 2.3, 0, p.hull, SHADE_TOP),
      box(3.7, 0.08, 0.72, -0.05, 0.74, 1.14, p.hullDark, SHADE_DARK),
      box(3.7, 0.08, 0.72, -0.05, 0.74, -1.14, p.hullDark, SHADE_DARK),
      box(0.8, 0.1, 1.4, -1.35, 1.27, 0, p.hullDark, SHADE_DARK),
      ring(p, 0, 1.3),
    ],
  },
  // wide, flat and low, cargo crates on the rear deck
  chumak: {
    L: 4.3, W: 3.4, mountX: 0.1, mount: 1.17,
    parts: (p) => [
      ...tracks(4.3, 3.4, 0.75, 0.55, 0, p.track),
      box(3.9, 0.4, 1.9, 0, 0.45, 0, p.hullDark, SHADE_DARK),
      side([[2.15, 0.52], [1.8, 1.09], [-2.05, 1.09], [-2.15, 0.95], [-2.15, 0.55]], 3.4, 0, p.hull, SHADE_TOP),
      box(0.75, 0.38, 0.75, -1.55, 1.28, 0.95, p.hullDark, SHADE_DARK),
      box(0.75, 0.38, 0.75, -1.55, 1.28, -0.95, p.hullDark, SHADE_DARK),
      box(0.16, 0.22, 3.3, 2.1, 0.5, 0, p.track, 0),
      ring(p, 0.1, 1.17),
    ],
  },
  // massive box with segmented side screens
  velet: {
    L: 4.72, W: 3.6, mountX: 0, mount: 1.43,
    parts: (p) => [
      ...tracks(4.72, 3.6, 0.8, 0.75, 0.1, p.track),
      box(4.3, 0.6, 2.0, 0, 0.65, 0, p.hullDark, SHADE_DARK),
      side([[2.36, 0.6], [2.0, 1.35], [-2.15, 1.35], [-2.36, 1.15], [-2.36, 0.6]], 2.6, 0, p.hull, SHADE_TOP),
      box(0.3, 0.55, 2.6, 2.2, 0.78, 0, p.hull, SHADE_TOP),
      ...[-1.45, 0, 1.45].flatMap((x) => [
        box(1.35, 0.95, 0.1, x, 0.82, 1.75, p.hullDark, SHADE_DARK),
        box(1.35, 0.95, 0.1, x, 0.82, -1.75, p.hullDark, SHADE_DARK),
      ]),
      box(0.9, 0.12, 1.6, -1.6, 1.41, 0, p.hullDark, SHADE_DARK),
      ring(p, 0, 1.43),
    ],
  },
  // the biggest: ram bumper with two horns
  tur: {
    L: 5.2, W: 3.9, mountX: -0.2, mount: 1.53,
    parts: (p) => {
      const horn: P2 = [[1.95, 0.55], [2.6, 0.75], [2.6, 1.05], [2.48, 1.75], [2.3, 1.7], [2.32, 1.08], [1.95, 1.0]];
      return [
        ...tracks(5.2, 3.9, 0.9, 0.85, 0.15, p.track),
        box(4.6, 0.7, 2.1, -0.1, 0.7, 0, p.hullDark, SHADE_DARK),
        side([[2.05, 0.7], [1.75, 1.45], [-2.4, 1.45], [-2.6, 1.25], [-2.6, 0.65]], 3.0, 0, p.hull, SHADE_TOP),
        box(0.4, 0.55, 3.5, 2.25, 0.72, 0, p.hullDark, SHADE_DARK),
        side(horn, 0.34, 1.55, p.hullDark, SHADE_DARK),
        side(horn, 0.34, -1.55, p.hullDark, SHADE_DARK),
        box(0.9, 0.25, 2.2, -2.0, 1.57, 0, p.hullDark, SHADE_DARK),
        ring(p, -0.2, 1.53),
      ];
    },
  },
  // tall rear casemate, turret far back, a bunchuk pole
  otaman: {
    L: 4.6, W: 3.2, mountX: -1.1, mount: 1.9,
    parts: (p) => [
      ...tracks(4.6, 3.2, 0.7, 0.8, 0.1, p.track),
      box(4.2, 0.6, 1.8, 0, 0.65, 0, p.hullDark, SHADE_DARK),
      side([[2.3, 0.6], [1.6, 1.15], [0.45, 1.2], [0.05, 1.82], [-2.3, 1.82], [-2.3, 0.6]], 2.3, 0, p.hull, SHADE_TOP),
      box(4.3, 0.08, 0.7, 0, 0.84, 1.25, p.hullDark, SHADE_DARK),
      box(4.3, 0.08, 0.7, 0, 0.84, -1.25, p.hullDark, SHADE_DARK),
      box(0.06, 0.75, 0.06, -2.15, 2.2, 0.95, p.barrel, 0),
      cylY(0.02, 0.13, 0.32, 5, -2.15, 2.42, 0.95, 0xc8a040, 0),
      ring(p, -1.1, 1.9),
    ],
  },
};

/** Practice dummy and unknown ids: the plain classic hull. */
const DEFAULT_HULL = 'kharakternyk';

/** Merged hull mesh (~150-400 triangles), scaled to the hull's config. */
export function buildHullGeometry(p: TankPalette, hullId: string, hull: HullConfig): THREE.BufferGeometry {
  const m = HULL_MODELS[hullId] ?? HULL_MODELS[DEFAULT_HULL]!;
  const g = merge(m.parts(p));
  // forward / across: the config's box; up: the deck meets the configured mount height
  g.translate(-m.mountX, 0, 0);
  g.scale(hull.length / m.L, turretY(hull) / m.mount, hull.width / m.W);
  g.translate(turretX(hull), 0, 0);
  g.computeBoundingSphere();
  return g;
}

/** Stripe colors of modification levels M1..M3 (bronze, silver, gold). */
export const MOD_COLORS = [0xb8733a, 0xc8d0d8, 0xf0c040] as const;

/** Barrel axis height above the turret pivot (the sim's muzzle is 0.25 above the pivot). */
const BY = 0.25;

/** Weapon-specific turret body + barrel; `m` = muzzleLength (the barrel must end there). */
type TurretModel = (p: TankPalette, m: number) => THREE.BufferGeometry[];

/** Hex base used by several turrets. */
function hexBase(p: TankPalette): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(0.8, 0.95, 0.5, 6);
  g.rotateY(Math.PI / 6);
  g.translate(-0.1, 0.25, 0);
  paint(g, p.turret);
  return shade(g, SHADE_TURRET);
}

/** A plain square barrel from `x0` to `x1` along the axis. */
const barrel = (x0: number, x1: number, t: number, color: number, z = 0) => box(Math.max(0.1, x1 - x0), t, t, (x0 + x1) / 2, BY, z, color, 0);

const TURRET_MODELS: Record<string, TurretModel> = {
  // one medium gun, round turret
  kotyhoroshko: (p, m) => [
    cylY(0.78, 0.9, 0.5, 12, -0.05, 0.25, 0, p.turret, SHADE_TURRET),
    cylX(0.11, 0.1, m - 0.85, 8, 0.55 + (m - 0.85) / 2, BY, 0, p.barrel, 0),
    cylX(0.15, 0.15, 0.3, 8, m - 0.15, BY, 0, 0x3a3a3a, 0),
  ],
  // short fat mortar with a slotted muzzle brake
  perun: (p, m) => [
    cylY(0.92, 1.02, 0.45, 8, -0.05, 0.22, 0, p.turret, SHADE_TURRET),
    box(0.45, 0.5, 0.8, 0.8, BY, 0, p.turret, SHADE_TURRET),
    cylX(0.21, 0.2, m - 1.55, 8, 1.0 + (m - 1.55) / 2, BY, 0, p.barrel, 0),
    box(0.55, 0.56, 0.56, m - 0.275, BY, 0, 0x40332a, 0),
    box(0.08, 0.72, 0.72, m - 0.42, BY, 0, 0x40332a, 0),
    box(0.08, 0.72, 0.72, m - 0.13, BY, 0, 0x40332a, 0),
  ],
  // emitter sphere held in a ring
  blud: (p, m) => {
    const r = 0.3;
    const cx = m - r;
    const sphere = new THREE.IcosahedronGeometry(r, 1);
    sphere.translate(cx, BY, 0);
    paint(sphere, 0xf0a030);
    surf(shade(sphere, 0), 0); // glowing emitter: plain
    const torus = new THREE.TorusGeometry(0.5, 0.06, 4, 12);
    torus.rotateY(Math.PI / 2);
    torus.translate(cx, BY, 0);
    paint(torus, 0x8a5a20);
    shade(torus, 0);
    return [hexBase(p), barrel(0.55, cx, 0.16, p.barrel), sphere, torus, box(0.08, 1.0, 0.08, cx, BY, 0, 0x8a5a20, 0)];
  },
  // two parallel barrels, boxy turret
  didky: (p, m) => [
    box(1.45, 0.5, 1.3, -0.15, 0.25, 0, p.turret, SHADE_TURRET),
    box(0.4, 0.4, 1.0, 0.7, 0.25, 0, p.turret, SHADE_TURRET),
    ...[-0.26, 0.26].flatMap((z) => [barrel(0.9, m - 0.25, 0.15, p.barrel, z), box(0.25, 0.22, 0.22, m - 0.125, BY, z, 0x2a4a5a, 0)]),
  ],
  // wide nozzle, icy radiator ribs along the barrel
  karachun: (p, m) => [
    hexBase(p),
    barrel(0.55, m - 0.4, 0.3, p.barrel),
    box(0.45, 0.3, 0.85, m - 0.225, BY, 0, 0x5a8aa0, 0),
    ...[0.75, 0.97, 1.19].map((x) => box(0.07, 0.62, 0.72, x, BY, 0, 0xbfe6f5, 0)),
  ],
  // two-prong fork holding a green crystal
  mavka: (p, m) => {
    const crystal = new THREE.OctahedronGeometry(0.26, 0);
    crystal.scale(1.3, 1, 1);
    crystal.translate(m - 0.4, BY, 0);
    paint(crystal, 0x40e070);
    surf(shade(crystal, 0), 0); // crystal: plain
    const prong = (z: number, a: number) => {
      const g = new THREE.BoxGeometry(0.75, 0.12, 0.1);
      g.rotateY(a);
      g.translate(m - 0.36, BY, z);
      paint(g, 0x2f7a4a);
      return shade(g, 0);
    };
    return [hexBase(p), barrel(0.55, m - 0.65, 0.2, p.barrel), box(0.16, 0.16, 0.6, m - 0.68, BY, 0, 0x2f7a4a, 0), prong(0.3, -0.35), prong(-0.3, 0.35), crystal];
  },
  // flared horn, fuel tanks behind
  zmii: (p, m) => [
    hexBase(p),
    barrel(0.55, m - 0.55, 0.22, p.barrel),
    cylX(0.14, 0.4, 0.6, 8, m - 0.3, BY, 0, 0x8a3a1a, 0),
    cylX(0.2, 0.2, 0.95, 8, -0.95, 0.62, 0.36, 0x8a3a1a, 0),
    cylX(0.2, 0.2, 0.95, 8, -0.95, 0.62, -0.36, 0x8a3a1a, 0),
  ],
  // long thin rail gun with side rails (look kept from before)
  vii: (p, m) => {
    const len = Math.max(0.3, m - 0.55 - 0.3);
    return [
      hexBase(p),
      box(len, 0.14, 0.14, 0.55 + len / 2, BY, 0, p.barrel, 0),
      box(0.3, 0.2, 0.2, m - 0.15, BY, 0, 0x4a3a7a, 0),
      box(len, 0.08, 0.08, 0.55 + len / 2, BY, 0.16, 0x4a3a7a, 0),
      box(len, 0.08, 0.08, 0.55 + len / 2, BY, -0.16, 0x4a3a7a, 0),
      box(0.5, 0.3, 0.5, 0.8, BY, 0, 0x4a3a7a, 0),
    ];
  },
};

/**
 * Turret = weapon-specific body + barrel ending at `muzzleLength`, a rear box
 * with a band in the team color, and 1..3 stripes on it for modification
 * levels (same merged geometry: no extra draw calls).
 */
export function buildTurretGeometry(p: TankPalette, weaponId: string, muzzleLength: number, modLevel = 0): THREE.BufferGeometry {
  const model = TURRET_MODELS[weaponId] ?? TURRET_MODELS.kotyhoroshko!;
  const parts: THREE.BufferGeometry[] = [
    ...model(p, muzzleLength),
    box(0.8, 0.35, 1.0, -0.85, 0.25, 0, p.turret, SHADE_TURRET),
    // team band (plain color: no texture over it)
    surf(box(0.84, 0.1, 1.04, -0.85, 0.3, 0, p.mark, 0), 0),
  ];
  const level = Math.max(0, Math.min(MOD_COLORS.length, modLevel | 0));
  for (let i = 0; i < level; i++) {
    // stripes across the rear box, slightly proud of its top
    parts.push(surf(box(0.1, 0.04, 1.04, -1.12 + i * 0.18, 0.44, 0, MOD_COLORS[level - 1]!, 0), 0));
  }
  return merge(parts);
}

/**
 * Terrain in one mesh: every floor / plateau / ramp cell's top surface, plus
 * vertical faces wherever a cell is higher than its neighbor (plateau cliffs,
 * ramp sides). Colors: grass on the floor, concrete on raised ground.
 * Textures (`surf`, stage 11): grass with dirt patches on the floor, more dirt (and a browner tint, every preset)
 * at corners touching a wall, gravel on raised ground, ruts on ramps (turned along the slope), cliff on the sides.
 */
export function buildGroundGeometry(map: GridMap): THREE.BufferGeometry {
  const cs = map.cellSize;
  const w = map.width;
  const h = map.height;
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const surfs: number[] = [];
  const dirt = new THREE.Color(0x7a6a4e);
  const grassA = new THREE.Color(0x7d8f5a);
  const grassB = new THREE.Color(0x748652);
  const concrete = new THREE.Color(0x9b9a92);
  const concreteB = new THREE.Color(0x929189);
  const dirtA = new THREE.Color(0x86745a);
  const dirtB = new THREE.Color(0x7e6d54);
  const ramp = new THREE.Color(0x85847c);
  const side = new THREE.Color(0x77736a);
  const c = new THREE.Color();
  const v0 = new THREE.Vector3();
  const v1 = new THREE.Vector3();
  const v2 = new THREE.Vector3();
  const n = new THREE.Vector3();

  /** Points are [x, y, z, u, v, mix of layer B]; `s` = [layer A code, layer B code]. */
  let s: readonly [number, number, number?] = [0, 0];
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
      surfs.push(s[0], s[1], p[5] ?? s[2] ?? 0);
    }
  };
  /** 1 when a grid corner touches a wall cell (dirt gathers along walls). */
  const nearWall = (ix: number, iy: number) =>
    isWallCell(map, ix - 1, iy - 1) || isWallCell(map, ix, iy - 1) || isWallCell(map, ix - 1, iy) || isWallCell(map, ix, iy) ? 1 : 0;
  /** Quad p0..p3, counter-clockwise when seen from its front. */
  const quad = (p0: number[], p1: number[], p2: number[], p3: number[], col: THREE.Color) => {
    tri(p0, p1, p2, col);
    tri(p0, p2, p3, col);
  };
  // Object footprints get ground too (a round tower does not cover its square cells).
  const floors = objectFloors(map);
  const surf = (cx: number, cy: number, x: number, y: number) => {
    const f = cx >= 0 && cy >= 0 && cx < w && cy < h ? floors[cy * w + cx]! : NaN;
    return Number.isNaN(f) ? cellSurfaceAt(map, cx, cy, x, y) : f;
  };

  for (let cy = 0; cy < h; cy++) {
    for (let cx = 0; cx < w; cx++) {
      const i = cy * w + cx;
      const onObject = !Number.isNaN(floors[i]!);
      if (isVoidCell(map, cx, cy)) continue; // holes: no ground (relief.ts draws their rock edges)
      if (isWallCell(map, cx, cy) && !onObject) continue;
      const x0 = cx * cs, x1 = x0 + cs, z0 = cy * cs, z1 = z0 + cs;
      const h00 = surf(cx, cy, x0, z0), h10 = surf(cx, cy, x1, z0), h01 = surf(cx, cy, x0, z1), h11 = surf(cx, cy, x1, z1);
      const kind = GROUND_SURFACES[map.surface[i]!] ?? 'grass';
      const raised = kind !== 'grass';
      const even = (cx + cy) % 2 === 0;
      const base = map.rampDir[i] ? ramp : kind === 'gravel' ? (even ? concrete : concreteB) : kind === 'dirt' ? (even ? dirtA : dirtB) : even ? grassA : grassB;
      c.copy(base).multiplyScalar(0.94 + hash(cx * 31 + cy * 17) * 0.1);
      const ramped = map.rampDir[i]!;
      const w00 = nearWall(cx, cy), w01 = nearWall(cx, cy + 1), w11 = nearWall(cx + 1, cy + 1), w10 = nearWall(cx + 1, cy);
      const wallMix = (w00 + w01 + w11 + w10) / 4;
      if (!ramped) c.lerp(dirt, wallMix * 0.3);
      const m = (wall: number) => (ramped ? 0 : Math.min(1, (raised ? 0.2 : 0.12) + wall * 0.75));
      s = ramped
        ? [ENV_SURF.rut + (ramped === RAMP_EAST || ramped === RAMP_WEST ? SURF_ROTATED : 0), 0]
        : [ENV_SURF[kind], ENV_SURF.dirt];
      // top, seen from +Y: (x0,z0) -> (x0,z1) -> (x1,z1) -> (x1,z0)
      quad([x0, h00, z0, 0, 0, m(w00)], [x0, h01, z1, 0, 1, m(w01)], [x1, h11, z1, 1, 1, m(w11)], [x1, h10, z0, 1, 0, m(w10)], c);
      if (onObject) continue; // the object hides its own edges
      s = [ENV_SURF.cliff, ENV_SURF.cliff_2, SURF_PATCHES]; // two cliff variants in big patches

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
        if (isWallCell(map, nx, ny) || isVoidCell(map, nx, ny)) continue;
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
  g.setAttribute('surf', new THREE.Float32BufferAttribute(surfs, 3));
  g.computeBoundingSphere();
  return g;
}

/** Ground height under object / house cells (meters), NaN elsewhere. */
function objectFloors(map: GridMap): Float32Array {
  const out = new Float32Array(map.width * map.height).fill(NaN);
  const cs = map.cellSize;
  for (const h of map.houses) {
    for (let cy = Math.round(h.y0 / cs); cy < Math.round(h.y1 / cs); cy++) {
      for (let cx = Math.round(h.x0 / cs); cx < Math.round(h.x1 / cs); cx++) out[cy * map.width + cx] = h.base;
    }
  }
  for (const o of map.objects) {
    const def = MAP_OBJECTS[o.type];
    if (!def) continue;
    forEachObjectCell(def, o.x / map.cellSize, o.y / map.cellSize, o.rot, map.cellSize, (cx, cy) => {
      if (cx >= 0 && cy >= 0 && cx < map.width && cy < map.height) out[cy * map.width + cx] = o.base;
    });
  }
  return out;
}

/**
 * Everything solid on the map merged into one mesh (1 draw call): plain walls
 * with uneven edges, cliffs (+ their skirt past the map edge), rock drops
 * under holes / open edges (render/relief.ts), catalog objects and the
 * procedural houses (render/houses.ts). Each wall reaches its sim top
 * (map.heights), so walls standing on the plateau are taller.
 */
export function buildWallGeometry(map: GridMap): THREE.BufferGeometry {
  const parts = [buildWallReliefGeometry(map), buildCliffGeometry(map), buildVoidEdgeGeometry(map), buildHousesGeometry(map)].filter(
    (g): g is THREE.BufferGeometry => !!g,
  );
  for (const o of map.objects) parts.push(buildObjectGeometry(o));
  if (!parts.length) {
    const empty = new THREE.BufferGeometry();
    for (const [name, size] of [['position', 3], ['normal', 3], ['uv', 2], ['color', 3], ['surf', 3]] as const) empty.setAttribute(name, new THREE.Float32BufferAttribute([], size));
    return empty;
  }
  return parts.length === 1 ? parts[0]! : merge(parts);
}

// --- map objects (catalog `S/config/objects.ts`; low-poly, vertex colors + env texture layers) ---

function towerParts(r: number, top: number): THREE.BufferGeometry[] {
  const tankH = top * 0.33;
  const legTop = top - tankH;
  const parts: THREE.BufferGeometry[] = [];
  const pad = new THREE.CylinderGeometry(r, r, 0.3, 10);
  pad.translate(0, 0.15, 0);
  parts.push(surf(paint(pad, 0x9b9a92), ENV_SURF.gravel));
  const legR = r * 0.72;
  for (let k = 0; k < 4; k++) {
    const a = Math.PI / 4 + (k * Math.PI) / 2;
    parts.push(surf(box(0.35, legTop, 0.35, Math.cos(a) * legR, legTop / 2, Math.sin(a) * legR, 0x6d6a66), 0));
    // Braces to the next leg at two heights.
    const b = a + Math.PI / 2;
    const mx = ((Math.cos(a) + Math.cos(b)) / 2) * legR;
    const mz = ((Math.sin(a) + Math.sin(b)) / 2) * legR;
    for (const y of [legTop * 0.35, legTop * 0.75]) {
      const brace = box(Math.SQRT2 * legR, 0.15, 0.15, 0, 0, 0, 0x5d5a56);
      brace.rotateY(-Math.atan2(Math.sin(b) - Math.sin(a), Math.cos(b) - Math.cos(a)));
      brace.translate(mx, y, mz);
      parts.push(surf(brace, 0));
    }
  }
  const tank = new THREE.CylinderGeometry(r, r * 0.92, tankH, 10);
  tank.translate(0, legTop + tankH / 2, 0);
  parts.push(surf(paint(tank, 0x8f6a4a), ENV_SURF.wall_brick));
  const cap = new THREE.ConeGeometry(r * 1.05, 0.9, 10);
  cap.translate(0, top + 0.45, 0);
  parts.push(surf(paint(cap, 0x5a4c40), ENV_SURF.wall_top));
  return parts;
}

function blockParts(w: number, d: number, top: number): THREE.BufferGeometry[] {
  return [
    surfByNormal(box(w, top * 0.8, d, 0, top * 0.4, 0, 0xa8a59c), ENV_SURF.wall_top, ENV_SURF.wall_brick),
    surfByNormal(box(w * 0.9, top * 0.2, d * 0.75, 0, top * 0.9, 0, 0xb2afa6), ENV_SURF.wall_top, ENV_SURF.wall_brick),
  ];
}

function crateParts(w: number, d: number, top: number): THREE.BufferGeometry[] {
  const parts: THREE.BufferGeometry[] = [];
  /** Crate `s` wide, `h` tall, standing at y. */
  const crate = (s: number, h: number, x: number, y: number, z: number, seed: number) => {
    const g = new THREE.BoxGeometry(s * 0.96, h, s * 0.96);
    g.translate(x, y + h / 2, z);
    parts.push(surf(paint(g, 0x9a7448, 0.2, seed), 0));
    // Dark frame band around the middle.
    parts.push(surf(box(s, h * 0.12, s, x, y + h / 2, z, 0x5e4630), 0));
  };
  const nx = Math.max(1, Math.round(w));
  const nz = Math.max(1, Math.round(d));
  const sx = w / nx;
  const sz = d / nz;
  const s = Math.min(sx, sz);
  // Layers about a crate tall; the stack reaches the solid top.
  const layers = Math.max(1, Math.round(top / s));
  const lh = top / layers;
  for (let ix = 0; ix < nx; ix++) {
    for (let iz = 0; iz < nz; iz++) crate(s, lh, (ix + 0.5) * sx - w / 2, 0, (iz + 0.5) * sz - d / 2, ix * 3 + iz);
  }
  // Upper layers: one crate each, centered (a stack, not a solid cube).
  for (let l = 1; l < layers; l++) crate(s, lh, 0, l * lh, 0, 10 + l);
  return parts;
}

/** One placed object, in world space (sim x -> three x, sim y -> three z, up from its ground). */
export function buildObjectGeometry(o: MapObjectInstance): THREE.BufferGeometry {
  const def = MAP_OBJECTS[o.type];
  if (!def) throw new Error(`unknown map object ${o.type}`);
  const sh = def.shape;
  const w = sh.kind === 'box' ? sh.w : sh.r * 2;
  const d = sh.kind === 'box' ? sh.h : sh.r * 2;
  const parts =
    def.model === 'tower' ? towerParts(w / 2, def.height)
    : def.model === 'block' ? blockParts(w, d, def.height)
    : crateParts(w, d, def.height);
  const g = merge(parts);
  g.rotateY((-o.rot * Math.PI) / 180);
  g.translate(o.x, o.base, o.y);
  g.computeBoundingSphere();
  return g;
}

export function buildBlobGeometry(radius: number): THREE.BufferGeometry {
  const g = new THREE.PlaneGeometry(radius * 2.4, radius * 2.4);
  g.rotateX(-Math.PI / 2);
  g.translate(0, 0.03, 0);
  return g;
}

// ---- Supply drops (stage 12b) ------------------------------------------------
// Unit size (box edge 1, origin at the box center), tinted per instance (instance
// color × vertex color). Plain vertex colors (surf 0): the map atlas is projected in
// world space and would slide over a falling box. UVs come with the primitives.

/** Crate: light body, darker straps and corner posts; white-ish so the instance color tints it. */
export function buildDropBoxGeometry(): THREE.BufferGeometry {
  const body = 0xf2f2f2;
  const strap = 0x8a8a8a;
  const parts = [
    box(0.92, 0.92, 0.92, 0, 0, 0, body),
    box(1, 0.16, 1, 0, 0.3, 0, strap),
    box(1, 0.16, 1, 0, -0.3, 0, strap),
    box(0.16, 1, 1.01, 0, 0, 0, strap),
    box(1.01, 1, 0.16, 0, 0, 0, strap),
  ];
  return surf(merge(parts), 0);
}

/** Parachute: a low dome (8 panels, two-tone) on four lines; the box hangs at the origin (top at y = 0.5). */
export function buildParachuteGeometry(): THREE.BufferGeometry {
  const dome = new THREE.SphereGeometry(1.6, 8, 3, 0, Math.PI * 2, 0, Math.PI * 0.42);
  dome.scale(1, 0.6, 1);
  dome.translate(0, 2.6, 0);
  const pos = dome.getAttribute('position');
  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const a = Math.atan2(pos.getZ(i), pos.getX(i));
    const stripe = Math.floor(((a + Math.PI) / (Math.PI * 2)) * 8) % 2 === 0;
    tmpColor.setHex(stripe ? 0xffffff : 0xb8b8b8);
    colors.set([tmpColor.r, tmpColor.g, tmpColor.b], i * 3);
  }
  dome.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  const lines: THREE.BufferGeometry[] = [];
  for (let k = 0; k < 4; k++) {
    const a = (k / 4) * Math.PI * 2 + Math.PI / 4;
    const top = new THREE.Vector3(Math.cos(a) * 1.4, 2.5, Math.sin(a) * 1.4);
    const bottom = new THREE.Vector3(Math.cos(a) * 0.45, 0.5, Math.sin(a) * 0.45);
    const len = top.distanceTo(bottom);
    const g = new THREE.BoxGeometry(0.03, len, 0.03);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), top.clone().sub(bottom).normalize()));
    g.translate((top.x + bottom.x) / 2, (top.y + bottom.y) / 2, (top.z + bottom.z) / 2);
    lines.push(paint(g, 0x555555));
  }
  return surf(merge([dome, ...lines]), 0);
}

/** 2D outline of a buff emblem (stage 12c), about ±0.3 in the box's unit size. */
function emblemShape(symbol: Exclude<DropSymbol, 'none'>): THREE.Shape[] {
  const poly = (pts: readonly (readonly [number, number])[]) => new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y)));
  if (symbol === 'power') {
    // five-pointed star
    const pts: [number, number][] = [];
    for (let i = 0; i < 10; i++) {
      const a = Math.PI / 2 + (i * Math.PI) / 5;
      const r = i % 2 === 0 ? 0.32 : 0.13;
      pts.push([Math.cos(a) * r, Math.sin(a) * r - 0.02]);
    }
    return [poly(pts)];
  }
  if (symbol === 'shield') {
    const s = new THREE.Shape();
    s.moveTo(-0.24, 0.27);
    s.lineTo(0.24, 0.27);
    s.lineTo(0.24, 0.02);
    s.quadraticCurveTo(0.22, -0.2, 0, -0.31);
    s.quadraticCurveTo(-0.22, -0.2, -0.24, 0.02);
    s.closePath();
    return [s];
  }
  if (symbol === 'speed') {
    // two chevrons pointing up
    const chevron = (y: number) => poly([[-0.26, y], [0, y + 0.22], [0.26, y], [0.26, y - 0.11], [0, y + 0.11], [-0.26, y - 0.11]]);
    return [chevron(-0.17), chevron(0.06)];
  }
  // cross (medkit)
  const a = 0.09;
  const l = 0.29;
  return [poly([[-a, l], [a, l], [a, a], [l, a], [l, -a], [a, -a], [a, -l], [-a, -l], [-a, -a], [-l, -a], [-l, a], [-a, a]])];
}

/**
 * Emblem plates for a drop box (stage 12c): the symbol on the four sides and
 * the top, a hair outside the box and its straps, in the box's unit space (one
 * InstancedMesh per symbol shares the box matrices). White: tinted per instance.
 */
export function buildDropEmblemGeometry(symbol: Exclude<DropSymbol, 'none'>): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const out = 0.515;
  for (let face = 0; face < 5; face++) {
    const g = new THREE.ShapeGeometry(emblemShape(symbol), 4);
    if (face === 4) {
      g.rotateX(-Math.PI / 2);
      g.translate(0, out, 0);
    } else {
      g.translate(0, 0, out);
      g.rotateY((face * Math.PI) / 2);
    }
    parts.push(paint(g, 0xffffff));
  }
  return surf(merge(parts), 0);
}

/** Landing marker: a flat ring of radius 1 lying on the ground. */
export function buildDropRingGeometry(): THREE.BufferGeometry {
  const g = new THREE.RingGeometry(0.8, 1, 24);
  g.rotateX(-Math.PI / 2);
  return g;
}

/** Light pillar over a glowing drop (unit height, base at the origin). */
export function buildDropBeamGeometry(): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(0.12, 0.3, 1, 6, 1, true);
  g.translate(0, 0.5, 0);
  return g;
}

/**
 * Capture the flag (stage 16a): the cloth of a flag (white: the team color
 * comes from the instance color), hanging off a pole at the origin; pole top
 * at y = FLAG_POLE_H. Two folds so it reads as cloth from any side.
 */
export const FLAG_POLE_H = 3.2;
export function buildFlagClothGeometry(): THREE.BufferGeometry {
  const a = box(0.9, 0.7, 0.04, 0.47, FLAG_POLE_H - 0.4, 0, 0xffffff);
  const b = box(0.55, 0.7, 0.04, 1.15, FLAG_POLE_H - 0.48, 0.09, 0xe6e6e6);
  b.rotateY(0); // the second fold sits a bit lower and off the plane
  return surf(merge([a, b]), 0);
}

/** Flag pole with a knob (dark metal), base at the origin. */
export function buildFlagPoleGeometry(): THREE.BufferGeometry {
  const pole = new THREE.CylinderGeometry(0.05, 0.06, FLAG_POLE_H, 6);
  pole.translate(0, FLAG_POLE_H / 2, 0);
  paint(pole, 0x5a5a5a);
  const knob = new THREE.SphereGeometry(0.1, 6, 4);
  knob.translate(0, FLAG_POLE_H + 0.05, 0);
  paint(knob, 0xd8c070);
  return surf(merge([pole, knob]), 0);
}

/** Flag base pad: a low disc with a raised rim (white: tinted per team), radius 1, base at the origin. */
export function buildFlagBaseGeometry(): THREE.BufferGeometry {
  const disc = new THREE.CylinderGeometry(1, 1.05, 0.12, 16);
  disc.translate(0, 0.06, 0);
  paint(disc, 0xbcbcbc);
  const rim = new THREE.TorusGeometry(1, 0.08, 4, 16);
  rim.rotateX(Math.PI / 2);
  rim.translate(0, 0.14, 0);
  paint(rim, 0xffffff);
  return surf(merge([disc, rim]), 0);
}
