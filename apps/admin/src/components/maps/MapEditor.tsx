'use client';

import {
  checkMap,
  mapModes,
  MAX_POINT_RADIUS,
  MIN_POINT_RADIUS,
  MODE_NAMES,
  POINT_RADIUS,
  forEachObjectCell,
  GROUND_SURFACES,
  HOUSE_STYLE_IDS,
  HOUSE_STYLES,
  levelHeight,
  MAP_OBJECTS,
  MAP_SIZE,
  mapWeight,
  mapToJson,
  parseMapData,
  symmetryDiff,
  SYMMETRY_MODES,
  type HullConfig,
  type MapIssue,
  type MapData,
  type MapRamp,
  type PlacedObject,
  type SymmetryMode,
} from '@tanks/shared';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { archiveMapAction, discardMapDraftAction, publishMapAction, rollbackMapAction, saveMapDraftAction, type ActionState } from '@/app/actions';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { SizeDialog } from './SizeDialog';
import { EditorRenderer, highlightImage, levelColor, type Overlay, type View } from './draw';
import {
  addHouseSym,
  addObjectSym,
  addRamp,
  addRampTwin,
  anchoredRect,
  brushCells,
  clearRegion,
  clone,
  contentRect,
  copyRegion,
  eraseSym,
  fillSym,
  fromEdit,
  growToCell,
  houseAt,
  inside,
  lineCells,
  lossCount,
  mirrorCells,
  objectCenter,
  paintSym,
  pasteClip,
  placeFlagSym,
  placePointSym,
  randomHouseSeed,
  rectBetween,
  removeLevel,
  resizeLoss,
  resizeMap,
  setFrame,
  toEdit,
  CELL_KIND,
  type Anchor,
  type Clip,
  type EditMap,
  type Rect,
} from './edit';

type Tool = 'level' | 'wall' | 'cliff' | 'hole' | 'house' | 'ramp' | 'object' | 'zone' | 'flag' | 'point' | 'erase' | 'fill' | 'select' | 'tur';
/** Brush tools that paint the `walls` (cell kind) layer, and their value. */
const KIND_TOOLS: Partial<Record<Tool, number>> = { wall: CELL_KIND.wall, cliff: CELL_KIND.cliff, hole: CELL_KIND.hole };
const BRUSH_TOOLS: readonly Tool[] = ['level', 'wall', 'cliff', 'hole', 'zone', 'erase'];

const TOOLS: { id: Tool; key: string; label: string; hint: string }[] = [
  { id: 'level', key: 'B', label: 'Height', hint: 'Paint the selected level (0-9 picks it, [ ] brush size)' },
  { id: 'wall', key: 'W', label: 'Wall', hint: 'Paint walls (one cell thick)' },
  { id: 'cliff', key: 'K', label: 'Cliff', hint: 'Paint cliffs: unreachable rock ledges (the map boundary), any shape' },
  { id: 'hole', key: 'H', label: 'Hole', hint: 'Paint holes: no ground, tanks fall into the void' },
  { id: 'house', key: 'U', label: 'House', hint: 'Drag a rectangle: a procedural house fills it; click a house to pick it' },
  { id: 'ramp', key: 'A', label: 'Ramp', hint: 'Drag from the foot up to the top; rises to the level past its end (or the selected one)' },
  { id: 'object', key: 'O', label: 'Object', hint: 'Click to place, Q turns 90°' },
  { id: 'zone', key: 'P', label: 'Spawn', hint: 'Paint a spawn zone; X switches blue / red' },
  { id: 'flag', key: 'G', label: 'Flag base', hint: 'Capture the flag: click to put the team flag base (X switches blue / red; with symmetry the other base goes on the mirror)' },
  { id: 'point', key: 'N', label: 'Control point', hint: 'Control points: click to put a point (next free letter, the radius below); click a point to remove it; with symmetry a second one goes on the mirror' },
  { id: 'erase', key: 'E', label: 'Eraser', hint: 'Removes walls, zones, ramps and objects (keeps the ground level)' },
  { id: 'fill', key: 'F', label: 'Fill', hint: 'Fills an area with the selected level; Shift = spawn zone' },
  { id: 'select', key: 'S', label: 'Select', hint: 'Drag a rectangle; drag it to move (Alt = copy), Delete, Ctrl+C / X / V' },
  { id: 'tur', key: 'T', label: 'Тур', hint: 'Drag the Тур silhouette (scale reference); Q turns it' },
];

const UNDO_LIMIT = 80;
const AUTOSAVE_MS = 1200;

export interface MapVersionRow {
  id: number;
  comment: string;
  publishedAt: string | null;
  isActive: boolean;
}

export interface MapEditorProps {
  initial: MapData;
  hulls: Record<string, HullConfig>;
  versions: MapVersionRow[];
  hasDraft: boolean;
  /** Game client URL (test drive / 3D preview open it with `?map=draft:<id>`). */
  gameUrl: string;
  /** Supply drop clearance of the active config (the «few drops» check). */
  dropClearance: number;
}

const SYMMETRY_LABELS: Record<SymmetryMode, string> = { none: 'Off', 'mirror-x': 'Mirror X', 'mirror-y': 'Mirror Y', rotate: '180°' };
const SYMMETRY_HINTS: Record<SymmetryMode, string> = {
  none: 'No symmetry',
  'mirror-x': 'Left ↔ right: every stroke is repeated on the other side (spawn zones swap teams)',
  'mirror-y': 'Top ↔ bottom: every stroke is repeated on the other side (spawn zones swap teams)',
  rotate: 'Rotation by 180° around the center (spawn zones swap teams)',
};

function downloadJson(map: MapData): void {
  const url = URL.createObjectURL(new Blob([mapToJson(map)], { type: 'application/json' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: `${map.id}.json` });
  a.click();
  URL.revokeObjectURL(url);
}

export function MapEditor({ initial, hulls, versions, hasDraft, gameUrl, dropClearance }: MapEditorProps) {
  const router = useRouter();
  const edit = useRef<EditMap>(toEdit(initial));
  const undo = useRef<EditMap[]>([]);
  const redo = useRef<EditMap[]>([]);
  const [rev, setRev] = useState(0);
  const renderer = useRef<EditorRenderer | null>(null);
  renderer.current ??= new EditorRenderer();
  /** Commits a change to React state (validation, autosave, undo buttons); repaints the whole map unless `cellsOnly`. */
  const bump = useCallback((cellsOnly = false) => {
    if (!cellsOnly) renderer.current!.invalidate();
    setRev((r) => r + 1);
  }, []);
  /** Snapshot before a change (one per stroke). */
  const begin = useCallback(() => {
    undo.current.push(clone(edit.current));
    if (undo.current.length > UNDO_LIMIT) undo.current.shift();
    redo.current = [];
  }, []);

  const [tool, setTool] = useState<Tool>('level');
  const [level, setLevel] = useState(1);
  const [team, setTeam] = useState<1 | 2>(1);
  const [pointRadius, setPointRadius] = useState(POINT_RADIUS);
  const [brush, setBrush] = useState(3);
  const [objType, setObjType] = useState(Object.keys(MAP_OBJECTS)[0]!);
  const [objRot, setObjRot] = useState<PlacedObject['rot']>(0);
  const [houseStyle, setHouseStyle] = useState(HOUSE_STYLE_IDS[0]!);
  /** The house picked with the House tool (index in the map's houses): «Another variant», style. */
  const [pickedHouse, setPickedHouse] = useState<number | null>(null);
  /** Symmetric drawing mode (13b): strokes, fills, ramps and objects get their mirrored twin. */
  const [sym, setSym] = useState<SymmetryMode>('none');
  /** «Check symmetry» result (cells that differ), cleared by the next change. */
  const [symDiff, setSymDiff] = useState<{ mode: SymmetryMode; cells: number[] } | null>(null);
  /** Live map checks (13b) and the one picked in the list (shown alone, view centered on it). */
  const [issues, setIssues] = useState<MapIssue[]>([]);
  const [focus, setFocus] = useState<number | null>(null);
  const [selection, setSelection] = useState<Rect | null>(null);
  const clip = useRef<Clip | null>(null);
  const [pasting, setPasting] = useState(false);
  const [message, setMessage] = useState<ActionState | null>(null);
  const [saveState, setSaveState] = useState<string>(hasDraft ? 'Editing the draft' : 'Editing a copy of the published map');
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  /** Moves the outer wall frame to the new edge on resizes / strokes outside the map. */
  const [autoFrame, setAutoFrame] = useState(true);
  /** «Map size» dialog: target size + anchor. */
  const [sizeDlg, setSizeDlg] = useState<{ w: number; h: number; anchor: Anchor } | null>(null);
  const resizePreview = useMemo(() => {
    if (!sizeDlg) return null;
    const bounds = anchoredRect(edit.current, sizeDlg.w, sizeDlg.h, sizeDlg.anchor);
    return { bounds, loss: resizeLoss(edit.current, bounds, autoFrame) };
  }, [sizeDlg, autoFrame, rev]); // eslint-disable-line react-hooks/exhaustive-deps

  const turHull = hulls.tur;
  /** Latest highlight image (the overlay reads it every frame). */
  const highlightRef = useRef<HTMLCanvasElement | null>(null);
  const tur = useRef({ x: (initial.width * initial.cellSize) / 2, y: (initial.height * initial.cellSize) / 2, angle: 0 });

  // --- view ---
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const view = useRef<View>({ scale: 8, ox: 20, oy: 20 });
  const fitted = useRef(false);
  const hover = useRef<{ x: number; y: number } | null>(null);
  const drag = useRef<
    | { kind: 'paint'; last: { x: number; y: number } }
    | { kind: 'pan'; sx: number; sy: number; ox: number; oy: number }
    | { kind: 'ramp'; x0: number; y0: number; preview: MapRamp | null }
    | { kind: 'select'; x0: number; y0: number }
    | { kind: 'house'; x0: number; y0: number; rect: Rect }
    | { kind: 'move'; dx: number; dy: number }
    | { kind: 'tur' }
    | null
  >(null);
  const spaceDown = useRef(false);
  const frame = useRef(0);

  const overlay = (): Overlay => {
    const d = drag.current;
    const h = hover.current;
    const e = edit.current;
    let object: PlacedObject | null = null;
    if (tool === 'object' && h && !d) object = { type: objType, rot: objRot, ...objectCenter(e, objType, objRot, h.x, h.y) };
    const showPaste = (pasting || d?.kind === 'move') && clip.current && h;
    const moveOff = d?.kind === 'move' ? d : { dx: 0, dy: 0 };
    return {
      hover: h,
      brush: BRUSH_TOOLS.includes(tool) ? brush : tool === 'fill' ? 1 : 0,
      house: d?.kind === 'house' ? d.rect : null,
      selectedHouse: tool === 'house' ? pickedHouse : null,
      selection: pasting || d?.kind === 'move' ? null : selection,
      ramp: d?.kind === 'ramp' ? d.preview : null,
      object,
      paste: showPaste ? clip.current : null,
      pasteAt: showPaste && h ? { x: h.x - moveOff.dx, y: h.y - moveOff.dy } : null,
      tur: { ...tur.current, length: turHull?.length ?? 6, width: turHull?.width ?? 3.4 },
      resize: resizePreview,
      highlight: highlightRef.current,
      symmetry: sym,
    };
  };

  /**
   * Paints a frame now. The canvas is resized only when its box or the device
   * pixel ratio changed, and then drawn in the same task, so the browser never
   * shows a cleared (black) canvas.
   */
  const paintNow = () => {
    const box = boxRef.current;
    const c = canvasRef.current;
    const ctx = c?.getContext('2d');
    if (!box || !c || !ctx) return;
    const dpr = window.devicePixelRatio || 1;
    const cw = Math.round(box.clientWidth * dpr);
    const ch = Math.round(box.clientHeight * dpr);
    if (cw <= 0 || ch <= 0) return;
    if (c.width !== cw || c.height !== ch) {
      c.width = cw;
      c.height = ch;
    }
    if (!fitted.current) {
      const m = edit.current.meta;
      const bw = box.clientWidth;
      const bh = box.clientHeight;
      const scale = Math.max(1, Math.min((bw - 40) / m.width, (bh - 40) / m.height));
      view.current = { scale, ox: (bw - m.width * scale) / 2, oy: (bh - m.height * scale) / 2 };
      fitted.current = true;
    }
    renderer.current!.render(ctx, edit.current, view.current, overlay(), dpr);
  };
  /** Latest `paintNow` (it reads this render's tool / overlay state). */
  const paintRef = useRef(paintNow);
  paintRef.current = paintNow;

  /** Schedules one paint on the next animation frame (any number of calls per frame = one paint). */
  const redraw = useCallback(() => {
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      paintRef.current();
    });
  }, []);

  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    // Resize: paint synchronously (observer callbacks run before the browser paints).
    const ro = new ResizeObserver(() => paintRef.current());
    ro.observe(box);
    // devicePixelRatio changes (browser zoom, another monitor) do not resize the box.
    let mq: MediaQueryList | null = null;
    const onDpr = () => {
      paintRef.current();
      watchDpr();
    };
    const watchDpr = () => {
      mq?.removeEventListener('change', onDpr);
      mq = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
      mq.addEventListener('change', onDpr);
    };
    watchDpr();
    return () => {
      ro.disconnect();
      mq?.removeEventListener('change', onDpr);
      cancelAnimationFrame(frame.current);
      frame.current = 0;
    };
  }, []);
  useEffect(redraw);

  const cellAt = (ev: { clientX: number; clientY: number }) => {
    const r = canvasRef.current!.getBoundingClientRect();
    const v = view.current;
    return { x: Math.floor((ev.clientX - r.left - v.ox) / v.scale), y: Math.floor((ev.clientY - r.top - v.oy) / v.scale), px: ev.clientX - r.left, py: ev.clientY - r.top };
  };
  const metersAt = (px: number, py: number) => {
    const v = view.current;
    const cs = edit.current.meta.cellSize;
    return { x: ((px - v.ox) / v.scale) * cs, y: ((py - v.oy) / v.scale) * cs };
  };

  /** Content moved by (dx, dy) cells (a resize): keep it in place on screen, move Тур / selection with it. */
  const shiftContent = (dx: number, dy: number) => {
    if (!dx && !dy) return;
    const v = view.current;
    v.ox -= dx * v.scale;
    v.oy -= dy * v.scale;
    const cs = edit.current.meta.cellSize;
    tur.current.x += dx * cs;
    tur.current.y += dy * cs;
    if (hover.current) hover.current = { x: hover.current.x + dx, y: hover.current.y + dy };
    setSelection((s) => s && { ...s, x: s.x + dx, y: s.y + dy });
  };

  /** A tool used outside the map: grow the map to take in cell (x, y). Returns the shift, or null if it cannot grow. */
  const growTo = (x: number, y: number): { dx: number; dy: number } | null => {
    const e = edit.current;
    if (inside(e, x, y)) return { dx: 0, dy: 0 };
    const s = growToCell(e, x, y, autoFrame, MAP_SIZE.max);
    if (!s) {
      setMessage({ ok: false, message: `Maps are at most ${MAP_SIZE.max}×${MAP_SIZE.max} cells` });
      return null;
    }
    shiftContent(s.dx, s.dy);
    renderer.current!.invalidate();
    return s;
  };

  /** One brush dab; marks only the touched cells for repaint (no React update during a stroke). */
  const strokeAt = (x: number, y: number) => {
    const e = edit.current;
    const cells = brushCells(e, x, y, brush);
    if (tool === 'level') paintSym(e, 'terrain', cells, level, sym);
    else if (KIND_TOOLS[tool] !== undefined) {
      paintSym(e, 'walls', cells, KIND_TOOLS[tool]!, sym);
      // houses under a painted cell go (the cell is a wall / cliff / hole now)
      const n = e.houses.length;
      const set = new Set([...cells, ...mirrorCells(e, cells, sym)]);
      e.houses = e.houses.filter((h) => {
        for (let y = h.y; y < h.y + h.h; y++) for (let x = h.x; x < h.x + h.w; x++) if (set.has(y * e.meta.width + x)) return false;
        return true;
      });
      if (e.houses.length !== n) renderer.current!.invalidate();
    }
    else if (tool === 'zone') paintSym(e, 'zones', cells, team, sym);
    else if (tool === 'erase') {
      const n = e.ramps.length + e.objects.length;
      eraseSym(e, cells, sym);
      if (e.ramps.length + e.objects.length !== n) renderer.current!.invalidate();
    }
    const r0 = -Math.floor((brush - 1) / 2);
    renderer.current!.invalidate({ x: x + r0, y: y + r0, w: brush, h: brush });
    if (sym !== 'none' && cells.length) {
      // Repaint the mirrored dab's bounding box.
      const w = e.meta.width;
      let x0 = Infinity;
      let y0 = Infinity;
      let x1 = -Infinity;
      let y1 = -Infinity;
      for (const i of mirrorCells(e, cells, sym)) {
        const cx = i % w;
        const cy = (i - cx) / w;
        x0 = Math.min(x0, cx);
        y0 = Math.min(y0, cy);
        x1 = Math.max(x1, cx);
        y1 = Math.max(y1, cy);
      }
      if (x0 <= x1) renderer.current!.invalidate({ x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 });
    }
  };

  const onDown = (ev: React.PointerEvent<HTMLCanvasElement>) => {
    const c = cellAt(ev);
    canvasRef.current!.setPointerCapture(ev.pointerId);
    if (ev.button === 1 || (ev.button === 0 && spaceDown.current)) {
      drag.current = { kind: 'pan', sx: c.px, sy: c.py, ox: view.current.ox, oy: view.current.oy };
      return;
    }
    if (ev.button !== 0) return;
    const e = edit.current;
    if (pasting && clip.current) {
      begin();
      pasteClip(e, clip.current, c.x, c.y);
      setSelection({ x: c.x, y: c.y, w: clip.current.w, h: clip.current.h });
      setPasting(false);
      bump();
      return;
    }
    if (tool === 'tur') {
      drag.current = { kind: 'tur' };
      Object.assign(tur.current, metersAt(c.px, c.py));
      redraw();
      return;
    }
    if (BRUSH_TOOLS.includes(tool)) {
      // The stroke reaches React state (and undo) once, on release.
      begin();
      let p = { x: c.x, y: c.y };
      if (tool !== 'erase' && !inside(e, p.x, p.y)) {
        const s = growTo(p.x, p.y);
        if (!s) {
          undo.current.pop();
          return;
        }
        p = { x: p.x + s.dx, y: p.y + s.dy };
      }
      if (inside(e, p.x, p.y)) strokeAt(p.x, p.y);
      drag.current = { kind: 'paint', last: p };
      redraw();
      return;
    }
    if (tool === 'ramp') {
      drag.current = { kind: 'ramp', x0: c.x, y0: c.y, preview: null };
      return;
    }
    if (tool === 'house') {
      drag.current = { kind: 'house', x0: c.x, y0: c.y, rect: rectBetween(e, c.x, c.y, c.x, c.y) };
      redraw();
      return;
    }
    if (tool === 'object') {
      begin();
      const n = { w: e.meta.width, h: e.meta.height };
      let o: PlacedObject = { type: objType, rot: objRot, ...objectCenter(e, objType, objRot, c.x, c.y) };
      // Outside the map: grow it to take in the whole footprint.
      const box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
      forEachObjectCell(MAP_OBJECTS[objType]!, o.x, o.y, o.rot, e.meta.cellSize, (x, y) => {
        box.x0 = Math.min(box.x0, x);
        box.y0 = Math.min(box.y0, y);
        box.x1 = Math.max(box.x1, x);
        box.y1 = Math.max(box.y1, y);
      });
      const s1 = box.x0 <= box.x1 ? growTo(box.x0, box.y0) : null;
      const s2 = s1 && growTo(box.x1 + s1.dx, box.y1 + s1.dy);
      if (s1 && s2) o = { ...o, x: o.x + s1.dx + s2.dx, y: o.y + s1.dy + s2.dy };
      const grew = e.meta.width !== n.w || e.meta.height !== n.h;
      if (!addObjectSym(e, o, sym)) {
        if (!grew) undo.current.pop();
        setMessage({ ok: false, message: 'The object does not fit inside the map there' });
      }
      bump();
      return;
    }
    if (!inside(e, c.x, c.y)) return;
    if (tool === 'point') {
      begin();
      const had = e.meta.modeObjects.some((o) => o.type === 'point' && o.x === c.x && o.y === c.y);
      const placed = placePointSym(e, c.x, c.y, sym, pointRadius);
      if (!had && !placed.length) setMessage({ ok: false, message: 'All letters A..Z are taken' });
      renderer.current!.invalidate();
      bump();
      return;
    }
    if (tool === 'flag') {
      begin();
      placeFlagSym(e, team === 2 ? 1 : 0, c.x, c.y, sym);
      renderer.current!.invalidate();
      bump();
      return;
    }
    if (tool === 'fill') {
      begin();
      const n = ev.shiftKey ? fillSym(e, 'zones', c.x, c.y, team, sym) : fillSym(e, 'terrain', c.x, c.y, level, sym);
      if (n === 0) undo.current.pop();
      bump();
    } else if (tool === 'select') {
      const s = selection;
      if (s && c.x >= s.x && c.y >= s.y && c.x < s.x + s.w && c.y < s.y + s.h) {
        begin();
        clip.current = copyRegion(e, s);
        if (!ev.altKey) clearRegion(e, s);
        drag.current = { kind: 'move', dx: c.x - s.x, dy: c.y - s.y };
        bump();
      } else {
        drag.current = { kind: 'select', x0: c.x, y0: c.y };
        setSelection(rectBetween(e, c.x, c.y, c.x, c.y));
      }
    }
  };

  const onMove = (ev: React.PointerEvent<HTMLCanvasElement>) => {
    const c = cellAt(ev);
    hover.current = { x: c.x, y: c.y };
    const d = drag.current;
    const e = edit.current;
    if (d?.kind === 'pan') {
      view.current.ox = d.ox + c.px - d.sx;
      view.current.oy = d.oy + c.py - d.sy;
    } else if (d?.kind === 'paint') {
      // No React update here: cells change in place, the renderer repaints only them on the next frame.
      let ox = 0;
      let oy = 0;
      for (const [lx, ly] of lineCells(d.last.x, d.last.y, c.x, c.y)) {
        let x = lx + ox;
        let y = ly + oy;
        if (!inside(e, x, y)) {
          if (tool === 'erase') continue;
          const s = growTo(x, y);
          if (!s) break;
          ox += s.dx;
          oy += s.dy;
          x += s.dx;
          y += s.dy;
        }
        strokeAt(x, y);
      }
      d.last = { x: c.x + ox, y: c.y + oy };
    } else if (d?.kind === 'ramp') {
      const preview = clone(e);
      const r = addRamp(preview, d.x0, d.y0, c.x, c.y, brush, level);
      d.preview = typeof r === 'string' ? null : r;
    } else if (d?.kind === 'select') {
      setSelection(rectBetween(e, d.x0, d.y0, c.x, c.y));
    } else if (d?.kind === 'house') {
      d.rect = rectBetween(e, d.x0, d.y0, c.x, c.y);
    } else if (d?.kind === 'tur') {
      Object.assign(tur.current, metersAt(c.px, c.py));
    }
    redraw();
  };

  const onUp = (ev: React.PointerEvent<HTMLCanvasElement>) => {
    const d = drag.current;
    drag.current = null;
    const c = cellAt(ev);
    const e = edit.current;
    if (d?.kind === 'paint') {
      bump(true);
    } else if (d?.kind === 'ramp') {
      begin();
      const n = { w: e.meta.width, h: e.meta.height };
      const p = { x0: d.x0, y0: d.y0, x1: c.x, y1: c.y };
      // Dragged outside the map: grow it to take in both ends.
      for (const [k, l] of [['x0', 'y0'], ['x1', 'y1']] as const) {
        const s = growTo(p[k], p[l]);
        if (!s) break;
        p.x0 += s.dx;
        p.x1 += s.dx;
        p.y0 += s.dy;
        p.y1 += s.dy;
      }
      const r = addRamp(e, p.x0, p.y0, p.x1, p.y1, brush, level);
      if (typeof r === 'string') {
        if (e.meta.width === n.w && e.meta.height === n.h) undo.current.pop();
        setMessage({ ok: false, message: r });
      } else {
        addRampTwin(e, r, sym);
        setMessage(null);
      }
      bump();
    } else if (d?.kind === 'house') {
      const r = rectBetween(e, d.x0, d.y0, c.x, c.y);
      // A click (no drag) on a house picks it; a drag builds a new one.
      if (r.w === 1 && r.h === 1) {
        const k = houseAt(e, c.x, c.y);
        setPickedHouse(k >= 0 ? k : null);
        if (k >= 0) setHouseStyle(e.houses[k]!.style);
      } else {
        begin();
        const h = addHouseSym(e, r, houseStyle, randomHouseSeed(), sym);
        if (typeof h === 'string') {
          undo.current.pop();
          setMessage({ ok: false, message: h });
        } else {
          setPickedHouse(e.houses.indexOf(h));
          setMessage(null);
        }
        bump();
      }
    } else if (d?.kind === 'move' && clip.current) {
      const at = { x: c.x - d.dx, y: c.y - d.dy };
      pasteClip(e, clip.current, at.x, at.y);
      setSelection(rectBetween(e, at.x, at.y, at.x + clip.current.w - 1, at.y + clip.current.h - 1));
      bump();
    }
    redraw();
  };

  const onWheel = (ev: React.WheelEvent<HTMLCanvasElement>) => {
    const c = cellAt(ev);
    const v = view.current;
    const next = Math.min(64, Math.max(1, v.scale * (ev.deltaY < 0 ? 1.15 : 1 / 1.15)));
    // keep the point under the cursor in place
    v.ox = c.px - ((c.px - v.ox) / v.scale) * next;
    v.oy = c.py - ((c.py - v.oy) / v.scale) * next;
    v.scale = next;
    redraw();
  };

  const doUndo = useCallback(() => {
    const prev = undo.current.pop();
    if (!prev) return;
    redo.current.push(clone(edit.current));
    edit.current = prev;
    bump();
  }, [bump]);
  const doRedo = useCallback(() => {
    const next = redo.current.pop();
    if (!next) return;
    undo.current.push(clone(edit.current));
    edit.current = next;
    bump();
  }, [bump]);

  // --- keyboard ---
  useEffect(() => {
    const down = (ev: KeyboardEvent) => {
      const el = ev.target as HTMLElement;
      if (el.closest?.('input, textarea, select')) return;
      const ctrl = ev.ctrlKey || ev.metaKey;
      if (ctrl && ev.code === 'KeyZ') {
        ev.preventDefault();
        if (ev.shiftKey) doRedo();
        else doUndo();
        return;
      }
      if (ctrl && ev.code === 'KeyY') {
        ev.preventDefault();
        doRedo();
        return;
      }
      if (ctrl && (ev.code === 'KeyC' || ev.code === 'KeyX') && selection) {
        ev.preventDefault();
        clip.current = copyRegion(edit.current, selection);
        if (ev.code === 'KeyX') {
          begin();
          clearRegion(edit.current, selection);
          bump();
        }
        return;
      }
      if (ctrl && ev.code === 'KeyV' && clip.current) {
        ev.preventDefault();
        setPasting(true);
        return;
      }
      if (ctrl) return;
      if (ev.code === 'Space') {
        spaceDown.current = true;
        ev.preventDefault();
        return;
      }
      if ((ev.code === 'Delete' || ev.code === 'Backspace') && selection) {
        begin();
        clearRegion(edit.current, selection);
        bump();
        return;
      }
      if (ev.code === 'Escape') {
        setPasting(false);
        setSelection(null);
        setSizeDlg(null);
        drag.current = null;
        return;
      }
      const t = TOOLS.find((x) => `Key${x.key}` === ev.code);
      if (t) {
        setTool(t.id);
        return;
      }
      const digit = /^Digit(\d)$/.exec(ev.code);
      if (digit) {
        const l = Number(digit[1]);
        if (l < edit.current.meta.levels.length) setLevel(l);
        return;
      }
      if (ev.code === 'BracketLeft') setBrush((b) => Math.max(1, b - 1));
      else if (ev.code === 'BracketRight') setBrush((b) => Math.min(25, b + 1));
      else if (ev.code === 'KeyX') setTeam((x) => (x === 1 ? 2 : 1));
      else if (ev.code === 'KeyQ') {
        if (tool === 'tur') {
          tur.current.angle += Math.PI / 4;
          redraw();
        } else setObjRot((r) => (((r + 90) % 360) as PlacedObject['rot']));
      }
    };
    const up = (ev: KeyboardEvent) => {
      if (ev.code === 'Space') spaceDown.current = false;
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  });

  // --- validation + autosave ---
  const map = useMemo(() => fromEdit(edit.current), [rev]); // eslint-disable-line react-hooks/exhaustive-deps
  const check = useMemo(() => parseMapData(map, hulls), [map, hulls]);
  useEffect(() => {
    setSymDiff(null);
    if (!check.ok) {
      setIssues([]);
      return;
    }
    // Checks build the nav grid (tens of ms on big maps): once the drawing pauses.
    const t = setTimeout(() => {
      setIssues(checkMap(check.map, hulls, { dropClearance }));
      setFocus(null);
    }, 400);
    return () => clearTimeout(t);
  }, [check, hulls, dropClearance]);
  const errorCount = issues.filter((i) => i.level === 'error').length;
  const highlight = useMemo(() => {
    const { width: w, height: h } = edit.current.meta;
    if (symDiff) return highlightImage(w, h, [{ cells: symDiff.cells, rgba: [255, 60, 255, 150] }]);
    const shown = focus !== null && issues[focus] ? [issues[focus]!] : issues;
    const color = (l: MapIssue['level']): [number, number, number, number] => (l === 'error' ? [255, 40, 40, 150] : [255, 190, 40, 120]);
    // Errors paint over warnings.
    return highlightImage(w, h, [...shown.filter((i) => i.level === 'warning'), ...shown.filter((i) => i.level === 'error')].map((i) => ({ cells: i.cells, rgba: color(i.level) })));
  }, [issues, focus, symDiff]); // eslint-disable-line react-hooks/exhaustive-deps
  highlightRef.current = highlight;
  /** Picks an issue in the list: shows it alone and centers the view on its cells. */
  const focusIssue = (k: number) => {
    const next = focus === k ? null : k;
    setFocus(next);
    const cells = next === null ? [] : issues[k]!.cells;
    const box = boxRef.current;
    if (!cells.length || !box) return;
    const w = edit.current.meta.width;
    let sx = 0;
    let sy = 0;
    for (const i of cells) {
      sx += i % w;
      sy += Math.floor(i / w);
    }
    const v = view.current;
    v.ox = box.clientWidth / 2 - (sx / cells.length + 0.5) * v.scale;
    v.oy = box.clientHeight / 2 - (sy / cells.length + 0.5) * v.scale;
    redraw();
  };
  const runSymmetryCheck = () => {
    const mode = sym === 'none' ? 'mirror-x' : sym;
    const cells = symmetryDiff(map, mode);
    setSymDiff({ mode, cells });
    setMessage({ ok: cells.length === 0, message: cells.length ? `${SYMMETRY_LABELS[mode]}: ${cells.length} cells differ (magenta)` : `${SYMMETRY_LABELS[mode]}: the map is symmetric` });
  };
  /** Opens the game on the saved draft (test drive / free-camera preview) in a new tab. */
  const openGame = (kind: 'drive' | 'bots' | 'view') => {
    if (!check.ok) return setMessage({ ok: false, message: 'Fix the errors first: the draft is not saved' });
    void saveMapDraftAction(check.map).then((r) => {
      if (!r.ok) return setMessage(r);
      const q = new URLSearchParams({ map: `draft:${meta.id}` });
      if (kind === 'view') q.set('view', 'free');
      else q.set('bots', kind === 'bots' ? '1' : '0');
      window.open(`${gameUrl.replace(/\/$/, '')}/?${q}`, '_blank');
    });
  };
  useEffect(() => {
    if (rev === 0) return;
    if (!check.ok) {
      setSaveState('Not saved: fix the errors');
      return;
    }
    setSaveState('Unsaved changes…');
    const t = setTimeout(() => {
      void saveMapDraftAction(check.map).then((r) => setSaveState(r.ok ? `Draft saved ${new Date().toLocaleTimeString()}` : `Not saved: ${r.message}`));
    }, AUTOSAVE_MS);
    return () => clearTimeout(t);
  }, [rev, check]);

  /** Resize to bounds `r` (current cell coordinates): one undo step. */
  const applyResize = (r: Rect) => {
    if (Math.max(r.w, r.h) > MAP_SIZE.max || Math.min(r.w, r.h) < MAP_SIZE.min) {
      setMessage({ ok: false, message: `Map sides are ${MAP_SIZE.min}-${MAP_SIZE.max} cells` });
      return;
    }
    begin();
    const s = resizeMap(edit.current, r, autoFrame);
    shiftContent(s.dx, s.dy);
    setSizeDlg(null);
    bump();
  };
  const cropToContent = () => {
    const e = edit.current;
    const r = contentRect(e, autoFrame, MAP_SIZE.min);
    if (!r) return setMessage({ ok: false, message: 'The map is empty: nothing to crop to' });
    if (r.x === 0 && r.y === 0 && r.w === e.meta.width && r.h === e.meta.height) return setMessage({ ok: true, message: 'No empty edges to crop' });
    applyResize(r);
    setMessage({ ok: true, message: `Cropped to ${r.w}×${r.h}` });
  };

  const changeMeta = (fn: (m: EditMap['meta']) => void) => {
    begin();
    fn(edit.current.meta);
    bump();
  };

  const run = async (p: Promise<ActionState>) => {
    setBusy(true);
    const r = await p;
    setBusy(false);
    setMessage(r);
    router.refresh();
    return r;
  };

  /** The picked house gets a new look (seed) / style; its mirrored twin is not touched. */
  const changeHouse = (fn: (h: EditMap['houses'][number]) => void) => {
    const k = pickedHouse;
    const e = edit.current;
    if (k === null || !e.houses[k]) return;
    begin();
    fn(e.houses[k]!);
    bump();
  };
  /** «Без обмежувачів»: open edges drop the cliff ring; turning cliffs back on puts the ring back. */
  const setOpenEdges = (open: boolean) => {
    begin();
    const e = edit.current;
    e.meta.openEdges = open;
    setFrame(e, !open);
    bump();
  };

  const meta = edit.current.meta;
  const weight = mapWeight(meta.width, meta.height, meta.cellSize);
  const picked = pickedHouse !== null ? edit.current.houses[pickedHouse] : undefined;
  const hullIds = Object.keys(hulls);
  const toolHint = TOOLS.find((t) => t.id === tool)!.hint;

  return (
    <div className="flex h-[calc(100vh-7rem)] gap-3">
      {/* tools */}
      <div className="flex w-36 shrink-0 flex-col gap-1 overflow-y-auto">
        {TOOLS.map((t) => (
          <Button key={t.id} size="sm" variant={tool === t.id ? 'default' : 'outline'} className="justify-between" onClick={() => setTool(t.id)} title={t.hint}>
            {t.label}
            <kbd className="text-xs opacity-60">{t.key}</kbd>
          </Button>
        ))}
        <div className="mt-2 text-xs text-muted-foreground">Level (0-9)</div>
        <div className="flex flex-wrap gap-1">
          {meta.levels.map((_, i) => {
            const [r, g, b] = levelColor(i, meta.levels.length);
            return (
              <button
                key={i}
                type="button"
                onClick={() => setLevel(i)}
                className={cn('size-7 rounded border text-xs font-semibold text-black', level === i && 'ring-2 ring-primary')}
                style={{ background: `rgb(${r},${g},${b})` }}
              >
                {i}
              </button>
            );
          })}
        </div>
        <div className="mt-2 text-xs text-muted-foreground">Brush [ ]: {brush}</div>
        <input type="range" min={1} max={25} value={brush} onChange={(e) => setBrush(Number(e.target.value))} />
        <div className="mt-2 text-xs text-muted-foreground">Spawn (X)</div>
        <div className="flex gap-1">
          <Button size="sm" variant={team === 1 ? 'default' : 'outline'} onClick={() => setTeam(1)}>Blue</Button>
          <Button size="sm" variant={team === 2 ? 'destructive' : 'outline'} onClick={() => setTeam(2)}>Red</Button>
        </div>
        <div className="mt-2 text-xs text-muted-foreground" title="Radius of new control points, meters">Point radius, m</div>
        <input
          type="number"
          className="w-20 rounded border bg-background p-1 text-sm"
          min={MIN_POINT_RADIUS}
          max={MAX_POINT_RADIUS}
          step={0.5}
          value={pointRadius}
          onChange={(ev) => {
            setPointRadius(Math.min(MAX_POINT_RADIUS, Math.max(MIN_POINT_RADIUS, Number(ev.target.value) || POINT_RADIUS)));
            setTool('point');
          }}
        />
        <div className="mt-2 text-xs text-muted-foreground">Object (Q = {objRot}°)</div>
        <select className="rounded border bg-background p-1 text-sm" value={objType} onChange={(e) => { setObjType(e.target.value); setTool('object'); }}>
          {Object.entries(MAP_OBJECTS).map(([id, d]) => (
            <option key={id} value={id}>{d.name}</option>
          ))}
        </select>
        <div className="mt-2 text-xs text-muted-foreground">House style</div>
        <select
          className="rounded border bg-background p-1 text-sm"
          value={houseStyle}
          onChange={(e) => {
            setHouseStyle(e.target.value);
            setTool('house');
            if (picked) changeHouse((h) => (h.style = e.target.value));
          }}
        >
          {HOUSE_STYLE_IDS.map((id) => (
            <option key={id} value={id}>{HOUSE_STYLES[id]!.name}</option>
          ))}
        </select>
        <Button
          size="sm"
          variant="outline"
          disabled={!picked}
          title="A new look for the picked house (same footprint and style); the look you keep is saved with the map"
          onClick={() => changeHouse((h) => (h.seed = randomHouseSeed()))}
        >
          Another variant
        </Button>
        <div className="mt-2 text-xs text-muted-foreground">Symmetry</div>
        <div className="grid grid-cols-2 gap-1">
          {SYMMETRY_MODES.map((m) => (
            <Button key={m} size="sm" variant={sym === m ? 'default' : 'outline'} className="px-1" title={SYMMETRY_HINTS[m]} onClick={() => setSym(m)}>
              {SYMMETRY_LABELS[m]}
            </Button>
          ))}
        </div>
        <Button size="sm" variant="outline" onClick={runSymmetryCheck} title="Highlights the cells that break the symmetry (the selected mode; Mirror X when off)">
          Check symmetry
        </Button>
        <div className="mt-2 flex gap-1">
          <Button size="sm" variant="outline" onClick={doUndo} disabled={!undo.current.length} title="Ctrl+Z">Undo</Button>
          <Button size="sm" variant="outline" onClick={doRedo} disabled={!redo.current.length} title="Ctrl+Y">Redo</Button>
        </div>
      </div>

      {/* canvas */}
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div ref={boxRef} className="relative min-h-0 flex-1 overflow-hidden rounded-md border">
          <canvas
            ref={canvasRef}
            className={cn('absolute inset-0 h-full w-full touch-none', tool === 'tur' ? 'cursor-move' : 'cursor-crosshair')}
            onPointerDown={onDown}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onPointerLeave={() => {
              hover.current = null;
              redraw();
            }}
            onWheel={onWheel}
            onContextMenu={(e) => e.preventDefault()}
          />
          {sizeDlg && (
            <SizeDialog
              value={sizeDlg}
              onChange={setSizeDlg}
              width={meta.width}
              height={meta.height}
              cellSize={meta.cellSize}
              turLength={turHull?.length ?? 6}
              loss={resizePreview?.loss ?? null}
              onApply={() => resizePreview && applyResize(resizePreview.bounds)}
              onCancel={() => setSizeDlg(null)}
            />
          )}
        </div>
        <div className="flex justify-between text-xs text-muted-foreground">
          <span>{pasting ? 'Click to paste, Esc cancels' : toolHint}</span>
          <span>
            {hover.current && inside(edit.current, hover.current.x, hover.current.y) ? `${hover.current.x}, ${hover.current.y} · ` : ''}
            {meta.width}×{meta.height} cells of {meta.cellSize} m · frame {renderer.current!.frameMs.toFixed(1)} ms · wheel zoom, Space / middle drag pans
          </span>
        </div>
      </div>

      {/* properties */}
      <div className="flex w-80 shrink-0 flex-col gap-3 overflow-y-auto text-sm">
        <div className="text-xs text-muted-foreground">{saveState}</div>
        <label className="grid gap-1">
          <span className="text-xs text-muted-foreground">Name</span>
          <Input value={meta.name} onChange={(e) => changeMeta((m) => (m.name = e.target.value))} />
        </label>
        <label className="grid gap-1">
          <span className="text-xs text-muted-foreground">Description</span>
          <Textarea rows={2} value={meta.description} onChange={(e) => changeMeta((m) => (m.description = e.target.value))} />
        </label>
        <div className="grid grid-cols-3 gap-2">
          <label className="grid gap-1">
            <span className="text-xs text-muted-foreground">Blue</span>
            <Input type="number" min={1} max={16} value={meta.teamSize[0]} onChange={(e) => changeMeta((m) => (m.teamSize = [Number(e.target.value), m.teamSize[1]]))} />
          </label>
          <label className="grid gap-1">
            <span className="text-xs text-muted-foreground">Red</span>
            <Input type="number" min={1} max={16} value={meta.teamSize[1]} onChange={(e) => changeMeta((m) => (m.teamSize = [m.teamSize[0], Number(e.target.value)]))} />
          </label>
          <label className="grid gap-1">
            <span className="text-xs text-muted-foreground">Wall, m</span>
            <Input type="number" step={0.1} min={0.5} value={meta.wallHeight} onChange={(e) => changeMeta((m) => (m.wallHeight = Number(e.target.value)))} />
          </label>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <label className="grid gap-1" title="Cliffs rise this far above the ground they stand on">
            <span className="text-xs text-muted-foreground">Cliff, m</span>
            <Input type="number" step={0.5} min={2} max={30} value={meta.cliffHeight} onChange={(e) => changeMeta((m) => (m.cliffHeight = Number(e.target.value)))} />
          </label>
          <label className="grid gap-1" title="A tank below this height dies (a fall); empty = 6 m below the lowest level">
            <span className="text-xs text-muted-foreground">killZ, m (empty = auto)</span>
            <Input
              type="number"
              step={1}
              max={-1}
              value={meta.killZ ?? ''}
              placeholder="auto"
              onChange={(e) => changeMeta((m) => (m.killZ = e.target.value === '' ? null : Number(e.target.value)))}
            />
          </label>
        </div>
        <label className="flex items-center gap-2" title="No cliff ring: the edges are open, driving off the map = falling to death (maps in the void)">
          <input type="checkbox" checked={meta.openEdges} onChange={(e) => setOpenEdges(e.target.checked)} />
          No cliffs (open edges, the map floats in the void)
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={meta.battle} onChange={(e) => changeMeta((m) => (m.battle = e.target.checked))} />
          In «Create battle» (off = practice map)
        </label>

        <div className="grid gap-1.5 rounded border p-2">
          <div className="flex items-center justify-between">
            <span className="font-medium">Size</span>
            <span className="text-xs text-muted-foreground">
              {meta.width}×{meta.height} · {Math.round(meta.width * meta.cellSize)}×{Math.round(meta.height * meta.cellSize)} m · {((meta.width * meta.cellSize) / (turHull?.length ?? 6)).toFixed(0)}×{((meta.height * meta.cellSize) / (turHull?.length ?? 6)).toFixed(0)} Тур
            </span>
          </div>
          <div className="flex flex-wrap gap-1">
            <Button size="sm" variant="outline" onClick={() => setSizeDlg({ w: meta.width, h: meta.height, anchor: { x: 1, y: 1 } })}>Resize…</Button>
            <Button size="sm" variant="outline" onClick={cropToContent} title="Remove empty edges (level 0, no walls / zones / ramps / objects)">Crop to content</Button>
          </div>
          <label className="flex items-center gap-2 text-xs" title="The outer cliff ring moves to the new edge on resizes and strokes outside the map; inner cliffs / walls stay">
            <input type="checkbox" checked={autoFrame && !meta.openEdges} disabled={meta.openEdges} onChange={(e) => setAutoFrame(e.target.checked)} />
            Auto-frame (outer cliffs follow the edge)
          </label>
          <span className="text-xs text-muted-foreground">Painting outside the map grows it.</span>
          {weight.heavy.map((h) => (
            <span key={h} className="text-xs text-amber-600 dark:text-amber-400">Heavy: {h}</span>
          ))}
        </div>

        <div>
          <div className="mb-1 flex items-center justify-between">
            <span className="font-medium">Levels</span>
            <Button size="sm" variant="outline" disabled={meta.levels.length >= 16} onClick={() => changeMeta((m) => m.levels.push({ height: 0, surface: 'grass' }))}>
              + Level
            </Button>
          </div>
          <div className="grid gap-1.5">
            {meta.levels.map((l, i) => {
              const fromHull = typeof l.height !== 'number';
              let meters = NaN;
              try {
                meters = levelHeight(l.height, hulls);
              } catch {
                // unknown hull: the schema error says so
              }
              const [r, g, b] = levelColor(i, meta.levels.length);
              return (
                <div key={i} className="flex flex-wrap items-center gap-1 rounded border p-1.5">
                  <span className="grid size-6 place-items-center rounded text-xs font-semibold text-black" style={{ background: `rgb(${r},${g},${b})` }}>{i}</span>
                  <select
                    className="rounded border bg-background p-0.5 text-xs"
                    value={fromHull ? 'hull' : 'm'}
                    onChange={(e) => changeMeta((m) => (m.levels[i]!.height = e.target.value === 'hull' ? { hull: 'otaman', turret: 0.5 } : Math.round(meters * 100) / 100 || 0))}
                  >
                    <option value="m">meters</option>
                    <option value="hull">from hull</option>
                  </select>
                  {typeof l.height === 'number' ? (
                    <Input className="h-7 w-16 text-xs" type="number" step={0.05} min={0} value={l.height} onChange={(e) => changeMeta((m) => (m.levels[i]!.height = Number(e.target.value)))} />
                  ) : (
                    <>
                      <select className="rounded border bg-background p-0.5 text-xs" value={l.height.hull} onChange={(e) => changeMeta((m) => (m.levels[i]!.height = { hull: e.target.value, turret: (l.height as { turret: number }).turret }))}>
                        {hullIds.map((h) => (
                          <option key={h} value={h}>{h}</option>
                        ))}
                      </select>
                      <Input
                        className="h-7 w-14 text-xs"
                        type="number"
                        step={0.1}
                        min={0}
                        max={1}
                        title="+ this share of the turret's height"
                        value={l.height.turret}
                        onChange={(e) => changeMeta((m) => (m.levels[i]!.height = { hull: (l.height as { hull: string }).hull, turret: Number(e.target.value) }))}
                      />
                    </>
                  )}
                  <span className="text-xs text-muted-foreground">{Number.isNaN(meters) ? '?' : `${meters.toFixed(2)} m`}</span>
                  <select className="rounded border bg-background p-0.5 text-xs" value={l.surface} onChange={(e) => changeMeta((m) => (m.levels[i]!.surface = e.target.value as (typeof GROUND_SURFACES)[number]))}>
                    {GROUND_SURFACES.map((s) => (
                      <option key={s} value={s}>{s}</option>
                    ))}
                  </select>
                  {i > 0 && (
                    <Button size="sm" variant="ghost" className="h-6 px-1.5" title="Remove (its cells drop one level)" onClick={() => { begin(); removeLevel(edit.current, i); setLevel((x) => Math.min(x, edit.current.meta.levels.length - 1)); bump(); }}>
                      ✕
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {!check.ok && (
          <div className="rounded border border-destructive/50 p-2 text-xs text-destructive">
            {check.errors.slice(0, 8).map((e) => (
              <div key={e}>{e}</div>
            ))}
          </div>
        )}
        {check.ok && (
          <div className="grid gap-1 rounded border p-2 text-xs">
            <div className="flex items-center justify-between">
              <span className="text-sm font-medium">Checks</span>
              <span className={errorCount ? 'text-destructive' : 'text-muted-foreground'}>
                {errorCount ? `${errorCount} error${errorCount > 1 ? 's' : ''}: publishing blocked` : issues.length ? 'no errors' : 'all good'}
              </span>
            </div>
            <div className="text-muted-foreground" title="Modes this map supports, by its mode objects (capture the flag: both flag bases; control points: 3+ points)">
              Modes: {mapModes(check.map).map((m) => MODE_NAMES[m]).join(' · ')}
            </div>
            {issues.map((i, k) => (
              <button
                key={`${i.code}-${k}`}
                type="button"
                onClick={() => focusIssue(k)}
                className={cn('rounded px-1 py-0.5 text-left hover:bg-muted', i.level === 'error' ? 'text-destructive' : 'text-amber-600 dark:text-amber-400', focus === k && 'ring-1 ring-current')}
                title={i.cells.length ? 'Show it on the map (click again: all)' : undefined}
              >
                {i.level === 'error' ? '✕ ' : '⚠ '}
                {i.message}
              </button>
            ))}
          </div>
        )}

        <div className="grid gap-1.5 rounded border p-2">
          <span className="font-medium">Try it</span>
          <div className="flex flex-wrap gap-1">
            <Button size="sm" variant="outline" disabled={!check.ok} onClick={() => openGame('bots')} title="Opens the game offline on this draft, with bots">Test drive</Button>
            <Button size="sm" variant="outline" disabled={!check.ok} onClick={() => openGame('drive')} title="Test drive alone (no bots)">Alone</Button>
            <Button size="sm" variant="outline" disabled={!check.ok} onClick={() => openGame('view')} title="Free camera over the draft, no tank">3D preview</Button>
          </div>
          <span className="text-xs text-muted-foreground">Needs the game signed in with an admin account.</span>
        </div>
        {message && (
          <div className={cn('rounded border p-2 text-xs', message.ok ? 'border-emerald-500/50' : 'border-destructive/50 text-destructive')}>
            <div>{message.message}</div>
            {message.errors?.slice(0, 5).map((e) => <div key={e}>{e}</div>)}
            {message.server && <div className={message.server.ok ? 'text-muted-foreground' : 'text-amber-600'}>{message.server.message}</div>}
          </div>
        )}

        <div className="grid gap-1.5 rounded border p-2">
          <span className="font-medium">Publish</span>
          <Input placeholder="What changed" value={comment} onChange={(e) => setComment(e.target.value)} />
          <div className="flex flex-wrap gap-1">
            <Button size="sm" disabled={busy || !check.ok || errorCount > 0 || !comment.trim()} title={errorCount ? 'Fix the map errors first' : undefined} onClick={() => void run(publishMapAction(map, comment)).then((r) => r.ok && setComment(''))}>
              Publish
            </Button>
            <Button size="sm" variant="outline" onClick={() => downloadJson(map)}>Export JSON</Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => { if (confirm('Discard the draft and reload the published map?')) void run(discardMapDraftAction(meta.id)).then(() => location.reload()); }}>
              Discard draft
            </Button>
          </div>
        </div>

        <div className="grid gap-1">
          <div className="flex items-center justify-between">
            <span className="font-medium">Versions</span>
            {versions.some((v) => v.isActive) && (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => { if (confirm('Take this map out of new battles? (a rollback brings it back)')) void run(archiveMapAction(meta.id)); }}>
                Archive
              </Button>
            )}
          </div>
          {versions.length === 0 && <span className="text-xs text-muted-foreground">Never published</span>}
          {versions.map((v) => (
            <div key={v.id} className="flex items-center justify-between gap-2 text-xs">
              <span className="truncate">
                v{v.id} {v.isActive && <Badge className="ml-1">active</Badge>} <span className="text-muted-foreground">{v.comment}</span>
              </span>
              {!v.isActive && (
                <Button size="sm" variant="outline" className="h-6 px-2" disabled={busy} onClick={() => void run(rollbackMapAction(v.id))}>
                  Roll back
                </Button>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
