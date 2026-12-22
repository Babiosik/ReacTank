import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { BUILTIN_MAPS, createDefaultConfig, loadMap, MAP_OBJECTS, PLAYABLE_HULLS } from '@tanks/shared';
import { buildHullGeometry, buildObjectGeometry, buildTurretGeometry, buildWallGeometry, tankPalette, turretX, turretY } from '../src/render/models';

const config = createDefaultConfig();
const pal = tankPalette(config.paints[Object.keys(config.paints)[0]!]!, 'blue');

const triangles = (g: THREE.BufferGeometry) => (g.index ? g.index.count : g.getAttribute('position').count) / 3;

function box(g: THREE.BufferGeometry): THREE.Box3 {
  g.computeBoundingBox();
  return g.boundingBox!;
}

/** Model x/z extent of the vertices within `r` of the vertical axis through (x, 0). */
function topNear(g: THREE.BufferGeometry, x: number, r: number): number {
  const p = g.getAttribute('position');
  let top = -Infinity;
  for (let i = 0; i < p.count; i++) if (Math.hypot(p.getX(i) - x, p.getZ(i)) < r) top = Math.max(top, p.getY(i));
  return top;
}

describe('hull models (stage 10b)', () => {
  for (const id of PLAYABLE_HULLS) {
    it(`${id}: matches the hit box, deck under the turret mount, low-poly with UVs and paint`, () => {
      const h = config.hulls[id]!;
      const g = buildHullGeometry(pal, id, h);
      const b = box(g);
      expect(b.max.x - b.min.x).toBeCloseTo(h.length, 1);
      expect(b.max.z - b.min.z).toBeCloseTo(h.width, 1);
      expect(b.min.y).toBeGreaterThanOrEqual(-0.001);
      expect(b.max.y).toBeLessThanOrEqual(h.height + 0.01);
      // the turret ring tops out exactly at the mount point
      expect(topNear(g, turretX(h), 0.3)).toBeCloseTo(turretY(h), 1);
      expect(triangles(g)).toBeLessThanOrEqual(1500);
      for (const a of ['uv', 'color', 'normal', 'paintShade']) expect(g.getAttribute(a), a).toBeDefined();
    });
  }

  it('silhouettes differ: no two hulls share proportions (length / width / mount height)', () => {
    const keys = PLAYABLE_HULLS.map((id) => {
      const h = config.hulls[id]!;
      return `${h.length.toFixed(1)}:${h.width.toFixed(1)}:${h.turretMountHeight.toFixed(1)}:${h.turretMountX.toFixed(1)}`;
    });
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('turret models (stage 10b)', () => {
  for (const id of Object.keys(config.weapons)) {
    it(`${id}: the barrel ends at muzzleLength, at most ~800 triangles, mod stripes merged in`, () => {
      const m = config.weapons[id]!.muzzleLength;
      const g = buildTurretGeometry(pal, id, m, 0);
      expect(box(g).max.x).toBeCloseTo(m, 1);
      expect(triangles(g)).toBeLessThanOrEqual(800);
      const g3 = buildTurretGeometry(pal, id, m, 3);
      expect(triangles(g3)).toBeGreaterThan(triangles(g));
      expect(g3.getAttribute('paintShade').count).toBe(g3.getAttribute('position').count);
    });
  }
});

describe('map object models (stage 13a)', () => {
  for (const [type, def] of Object.entries(MAP_OBJECTS)) {
    it(`${type}: fills its collision footprint and height, low-poly with UVs`, () => {
      const g = buildObjectGeometry({ type, x: 0, y: 0, rot: 0, base: 0 });
      const b = box(g);
      const w = def.shape.kind === 'box' ? def.shape.w : def.shape.r * 2;
      const d = def.shape.kind === 'box' ? def.shape.h : def.shape.r * 2;
      expect(b.max.x - b.min.x).toBeGreaterThan(w * 0.9);
      expect(b.max.x - b.min.x).toBeLessThan(w + 0.8);
      expect(b.max.z - b.min.z).toBeGreaterThan(d * 0.9);
      expect(b.max.z - b.min.z).toBeLessThan(d + 0.8);
      expect(b.min.y).toBeGreaterThanOrEqual(-0.001);
      expect(b.max.y).toBeGreaterThan(def.height * 0.95);
      expect(b.max.y).toBeLessThan(def.height + 1);
      expect(triangles(g)).toBeLessThanOrEqual(700);
      for (const a of ['uv', 'color', 'normal', 'surf']) expect(g.getAttribute(a), a).toBeDefined();
    });
  }

  it('a 90° turn swaps the sides', () => {
    const b = box(buildObjectGeometry({ type: 'block', x: 0, y: 0, rot: 90, base: 0 }));
    expect(b.max.z - b.min.z).toBeCloseTo(MAP_OBJECTS.block!.shape.kind === 'box' ? MAP_OBJECTS.block!.shape.w : 0, 1);
  });

  it('sandbox walls + objects stay one cheap mesh', () => {
    expect(triangles(buildWallGeometry(loadMap(BUILTIN_MAPS.sandbox!)))).toBeLessThan(12000);
  });
});
