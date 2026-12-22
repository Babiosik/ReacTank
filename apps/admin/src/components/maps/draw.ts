import { designHouse, HOUSE_STYLES, MAP_OBJECTS, mirrorCell, POINT_RADIUS, type MapHouse, type PointObject, type MapRamp, type PlacedObject, type SymmetryMode } from '@tanks/shared';
import type { Clip, EditMap, Rect, ResizeLoss } from './edit';

/** Screen transform: `scale` CSS px per cell, cell (0, 0) at (ox, oy). */
export interface View {
  scale: number;
  ox: number;
  oy: number;
}

export interface Overlay {
  hover: { x: number; y: number } | null;
  /** Square brush preview (cells). */
  brush: number;
  selection: Rect | null;
  /** Ramp being dragged. */
  ramp: MapRamp | null;
  /** Object about to be placed. */
  object: PlacedObject | null;
  /** House rectangle being dragged (stage 14) and the selected house (index). */
  house: Rect | null;
  selectedHouse: number | null;
  /** Clip being pasted / moved, corner at `pasteAt`. */
  paste: Clip | null;
  pasteAt: { x: number; y: number } | null;
  /** Scale reference: Тур at (x, y) meters, heading in radians, size in meters. */
  tur: { x: number; y: number; angle: number; length: number; width: number };
  /** Resize preview: the new bounds (current cell coordinates) and what they cut away. */
  resize: { bounds: Rect; loss: ResizeLoss } | null;
  /** Check / symmetry highlights: a 1-px-per-cell image drawn over the map (`highlightImage`). */
  highlight: HTMLCanvasElement | null;
  /** Symmetric drawing: the mirror axes are drawn as dashed lines. */
  symmetry: SymmetryMode;
}

export interface HighlightGroup {
  cells: readonly number[];
  /** Color bytes, alpha included. */
  rgba: [number, number, number, number];
}

/**
 * One image (w × h pixels, a pixel per cell) holding all highlight groups;
 * later groups paint over earlier ones. Built once per check result, blitted
 * every frame (no per-cell drawing in the frame loop).
 */
export function highlightImage(w: number, h: number, groups: readonly HighlightGroup[]): HTMLCanvasElement | null {
  if (!groups.some((g) => g.cells.length)) return null;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  const img = ctx.createImageData(w, h);
  for (const g of groups) {
    const [r, gr, b, a] = g.rgba;
    for (const i of g.cells) {
      if (i < 0 || i >= w * h) continue;
      img.data[i * 4] = r;
      img.data[i * 4 + 1] = gr;
      img.data[i * 4 + 2] = b;
      img.data[i * 4 + 3] = a;
    }
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

/** Level colors: greens getting lighter with height (as on the owner's sketch). */
export function levelColor(level: number, count: number): [number, number, number] {
  const t = count <= 1 ? 0 : level / (count - 1);
  return [Math.round(88 + t * 90), Math.round(122 + t * 92), Math.round(66 + t * 70)];
}
const WALL: [number, number, number] = [62, 60, 58];
/** Stage 14 cell kinds: index = CELL_KIND (wall, cliff, hole). */
const KIND_COLORS: [number, number, number][] = [[0, 0, 0], WALL, [128, 112, 92], [14, 16, 22]];
const ZONE: Record<number, [number, number, number]> = { 1: [58, 130, 232], 2: [224, 56, 42] };

type Surface = OffscreenCanvas | HTMLCanvasElement;
type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

function surface(w: number, h: number): Surface {
  return typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h });
}
const ctx2d = (s: Surface) => s.getContext('2d') as Ctx;

/** Color of one cell: its level, a spawn zone blended in, walls on top. */
function cellColor(e: EditMap, i: number, out: [number, number, number]): void {
  const c = e.walls[i] ? (KIND_COLORS[e.walls[i]!] ?? WALL) : levelColor(e.terrain[i]!, e.meta.levels.length);
  const z = e.zones[i]!;
  if (z && !e.walls[i]) {
    const zc = ZONE[z]!;
    out[0] = Math.round(c[0] * 0.45 + zc[0] * 0.55);
    out[1] = Math.round(c[1] * 0.45 + zc[1] * 0.55);
    out[2] = Math.round(c[2] * 0.45 + zc[2] * 0.55);
  } else {
    out[0] = c[0];
    out[1] = c[1];
    out[2] = c[2];
  }
}

function arrow(ctx: Ctx, x0: number, y0: number, x1: number, y1: number, head: number): void {
  const a = Math.atan2(y1 - y0, x1 - x0);
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.moveTo(x1, y1);
  ctx.lineTo(x1 - head * Math.cos(a - 0.5), y1 - head * Math.sin(a - 0.5));
  ctx.moveTo(x1, y1);
  ctx.lineTo(x1 - head * Math.cos(a + 0.5), y1 - head * Math.sin(a + 0.5));
  ctx.stroke();
}

function drawRamp(ctx: Ctx, r: MapRamp, v: View, ghost = false): void {
  const s = v.scale;
  const x = v.ox + r.x * s;
  const y = v.oy + r.y * s;
  ctx.fillStyle = ghost ? 'rgba(255, 220, 120, 0.45)' : 'rgba(200, 180, 120, 0.55)';
  ctx.fillRect(x, y, r.w * s, r.h * s);
  ctx.strokeStyle = ghost ? '#ffd860' : '#5a4a20';
  ctx.lineWidth = Math.max(1, s / 6);
  ctx.strokeRect(x, y, r.w * s, r.h * s);
  // Arrows up the slope.
  const along = r.dir === 'E' || r.dir === 'W';
  const len = (along ? r.w : r.h) * s;
  const across = (along ? r.h : r.w) * s;
  const n = Math.max(1, Math.min(4, Math.round(across / Math.max(24, len / 2))));
  const sign = r.dir === 'E' || r.dir === 'S' ? 1 : -1;
  ctx.lineWidth = Math.max(1.5, s / 5);
  for (let k = 0; k < n; k++) {
    const c = ((k + 0.5) / n) * across;
    const a = len * 0.15;
    const b = len * 0.85;
    const [p0, p1] = sign > 0 ? [a, b] : [b, a];
    if (along) arrow(ctx, x + p0, y + c, x + p1, y + c, Math.min(12, len * 0.3));
    else arrow(ctx, x + c, y + p0, x + c, y + p1, Math.min(12, len * 0.3));
  }
  ctx.fillStyle = '#2a2410';
  if (s * Math.min(r.w, r.h) >= 18) {
    ctx.font = `${Math.min(14, s * 1.2)}px sans-serif`;
    ctx.fillText(`${r.from}→${r.to}`, x + 3, y + Math.min(14, s * 1.2));
  }
}

const OBJECT_COLORS: Record<string, string> = { house: '#c9a27a', tower: '#8f6a4a', block: '#b2afa6', crate: '#9a7448' };

/** A procedural house from above: footprint in its wall color, roof ridge, style name. */
/** Capture the flag base: a team-colored ring with a flag (at least 14 px, so it reads at any zoom). */
function drawFlagBase(ctx: Ctx, x: number, y: number, team: number, v: View): void {
  const s = v.scale;
  const cx = v.ox + (x + 0.5) * s;
  const cy = v.oy + (y + 0.5) * s;
  const r = Math.max(7, s * 0.6);
  const color = team === 0 ? '#4ea3ff' : '#ff5a4e';
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#000';
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.globalAlpha = 0.35;
  ctx.fill();
  ctx.globalAlpha = 1;
  ctx.strokeStyle = color;
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(cx - r * 0.35, cy + r * 0.7);
  ctx.lineTo(cx - r * 0.35, cy - r * 0.75);
  ctx.lineTo(cx + r * 0.6, cy - r * 0.4);
  ctx.lineTo(cx - r * 0.35, cy - r * 0.05);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.strokeStyle = '#000';
  ctx.lineWidth = 1;
  ctx.stroke();
}

/** Control point: its circle to scale (grey, dashed) and the letter in the middle (at least 14 px). */
function drawPoint(ctx: Ctx, p: PointObject, cellSize: number, v: View): void {
  const s = v.scale;
  const cx = v.ox + (p.x + 0.5) * s;
  const cy = v.oy + (p.y + 0.5) * s;
  const r = ((p.radius ?? POINT_RADIUS) / cellSize) * s;
  ctx.lineWidth = 2;
  ctx.setLineDash([6, 4]);
  ctx.strokeStyle = '#f2e9d8';
  ctx.fillStyle = 'rgba(217, 204, 184, 0.22)';
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.setLineDash([]);
  const lr = Math.max(8, s * 0.6);
  ctx.fillStyle = '#d9ccb8';
  ctx.strokeStyle = '#000';
  ctx.beginPath();
  ctx.arc(cx, cy, lr, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#10140f';
  ctx.font = `bold ${Math.round(lr * 1.3)}px sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(p.letter, cx, cy + 1);
  ctx.textAlign = 'start';
  ctx.textBaseline = 'alphabetic';
}

function drawHouse(ctx: Ctx, e: EditMap, h: MapHouse, v: View, selected = false): void {
  const cs = e.meta.cellSize;
  const d = designHouse(h.style, h.seed, h.w * cs, h.h * cs);
  const x = v.ox + h.x * v.scale;
  const y = v.oy + h.y * v.scale;
  const w = h.w * v.scale;
  const hh = h.h * v.scale;
  ctx.fillStyle = '#' + d.roofColor.toString(16).padStart(6, '0');
  ctx.fillRect(x, y, w, hh);
  ctx.strokeStyle = selected ? '#ffd860' : '#' + d.wallColor.toString(16).padStart(6, '0');
  ctx.lineWidth = selected ? 3 : Math.max(1, v.scale / 4);
  ctx.strokeRect(x, y, w, hh);
  if (d.roof !== 'flat') {
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.45)';
    ctx.lineWidth = Math.max(1, v.scale / 8);
    ctx.beginPath();
    if (d.ridgeAlongX) {
      ctx.moveTo(x + (d.roof === 'hip' ? hh / 2 : 0), y + hh / 2);
      ctx.lineTo(x + w - (d.roof === 'hip' ? hh / 2 : 0), y + hh / 2);
    } else {
      ctx.moveTo(x + w / 2, y + (d.roof === 'hip' ? w / 2 : 0));
      ctx.lineTo(x + w / 2, y + hh - (d.roof === 'hip' ? w / 2 : 0));
    }
    ctx.stroke();
  }
  if (v.scale >= 6) {
    ctx.fillStyle = '#111';
    ctx.font = `${Math.min(13, v.scale)}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText(HOUSE_STYLES[h.style]?.name ?? h.style, x + w / 2, y + hh / 2 + 4);
    ctx.textAlign = 'start';
  }
}

function drawObject(ctx: Ctx, e: EditMap, o: PlacedObject, v: View, ghost = false): void {
  const def = MAP_OBJECTS[o.type];
  if (!def) return;
  const k = v.scale / e.meta.cellSize; // px per meter
  const cx = v.ox + o.x * v.scale;
  const cy = v.oy + o.y * v.scale;
  ctx.fillStyle = ghost ? 'rgba(255, 240, 200, 0.5)' : (OBJECT_COLORS[def.model] ?? '#aaa');
  ctx.strokeStyle = ghost ? '#ffd860' : '#2b2b2b';
  ctx.lineWidth = Math.max(1, v.scale / 8);
  ctx.beginPath();
  if (def.shape.kind === 'circle') ctx.arc(cx, cy, def.shape.r * k, 0, Math.PI * 2);
  else {
    const turned = o.rot === 90 || o.rot === 270;
    const w = (turned ? def.shape.h : def.shape.w) * k;
    const h = (turned ? def.shape.w : def.shape.h) * k;
    ctx.rect(cx - w / 2, cy - h / 2, w, h);
  }
  ctx.fill();
  ctx.stroke();
  if (v.scale >= 6) {
    ctx.fillStyle = '#1d1d1d';
    ctx.font = `${Math.min(13, v.scale)}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText(def.name, cx, cy + 4);
    ctx.textAlign = 'start';
  }
}

const sameView = (a: View, b: View) => a.scale === b.scale && a.ox === b.ox && a.oy === b.oy;

/**
 * Editor canvas renderer with layers, so a brush stroke never repaints the whole map:
 * - cell image: one pixel per cell, only changed cells are rewritten;
 * - static layer (screen-sized, offscreen): background, cells, cliffs, grid,
 *   ramps, objects; repainted fully on pan / zoom / resize / `invalidate()`,
 *   else only inside the changed cells' rect (`invalidate(rect)`);
 * - each frame: the static layer is blitted and the overlay (cursor, previews,
 *   Тур, resize preview) drawn on top.
 * The visible canvas is only drawn into, never resized here, so it never shows an empty frame.
 */
export class EditorRenderer {
  private cells: { s: Surface; data: ImageData } | null = null;
  private layer: Surface | null = null;
  private view: View | null = null;
  private map: EditMap | null = null;
  private full = true;
  private dirty: Rect | null = null;
  private readonly rgb: [number, number, number] = [0, 0, 0];
  /** Last frame's render time, ms (moving average), for the status bar. */
  frameMs = 0;

  /** Marks cells as changed (no rect = everything: size, levels, ramps, objects...). */
  invalidate(r?: Rect): void {
    if (!r) {
      this.full = true;
      return;
    }
    const d = this.dirty;
    if (!d) this.dirty = { ...r };
    else {
      const x1 = Math.max(d.x + d.w, r.x + r.w);
      const y1 = Math.max(d.y + d.h, r.y + r.h);
      d.x = Math.min(d.x, r.x);
      d.y = Math.min(d.y, r.y);
      d.w = x1 - d.x;
      d.h = y1 - d.y;
    }
  }

  /** Draws a frame. `dpr` = canvas pixels per CSS pixel (the view is in CSS pixels). */
  render(ctx: CanvasRenderingContext2D, e: EditMap, v: View, o: Overlay, dpr: number): void {
    const t0 = performance.now();
    const cw = ctx.canvas.width;
    const ch = ctx.canvas.height;
    const { width: w, height: h } = e.meta;
    if (this.map !== e || !this.cells || this.cells.data.width !== w || this.cells.data.height !== h) this.full = true;
    if (!this.layer || this.layer.width !== cw || this.layer.height !== ch) {
      this.layer = surface(cw, ch);
      this.full = true;
    }
    // Pan / zoom keeps the cell image, only the layer is repainted.
    const moved = !this.view || !sameView(this.view, v);
    if (this.full) {
      this.updateCells(e, null);
      this.paintLayer(e, v, dpr, null);
    } else {
      const r = this.dirty && clipRect(this.dirty, w, h);
      if (r) this.updateCells(e, r);
      if (moved) this.paintLayer(e, v, dpr, null);
      else if (r) this.paintLayer(e, v, dpr, r);
    }
    this.full = false;
    this.dirty = null;
    this.map = e;
    this.view = { ...v };

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(this.layer as CanvasImageSource, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawOverlay(ctx, e, v, o);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.frameMs = this.frameMs * 0.8 + (performance.now() - t0) * 0.2;
  }

  /** Rewrites the cell image (all cells or a rect). */
  private updateCells(e: EditMap, r: Rect | null): void {
    const { width: w, height: h } = e.meta;
    if (!this.cells || this.cells.data.width !== w || this.cells.data.height !== h) {
      this.cells = { s: surface(w, h), data: new ImageData(w, h) };
      r = null;
    }
    const rr = r ?? { x: 0, y: 0, w, h };
    const d = this.cells.data.data;
    const c = this.rgb;
    for (let y = rr.y; y < rr.y + rr.h; y++) {
      for (let x = rr.x; x < rr.x + rr.w; x++) {
        const i = y * w + x;
        cellColor(e, i, c);
        d[i * 4] = c[0];
        d[i * 4 + 1] = c[1];
        d[i * 4 + 2] = c[2];
        d[i * 4 + 3] = 255;
      }
    }
    ctx2d(this.cells.s).putImageData(this.cells.data, 0, 0, rr.x, rr.y, rr.w, rr.h);
  }

  /** Repaints the static layer, all of it or only over the cells of `r` (+ 1 cell for cliff lines). */
  private paintLayer(e: EditMap, v: View, dpr: number, r: Rect | null): void {
    const ctx = ctx2d(this.layer!);
    const { width: w, height: h } = e.meta;
    const s = v.scale;
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    let x0 = 0;
    let y0 = 0;
    let x1 = w;
    let y1 = h;
    if (r) {
      x0 = Math.max(0, r.x - 1);
      y0 = Math.max(0, r.y - 1);
      x1 = Math.min(w, r.x + r.w + 1);
      y1 = Math.min(h, r.y + r.h + 1);
      ctx.beginPath();
      ctx.rect(v.ox + x0 * s, v.oy + y0 * s, (x1 - x0) * s, (y1 - y0) * s);
      ctx.clip();
    } else {
      ctx.fillStyle = '#1a1d21';
      ctx.fillRect(0, 0, this.layer!.width / dpr, this.layer!.height / dpr);
      // Free field around the map: strokes there grow the map.
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
      ctx.setLineDash([4, 4]);
      ctx.lineWidth = 1;
      ctx.strokeRect(v.ox - 0.5, v.oy - 0.5, w * s + 1, h * s + 1);
      ctx.setLineDash([]);
    }
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(this.cells!.s as CanvasImageSource, v.ox, v.oy, w * s, h * s);

    // Cliff edges between different levels (not across ramps / walls).
    if (s >= 3) {
      const onRamp = new Uint8Array(w * h);
      for (const p of e.ramps) for (let y = p.y; y < p.y + p.h; y++) for (let x = p.x; x < p.x + p.w; x++) onRamp[y * w + x] = 1;
      ctx.strokeStyle = 'rgba(20, 30, 10, 0.85)';
      ctx.lineWidth = Math.max(1, s / 6);
      ctx.beginPath();
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const i = y * w + x;
          if (e.walls[i] || onRamp[i]) continue;
          if (x + 1 < w && !e.walls[i + 1] && !onRamp[i + 1] && e.terrain[i + 1] !== e.terrain[i]) {
            ctx.moveTo(v.ox + (x + 1) * s, v.oy + y * s);
            ctx.lineTo(v.ox + (x + 1) * s, v.oy + (y + 1) * s);
          }
          if (y + 1 < h && !e.walls[i + w] && !onRamp[i + w] && e.terrain[i + w] !== e.terrain[i]) {
            ctx.moveTo(v.ox + x * s, v.oy + (y + 1) * s);
            ctx.lineTo(v.ox + (x + 1) * s, v.oy + (y + 1) * s);
          }
        }
      }
      ctx.stroke();
    }

    // Grid when zoomed in.
    if (s >= 8) {
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.12)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = x0; x <= x1; x++) {
        ctx.moveTo(Math.round(v.ox + x * s) + 0.5, v.oy + y0 * s);
        ctx.lineTo(Math.round(v.ox + x * s) + 0.5, v.oy + y1 * s);
      }
      for (let y = y0; y <= y1; y++) {
        ctx.moveTo(v.ox + x0 * s, Math.round(v.oy + y * s) + 0.5);
        ctx.lineTo(v.ox + x1 * s, Math.round(v.oy + y * s) + 0.5);
      }
      ctx.stroke();
    }

    const area = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    for (const p of e.ramps) if (!r || overlapsRect(p, area)) drawRamp(ctx, p, v);
    for (const ob of e.objects) if (!r || Math.abs(ob.x - (x0 + x1) / 2) < (x1 - x0) / 2 + 8 && Math.abs(ob.y - (y0 + y1) / 2) < (y1 - y0) / 2 + 8) drawObject(ctx, e, ob, v);
    for (const h of e.houses) if (!r || overlapsRect(h, area)) drawHouse(ctx, e, h, v);
    for (const f of e.meta.modeObjects) {
      if (f.type === 'flag') drawFlagBase(ctx, f.x, f.y, f.team, v);
      else drawPoint(ctx, f, e.meta.cellSize, v);
    }
    ctx.restore();
  }
}

const overlapsRect = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

function clipRect(r: Rect, w: number, h: number): Rect | null {
  const x0 = Math.max(0, r.x);
  const y0 = Math.max(0, r.y);
  const x1 = Math.min(w, r.x + r.w);
  const y1 = Math.min(h, r.y + r.h);
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}

function drawOverlay(ctx: CanvasRenderingContext2D, e: EditMap, v: View, o: Overlay): void {
  const s = v.scale;
  if (o.ramp) drawRamp(ctx, o.ramp, v, true);
  if (o.object) drawObject(ctx, e, o.object, v, true);
  if (o.selectedHouse !== null && e.houses[o.selectedHouse]) drawHouse(ctx, e, e.houses[o.selectedHouse]!, v, true);
  if (o.house) {
    ctx.fillStyle = 'rgba(255, 216, 96, 0.3)';
    ctx.fillRect(v.ox + o.house.x * s, v.oy + o.house.y * s, o.house.w * s, o.house.h * s);
    ctx.strokeStyle = '#ffd860';
    ctx.lineWidth = 2;
    ctx.strokeRect(v.ox + o.house.x * s, v.oy + o.house.y * s, o.house.w * s, o.house.h * s);
  }
  if (o.paste && o.pasteAt) {
    ctx.fillStyle = 'rgba(255, 216, 96, 0.25)';
    ctx.fillRect(v.ox + o.pasteAt.x * s, v.oy + o.pasteAt.y * s, o.paste.w * s, o.paste.h * s);
    ctx.strokeStyle = '#ffd860';
    ctx.setLineDash([6, 4]);
    ctx.strokeRect(v.ox + o.pasteAt.x * s, v.oy + o.pasteAt.y * s, o.paste.w * s, o.paste.h * s);
    ctx.setLineDash([]);
  }
  if (o.selection) {
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([5, 4]);
    ctx.strokeRect(v.ox + o.selection.x * s, v.oy + o.selection.y * s, o.selection.w * s, o.selection.h * s);
    ctx.setLineDash([]);
  }
  if (o.resize) {
    // What a resize would cut away (red) and the new bounds.
    const w = e.meta.width;
    ctx.fillStyle = 'rgba(255, 40, 40, 0.55)';
    for (const i of o.resize.loss.cells) {
      const x = i % w;
      ctx.fillRect(v.ox + x * s, v.oy + ((i - x) / w) * s, Math.max(1, s), Math.max(1, s));
    }
    ctx.strokeStyle = '#ff4d4d';
    ctx.lineWidth = 2;
    for (const p of o.resize.loss.ramps) ctx.strokeRect(v.ox + p.x * s, v.oy + p.y * s, p.w * s, p.h * s);
    for (const ob of o.resize.loss.objects) {
      ctx.beginPath();
      ctx.arc(v.ox + ob.x * s, v.oy + ob.y * s, Math.max(4, s), 0, Math.PI * 2);
      ctx.stroke();
    }
    const b = o.resize.bounds;
    ctx.strokeStyle = '#ffd860';
    ctx.lineWidth = 2;
    ctx.setLineDash([8, 5]);
    ctx.strokeRect(v.ox + b.x * s, v.oy + b.y * s, b.w * s, b.h * s);
    ctx.setLineDash([]);
  }
  if (o.highlight) {
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(o.highlight, v.ox, v.oy, e.meta.width * s, e.meta.height * s);
  }
  if (o.symmetry !== 'none') {
    const mw = e.meta.width * s;
    const mh = e.meta.height * s;
    ctx.strokeStyle = 'rgba(255, 120, 255, 0.85)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([10, 6]);
    ctx.beginPath();
    if (o.symmetry !== 'mirror-y') {
      ctx.moveTo(v.ox + mw / 2, v.oy);
      ctx.lineTo(v.ox + mw / 2, v.oy + mh);
    }
    if (o.symmetry !== 'mirror-x') {
      ctx.moveTo(v.ox, v.oy + mh / 2);
      ctx.lineTo(v.ox + mw, v.oy + mh / 2);
    }
    ctx.stroke();
    ctx.setLineDash([]);
    if (o.symmetry === 'rotate') {
      ctx.beginPath();
      ctx.arc(v.ox + mw / 2, v.oy + mh / 2, 6, 0, Math.PI * 2);
      ctx.stroke();
    }
    if (o.hover && o.brush > 0) {
      const [mx, my] = mirrorCell(e.meta.width, e.meta.height, o.hover.x, o.hover.y, o.symmetry);
      const r0 = -Math.floor((o.brush - 1) / 2);
      // The brush square's mirror: its far corner maps to the near one.
      const x0 = o.symmetry === 'mirror-y' ? mx + r0 : mx - r0 - o.brush + 1;
      const y0 = o.symmetry === 'mirror-x' ? my + r0 : my - r0 - o.brush + 1;
      ctx.strokeStyle = 'rgba(255, 120, 255, 0.9)';
      ctx.strokeRect(v.ox + x0 * s, v.oy + y0 * s, o.brush * s, o.brush * s);
    }
  }
  if (o.hover && o.brush > 0) {
    const r0 = -Math.floor((o.brush - 1) / 2);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(v.ox + (o.hover.x + r0) * s, v.oy + (o.hover.y + r0) * s, o.brush * s, o.brush * s);
  }

  // Тур: the scale reference (hull rectangle + turret + barrel).
  const k = s / e.meta.cellSize;
  const t = o.tur;
  ctx.save();
  ctx.translate(v.ox + t.x * k, v.oy + t.y * k);
  ctx.rotate(t.angle);
  ctx.fillStyle = 'rgba(40, 70, 140, 0.85)';
  ctx.strokeStyle = '#e8eefc';
  ctx.lineWidth = 1.5;
  ctx.fillRect((-t.length / 2) * k, (-t.width / 2) * k, t.length * k, t.width * k);
  ctx.strokeRect((-t.length / 2) * k, (-t.width / 2) * k, t.length * k, t.width * k);
  ctx.beginPath();
  ctx.arc(0, 0, t.width * 0.3 * k, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(t.length * 0.75 * k, 0);
  ctx.stroke();
  ctx.restore();
}
