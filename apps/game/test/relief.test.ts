import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { blankMap, CELL_WALL, HULLS, loadMap, mapDataOrThrow, WALL_CLIFF, WALL_PLAIN, type GridMap, type MapData } from '@tanks/shared';
import { buildHousesGeometry } from '../src/render/houses';
import { buildWallGeometry } from '../src/render/models';
import { buildCliffGeometry, buildVoidEdgeGeometry, buildWallReliefGeometry, CLIFF_SKIRT, VOID_DROP } from '../src/render/relief';

/** Stage 14 relief: uneven walls / cliffs stay inside their cells (collisions stay on the grid), drops reach the fog. */

function paint(m: MapData, x0: number, y0: number, x1: number, y1: number, ch: string): void {
  for (let y = y0; y <= y1; y++) {
    const row = [...m.walls[y]!];
    for (let x = x0; x <= x1; x++) row[x] = ch;
    m.walls[y] = row.join('');
  }
}

function testMap(edit: (m: MapData) => void = () => {}): GridMap {
  const m = blankMap({ id: 'r', name: 'r', width: 30, height: 24, cellSize: 1 });
  paint(m, 5, 5, 14, 5, '#');
  paint(m, 10, 6, 10, 12, '#');
  paint(m, 20, 1, 28, 6, '^');
  paint(m, 16, 14, 20, 18, 'o');
  m.houses.push({ x: 3, y: 14, w: 7, h: 6, style: 'house2', seed: 3 });
  edit(m);
  return loadMap(mapDataOrThrow(m, HULLS));
}

/** Every vertex (x, z) of `g` lies in (or on the edge of) a cell for which `ok` holds. */
function insideCells(g: THREE.BufferGeometry, map: GridMap, ok: (cx: number, cy: number) => boolean, eps = 1e-4): string[] {
  const p = g.getAttribute('position');
  const bad: string[] = [];
  const cs = map.cellSize;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const z = p.getZ(i);
    let hit = false;
    for (const dx of [-eps, eps]) for (const dz of [-eps, eps]) if (ok(Math.floor((x + dx) / cs), Math.floor((z + dz) / cs))) hit = true;
    if (!hit) bad.push(`${x.toFixed(3)},${z.toFixed(3)}`);
  }
  return bad;
}

const kind = (map: GridMap, k: number) => (cx: number, cy: number) =>
  cx >= 0 && cy >= 0 && cx < map.width && cy < map.height && map.cells[cy * map.width + cx] === CELL_WALL && map.wallKind[cy * map.width + cx] === k;

describe('uneven walls (stage 14)', () => {
  it('stay inside their wall cells: the grid collision is unchanged', () => {
    const map = testMap();
    const before = map.cells.slice();
    const g = buildWallReliefGeometry(map)!;
    expect(insideCells(g, map, kind(map, WALL_PLAIN))).toEqual([]);
    expect(map.cells).toEqual(before);
  });

  it('the edges are uneven: tops chipped, faces displaced by a few centimeters at most', () => {
    const map = testMap();
    const p = buildWallReliefGeometry(map)!.getAttribute('position');
    const tops = new Set<string>();
    let maxInset = 0;
    for (let i = 0; i < p.count; i++) {
      const y = p.getY(i);
      if (y > 1) tops.add(y.toFixed(3));
      const fx = p.getX(i) - Math.round(p.getX(i));
      const fz = p.getZ(i) - Math.round(p.getZ(i));
      maxInset = Math.max(maxInset, Math.min(Math.abs(fx), Math.abs(fz)));
    }
    expect(tops.size).toBeGreaterThan(2);
    expect(maxInset).toBeGreaterThan(0.005);
    expect(maxInset).toBeLessThanOrEqual(0.06 + 1e-6);
  });
});

describe('cliffs and void edges (stage 14)', () => {
  it('cliff rock stays inside cliff cells; only the skirt goes past the map edge', () => {
    const map = testMap();
    const g = buildCliffGeometry(map)!;
    const W = map.width * map.cellSize;
    const H = map.height * map.cellSize;
    const p = g.getAttribute('position');
    let outside = 0;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i);
      const z = p.getZ(i);
      if (x < -1e-6 || z < -1e-6 || x > W + 1e-6 || z > H + 1e-6) {
        outside++;
        expect(Math.max(-x, -z, x - W, z - H)).toBeLessThanOrEqual(CLIFF_SKIRT + 1e-6);
        continue;
      }
      const cx = Math.min(map.width - 1, Math.floor(x));
      const cy = Math.min(map.height - 1, Math.floor(z));
      const near = [-1e-4, 1e-4].some((d) => [-1e-4, 1e-4].some((e) => kind(map, WALL_CLIFF)(Math.floor(x + d), Math.floor(z + e))));
      expect(near, `${x},${z} (${cx},${cy})`).toBe(true);
    }
    expect(outside).toBeGreaterThan(0);
    // cliff tops at the sim height
    let top = 0;
    for (let i = 0; i < p.count; i++) top = Math.max(top, p.getY(i));
    expect(top).toBeGreaterThanOrEqual(8);
  });

  it('holes and open edges get rock drops into the fog; a closed map has no skirt when cliffs are gone', () => {
    const map = testMap();
    const drops = buildVoidEdgeGeometry(map)!;
    drops.computeBoundingBox();
    expect(drops.boundingBox!.min.y).toBeCloseTo(-VOID_DROP, 5);
    const open = testMap((m) => {
      m.openEdges = true;
      m.walls = m.walls.map((r) => r.replace(/\^/g, '.'));
    });
    expect(buildCliffGeometry(open)).toBeNull();
    const edges = buildVoidEdgeGeometry(open)!;
    expect(edges.getAttribute('position').count).toBeGreaterThan(drops.getAttribute('position').count);
  });
});

describe('procedural houses (stage 14)', () => {
  it('stay on their footprint (roof overhang aside), one mesh with the walls, and differ by seed', () => {
    const map = testMap();
    const g = buildHousesGeometry(map)!;
    g.computeBoundingBox();
    const b = g.boundingBox!;
    const h = map.houses[0]!;
    expect(b.min.x).toBeGreaterThanOrEqual(h.x0 - 0.5);
    expect(b.max.x).toBeLessThanOrEqual(h.x1 + 0.5);
    expect(b.min.z).toBeGreaterThanOrEqual(h.y0 - 0.5);
    expect(b.max.z).toBeLessThanOrEqual(h.y1 + 0.5);
    const other = testMap((m) => (m.houses[0]!.seed = 99));
    const a = Array.from(g.getAttribute('color').array as Float32Array);
    const c = Array.from(buildHousesGeometry(other)!.getAttribute('color').array as Float32Array);
    expect(a).not.toEqual(c);
    // everything solid is one geometry (one draw call)
    expect(buildWallGeometry(map).getAttribute('surf')).toBeDefined();
  });
});
