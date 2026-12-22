import { defaultNavSub } from '../bots/nav';

/**
 * Map size limits for the editor (data). The file format allows up to
 * `MAX_MAP_CELLS` per side; the editor keeps maps inside the weak-PC budget:
 * the ground mesh is 2 triangles per cell (frame budget 50-80k triangles,
 * tanks and props included) and bot navigation scans `navCells` cells
 * (clearance at load, A* per path). Built-ins: sandbox 78×78 (6k cells, 6k nav
 * cells), arena 24×24 at 4 m (576 cells, 5k nav cells).
 */
export const MAP_SIZE = {
  /** Cells per side. */
  min: 8,
  max: 160,
  /** Above this the map counts as heavy (ground ≈ 24k triangles). */
  heavyCells: 12000,
  /** Nav grid cells above which bots' pathfinding counts as heavy (≈ 2.5× sandbox). */
  heavyNavCells: 16000,
} as const;

export interface MapWeight {
  cells: number;
  navCells: number;
  /** Ground mesh triangles, worst case (no wall cells). */
  groundTriangles: number;
  /** Human-readable reasons the map is heavy (empty = fine). */
  heavy: string[];
}

export function mapWeight(width: number, height: number, cellSize: number): MapWeight {
  const sub = defaultNavSub(cellSize);
  const cells = width * height;
  const navCells = cells * sub * sub;
  const heavy: string[] = [];
  if (cells > MAP_SIZE.heavyCells) heavy.push(`${cells} cells: the ground alone is up to ${Math.round((cells * 2) / 1000)}k triangles (budget 50-80k per frame)`);
  if (navCells > MAP_SIZE.heavyNavCells) heavy.push(`${navCells} navigation cells: bots' pathfinding gets slow on a weak PC`);
  return { cells, navCells, groundTriangles: cells * 2, heavy };
}
