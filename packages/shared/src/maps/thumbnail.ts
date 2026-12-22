import type { HullConfig } from '../config/types';
import { CELL_HOLE, CELL_WALL, WALL_CLIFF, WALL_HOUSE, WALL_OBJECT } from '../map';
import { buildGridMap } from './build';
import type { MapData } from './format';

/**
 * Map thumbnail (stage 13b): a top view as RGBA pixels, pure. The admin
 * encodes it as PNG when a map is published (lobby lists, «Create battle»);
 * the lobby draws the same pixels itself for maps without a stored one
 * (built-ins offline). Levels are greens getting lighter with height (as in
 * the editor), cliffs dark edges, walls grey, objects brown, ramps striped,
 * spawn zones tinted blue / red.
 */
export interface MapThumbnail {
  width: number;
  height: number;
  /** width × height × 4 bytes. */
  rgba: Uint8Array;
}

/** Longest side of a thumbnail, pixels. */
export const THUMB_MAX_PX = 160;

export function mapThumbnail(map: MapData, hulls: Record<string, HullConfig>, maxPx = THUMB_MAX_PX): MapThumbnail {
  const g = buildGridMap(map, hulls);
  const side = Math.max(map.width, map.height);
  // Whole pixels per cell when the map is small, else cells per pixel (nearest).
  const scale = side <= maxPx ? Math.max(1, Math.floor(maxPx / side)) : maxPx / side;
  const width = Math.max(1, Math.round(map.width * scale));
  const height = Math.max(1, Math.round(map.height * scale));
  const rgba = new Uint8Array(width * height * 4);

  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < g.cells.length; i++) {
    if (g.cells[i] !== 0) continue;
    lo = Math.min(lo, g.heights[i]!);
    hi = Math.max(hi, g.heights[i]!);
  }
  if (!Number.isFinite(lo)) lo = hi = 0;
  const span = hi - lo || 1;
  const ground = (cx: number, cy: number) => {
    const i = cy * map.width + cx;
    return g.cells[i] !== 0 ? -Infinity : g.heights[i]! + (g.rampDir[i] ? (g.rampSlope[i]! * map.cellSize) / 2 : 0);
  };

  for (let py = 0; py < height; py++) {
    const cy = Math.min(map.height - 1, Math.floor(py / scale));
    for (let px = 0; px < width; px++) {
      const cx = Math.min(map.width - 1, Math.floor(px / scale));
      const i = cy * map.width + cx;
      let r: number;
      let gr: number;
      let b: number;
      if (g.cells[i] === CELL_WALL) {
        if (g.wallKind[i] === WALL_OBJECT) [r, gr, b] = [139, 104, 72];
        else if (g.wallKind[i] === WALL_HOUSE) [r, gr, b] = [168, 92, 70];
        else if (g.wallKind[i] === WALL_CLIFF) [r, gr, b] = [112, 104, 92];
        else [r, gr, b] = [70, 74, 80];
      } else if (g.cells[i] === CELL_HOLE) {
        [r, gr, b] = [18, 20, 26];
      } else {
        const h = ground(cx, cy);
        const t = Math.min(1, Math.max(0, (h - lo) / span));
        [r, gr, b] = [88 + t * 90, 122 + t * 92, 66 + t * 70];
        if (g.rampDir[i] && (px + py) % 4 < 2) [r, gr, b] = [r + 18, gr + 18, b + 18];
        // A cliff down to a neighbor: dark edge.
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const nx = cx + dx;
          const ny = cy + dy;
          if (nx < 0 || ny < 0 || nx >= map.width || ny >= map.height) continue;
          const n = ground(nx, ny);
          if (n !== -Infinity && h - n > 1) {
            r *= 0.6;
            gr *= 0.6;
            b *= 0.6;
            break;
          }
        }
        const z = map.zones[cy]![cx];
        if (z === '1') [r, gr, b] = [r * 0.45 + 50 * 0.55, gr * 0.45 + 110 * 0.55, b * 0.45 + 230 * 0.55];
        else if (z === '2') [r, gr, b] = [r * 0.45 + 230 * 0.55, gr * 0.45 + 60 * 0.55, b * 0.45 + 60 * 0.55];
      }
      const o = (py * width + px) * 4;
      rgba[o] = Math.round(Math.min(255, r));
      rgba[o + 1] = Math.round(Math.min(255, gr));
      rgba[o + 2] = Math.round(Math.min(255, b));
      rgba[o + 3] = 255;
    }
  }
  return { width, height, rgba };
}
