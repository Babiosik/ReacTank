import { z } from 'zod';
import { HOUSE_STYLES, MIN_HOUSE_SIDE } from '../config/houses';
import { forEachObjectCell, MAP_OBJECTS } from '../config/objects';
import type { HullConfig } from '../config/types';

/**
 * Map file format (JSON). Maps are data: built-in ones live in `S/maps/*.json`,
 * the admin's map editor stores versions in its database. Grid layers are
 * arrays of row strings (row = y, char = x), so files stay readable in diffs.
 *
 * - `terrain`: level index per cell (`0`-`9`, `a`-`f`); a wall / object cell's
 *   level is the ground it stands on (its top = that level + its height).
 * - `walls` (cell kind): `#` wall, `^` cliff (unreachable rock ledge `cliffHeight`
 *   above its ground: the map's boundary), `o` hole (no ground: falls into the
 *   void), `.` none. Walls are one cell thick: maps with thin walls use small cells (1 m).
 * - `zones`: `1` blue spawn zone, `2` red, `.` none.
 * - `ramps`: rectangles rising in `dir` from level `from` to level `to`
 *   (N = -y, S = +y, E = +x, W = -x, as seen on the editor's top view).
 * - `objects`: catalog props (`S/config/objects.ts`), center in cell units.
 * - `modeObjects`: objects game modes need (stage 16a: `flag` = a team's flag
 *   base for capture the flag; 16b: `point` = a control point, letter + radius
 *   in meters), one cell each; a map supports a mode when it
 *   has the objects that mode needs (`mapModes`, `S/mode/settings.ts`).
 * - `houses`: rectangles filled by a procedural house (`S/maps/houses.ts`), its
 *   look fixed by `style` (catalog `S/config/houses.ts`) + `seed`.
 * - format 1 (stage 13a) is upgraded on parse (`upgradeMapData`): outer ring
 *   walls become cliffs, catalog `house` objects become procedural houses.
 * - level heights are meters, or "from a hull": its turret pivot plus `turret`
 *   × the turret's height, resolved from the config when the map loads.
 */
export const MAP_FORMAT = 2;
export const DEFAULT_CLIFF_HEIGHT = 8;

export const LEVEL_CHARS = '0123456789abcdef';
export const MAX_LEVELS = LEVEL_CHARS.length;
export const MAX_MAP_CELLS = 256;
export const GROUND_SURFACES = ['grass', 'gravel', 'dirt'] as const;
export type GroundSurface = (typeof GROUND_SURFACES)[number];
export const RAMP_DIRS = ['N', 'E', 'S', 'W'] as const;
export type RampDirName = (typeof RAMP_DIRS)[number];
export const ROTATIONS = [0, 90, 180, 270] as const;

export const LevelHeightSchema = z.union([
  z.number().min(0).max(50),
  z.object({ hull: z.string().min(1).max(32), turret: z.number().min(0).max(1) }).strict(),
]);
export type LevelHeight = z.infer<typeof LevelHeightSchema>;

const LevelSchema = z.object({ height: LevelHeightSchema, surface: z.enum(GROUND_SURFACES) }).strict();
const cell = z.number().int().min(0).max(MAX_MAP_CELLS);
const level = z.number().int().min(0).max(MAX_LEVELS - 1);

export const RampSchema = z
  .object({ x: cell, y: cell, w: cell.min(1), h: cell.min(1), dir: z.enum(RAMP_DIRS), from: level, to: level })
  .strict();
export type MapRamp = z.infer<typeof RampSchema>;

export const PlacedObjectSchema = z
  .object({
    type: z.string().min(1).max(32),
    /** Center, cell units (multiples of 0.5: a grid corner or a cell center). */
    x: z.number().multipleOf(0.5).min(0).max(MAX_MAP_CELLS),
    y: z.number().multipleOf(0.5).min(0).max(MAX_MAP_CELLS),
    rot: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]),
  })
  .strict();
export type PlacedObject = z.infer<typeof PlacedObjectSchema>;

export const HouseSchema = z
  .object({
    /** Footprint: top-left cell + size in cells (the whole rectangle is solid). */
    x: cell,
    y: cell,
    w: cell.min(1),
    h: cell.min(1),
    style: z.string().min(1).max(32),
    seed: z.number().int().min(0).max(0x7fffffff),
  })
  .strict();
export type MapHouse = z.infer<typeof HouseSchema>;

const PointSchema = z.object({ x: cell, y: cell }).strict();

/** Mode objects: flag bases (stage 16a), control points (16b). */
export const MODE_OBJECT_TYPES = ['flag', 'point'] as const;
export type ModeObjectType = (typeof MODE_OBJECT_TYPES)[number];
/** Control point letters: A, B, C, ... (one point per letter). */
export const POINT_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
/** Control point radius, meters: default (about three tanks fit inside) and limits. */
export const POINT_RADIUS = 5;
export const MIN_POINT_RADIUS = 2;
export const MAX_POINT_RADIUS = 16;
/** A map supports control points with at least this many points. */
export const MIN_CONTROL_POINTS = 3;
export const FlagObjectSchema = z
  .object({
    type: z.literal('flag'),
    /** Owner team: 0 blue, 1 red. */
    team: z.union([z.literal(0), z.literal(1)]),
    /** Cell (the object stands at its center). */
    x: cell,
    y: cell,
  })
  .strict();
export const PointObjectSchema = z
  .object({
    type: z.literal('point'),
    /** One letter A..Z, unique on the map. */
    letter: z.string().regex(/^[A-Z]$/),
    /** Circle radius, meters (missing = POINT_RADIUS). */
    radius: z.number().min(MIN_POINT_RADIUS).max(MAX_POINT_RADIUS).optional(),
    /** Cell (the circle is centered on it). */
    x: cell,
    y: cell,
  })
  .strict();
export const ModeObjectSchema = z.discriminatedUnion('type', [FlagObjectSchema, PointObjectSchema]);
export type FlagObject = z.infer<typeof FlagObjectSchema>;
export type PointObject = z.infer<typeof PointObjectSchema>;
export type ModeObject = z.infer<typeof ModeObjectSchema>;

export const MapDataSchema = z
  .object({
    format: z.literal(MAP_FORMAT),
    id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/, 'lowercase latin letters, digits and "-"'),
    name: z.string().trim().min(1).max(40),
    description: z.string().max(500),
    width: z.number().int().min(8).max(MAX_MAP_CELLS),
    height: z.number().int().min(8).max(MAX_MAP_CELLS),
    /** Cell size, meters. */
    cellSize: z.number().min(0.5).max(8),
    /** Listed in "create battle"; false = practice map (dev shortcut only). */
    battle: z.boolean(),
    /** Seats per team [blue, red]. */
    teamSize: z.tuple([z.number().int().min(1).max(16), z.number().int().min(1).max(16)]),
    /** Plain walls rise this far above the ground they stand on, meters. */
    wallHeight: z.number().positive().max(20),
    /** Cliffs (`^`) rise this far above the ground they stand on, meters. */
    cliffHeight: z.number().min(2).max(30),
    /** No cliffs: the map edges are open, driving off them = falling into the void. */
    openEdges: z.boolean(),
    /** A tank below this height dies (fall); null = lowest level − FALL_MARGIN (`S/maps/build.ts`). */
    killZ: z.number().min(-200).max(50).nullable(),
    levels: z.array(LevelSchema).min(1).max(MAX_LEVELS),
    terrain: z.array(z.string()),
    walls: z.array(z.string()),
    zones: z.array(z.string()),
    ramps: z.array(RampSchema).max(256),
    objects: z.array(PlacedObjectSchema).max(1024),
    houses: z.array(HouseSchema).max(256),
    /** Practice targets (TEAM_DUMMY), cell coordinates. */
    targets: z.array(PointSchema).max(64),
    /** Static blue targets (to test healing), cell coordinates. */
    allies: z.array(PointSchema).max(64),
    /** Mode objects (stage 16a); missing in older files = none (team deathmatch only). */
    modeObjects: z.array(ModeObjectSchema).max(32).default([]),
  })
  .strict();
export type MapData = z.infer<typeof MapDataSchema>;

export type MapParse = { ok: true; map: MapData } | { ok: false; errors: string[] };

const RAMP_STEP: Record<RampDirName, [number, number]> = { E: [1, 0], W: [-1, 0], S: [0, 1], N: [0, -1] };
export function rampStep(dir: RampDirName): [number, number] {
  return RAMP_STEP[dir];
}

/** Height of a level in meters, with hull-relative levels resolved from `hulls`. */
export function levelHeight(h: LevelHeight, hulls: Record<string, HullConfig>): number {
  if (typeof h === 'number') return h;
  const hull = hulls[h.hull];
  if (!hull) throw new Error(`Unknown hull '${h.hull}' in a level height`);
  return hull.turretMountHeight + (hull.height - hull.turretMountHeight) * h.turret;
}

/**
 * Zod schema + structure checks (layer sizes, chars, ranges, footprints in
 * bounds, enough spawn room). Hull-relative level heights are checked against
 * `hulls` when given. Never throws.
 */
export function parseMapData(input: unknown, hulls?: Record<string, HullConfig>): MapParse {
  const r = MapDataSchema.safeParse(upgradeMapData(input));
  if (!r.success) return { ok: false, errors: r.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`) };
  const errors = mapErrors(r.data, hulls);
  return errors.length ? { ok: false, errors } : { ok: true, map: r.data };
}

function mapErrors(m: MapData, hulls?: Record<string, HullConfig>): string[] {
  const errors: string[] = [];
  const layer = (name: 'terrain' | 'walls' | 'zones', ok: (ch: string) => boolean) => {
    const rows = m[name];
    if (rows.length !== m.height) return errors.push(`${name}: ${rows.length} rows, expected ${m.height}`);
    for (let y = 0; y < rows.length; y++) {
      const row = rows[y]!;
      if (row.length !== m.width) return errors.push(`${name}[${y}]: length ${row.length}, expected ${m.width}`);
      for (let x = 0; x < row.length; x++) {
        if (!ok(row[x]!)) return errors.push(`${name}[${y}][${x}]: unexpected '${row[x]}'`);
      }
    }
    return 0;
  };
  const levelChars = LEVEL_CHARS.slice(0, m.levels.length);
  layer('terrain', (ch) => levelChars.includes(ch));
  layer('walls', (ch) => ch === '#' || ch === '.' || ch === '^' || ch === 'o');
  layer('zones', (ch) => ch === '.' || ch === '1' || ch === '2');
  if (errors.length) return errors;

  m.levels.forEach((l, i) => {
    if (typeof l.height !== 'number' && hulls && !hulls[l.height.hull]) errors.push(`levels.${i}: unknown hull '${l.height.hull}'`);
  });
  if (m.killZ !== null) {
    // Hull-relative levels are above 0 whatever the config: only fixed heights can be lower.
    const lowest = Math.min(0, ...m.levels.map((l) => (typeof l.height === 'number' ? l.height : 0)));
    if (m.killZ > lowest - 1) errors.push(`killZ: ${m.killZ} m must be at least 1 m below the lowest level (${lowest} m)`);
  }
  m.ramps.forEach((r, i) => {
    if (r.x + r.w > m.width || r.y + r.h > m.height) errors.push(`ramps.${i}: out of the map`);
    if (r.from >= m.levels.length || r.to >= m.levels.length) errors.push(`ramps.${i}: unknown level`);
    if (r.from === r.to) errors.push(`ramps.${i}: rises from a level to the same level`);
  });
  const blocked = new Uint8Array(m.width * m.height);
  for (let y = 0; y < m.height; y++) for (let x = 0; x < m.width; x++) if (m.walls[y]![x] !== '.') blocked[y * m.width + x] = 1;
  m.objects.forEach((o, i) => {
    const def = MAP_OBJECTS[o.type];
    if (!def) return errors.push(`objects.${i}: unknown object '${o.type}'`);
    let out = false;
    forEachObjectCell(def, o.x, o.y, o.rot, m.cellSize, (cx, cy) => {
      if (cx < 0 || cy < 0 || cx >= m.width || cy >= m.height) out = true;
      else blocked[cy * m.width + cx] = 1;
    });
    if (out) errors.push(`objects.${i}: '${o.type}' sticks out of the map`);
    return 0;
  });
  m.houses.forEach((hs, i) => {
    if (!HOUSE_STYLES[hs.style]) errors.push(`houses.${i}: unknown style '${hs.style}'`);
    if (hs.x + hs.w > m.width || hs.y + hs.h > m.height) return errors.push(`houses.${i}: out of the map`);
    if (Math.min(hs.w, hs.h) * m.cellSize < MIN_HOUSE_SIDE) errors.push(`houses.${i}: narrower than ${MIN_HOUSE_SIDE} m`);
    for (let y = hs.y; y < hs.y + hs.h; y++) for (let x = hs.x; x < hs.x + hs.w; x++) blocked[y * m.width + x] = 1;
    return 0;
  });
  const free: [number, number] = [0, 0];
  for (let y = 0; y < m.height; y++) {
    for (let x = 0; x < m.width; x++) {
      const z = m.zones[y]![x]!;
      if (z !== '.' && !blocked[y * m.width + x]) free[z === '1' ? 0 : 1]++;
    }
  }
  if (free[0] === 0) errors.push('zones: the blue team has no spawn zone');
  if (free[1] === 0) errors.push('zones: the red team has no spawn zone');
  const seenObj = new Set<string>();
  m.modeObjects.forEach((o, i) => {
    if (o.x >= m.width || o.y >= m.height) return errors.push(`modeObjects.${i}: out of the map`);
    if (blocked[o.y * m.width + o.x]) errors.push(`modeObjects.${i}: ${o.type === 'flag' ? 'flag base' : 'control point'} on a wall / object cell`);
    const key = o.type === 'flag' ? `flag:${o.team}` : `point:${o.letter}`;
    if (seenObj.has(key)) errors.push(o.type === 'flag' ? `modeObjects.${i}: a second flag base of team ${o.team}` : `modeObjects.${i}: a second control point ${o.letter}`);
    seenObj.add(key);
    return 0;
  });
  for (const [name, pts] of [['targets', m.targets], ['allies', m.allies]] as const) {
    pts.forEach((p, i) => {
      if (p.x >= m.width || p.y >= m.height) errors.push(`${name}.${i}: out of the map`);
    });
  }
  return errors;
}

export interface BlankMapOptions {
  id: string;
  name: string;
  width: number;
  height: number;
  /** Meters (default 1: thin walls). */
  cellSize?: number;
}

/**
 * A new map for the editor: flat grass, a ring of cliffs, a spawn strip
 * (~10 m wide, half the height) for each team along the west / east walls, and a second level ready to
 * paint (Отаман's hull + half its turret).
 */
export function blankMap(o: BlankMapOptions): MapData {
  const { width: w, height: h } = o;
  const walls: string[] = [];
  const zones: string[] = [];
  // ~10 m wide strips: room for 5 big tanks apart (stage 13b spawn check) on a 1 m map of 40+ rows.
  const zoneW = Math.max(1, Math.min(Math.ceil(10 / (o.cellSize ?? 1)), Math.floor(w / 6)));
  for (let y = 0; y < h; y++) {
    const edge = y === 0 || y === h - 1;
    walls.push(edge ? '^'.repeat(w) : '^' + '.'.repeat(w - 2) + '^');
    const inZone = y >= Math.floor(h / 4) && y < Math.ceil((h * 3) / 4);
    zones.push(inZone ? '.'.repeat(3) + '1'.repeat(zoneW) + '.'.repeat(w - 6 - 2 * zoneW) + '2'.repeat(zoneW) + '.'.repeat(3) : '.'.repeat(w));
  }
  return {
    format: MAP_FORMAT,
    id: o.id,
    name: o.name,
    description: '',
    width: w,
    height: h,
    cellSize: o.cellSize ?? 1,
    battle: true,
    teamSize: [5, 5],
    wallHeight: 2.6,
    cliffHeight: DEFAULT_CLIFF_HEIGHT,
    openEdges: false,
    killZ: null,
    levels: [
      { height: 0, surface: 'grass' },
      { height: { hull: 'otaman', turret: 0.5 }, surface: 'gravel' },
    ],
    terrain: Array.from({ length: h }, () => '0'.repeat(w)),
    walls,
    zones,
    ramps: [],
    objects: [],
    houses: [],
    targets: [],
    allies: [],
    modeObjects: [],
  };
}

/** Same map content (canonical JSON). */
export function mapsEqual(a: MapData, b: MapData): boolean {
  return mapToJson(a) === mapToJson(b);
}

/** Parses or throws (built-in maps, tests). */
export function mapDataOrThrow(input: unknown, hulls?: Record<string, HullConfig>): MapData {
  const r = parseMapData(input, hulls);
  if (!r.ok) throw new Error(`Invalid map: ${r.errors.slice(0, 5).join('; ')}`);
  return r.map;
}

/** Stable JSON (key order of the schema, 2-space indent, one grid row per line): export files and diffs. */
export function mapToJson(m: MapData): string {
  const ordered: MapData = {
    format: m.format,
    id: m.id,
    name: m.name,
    description: m.description,
    width: m.width,
    height: m.height,
    cellSize: m.cellSize,
    battle: m.battle,
    teamSize: m.teamSize,
    wallHeight: m.wallHeight,
    cliffHeight: m.cliffHeight,
    openEdges: m.openEdges,
    killZ: m.killZ,
    levels: m.levels.map((l) => ({ height: l.height, surface: l.surface })),
    terrain: m.terrain,
    walls: m.walls,
    zones: m.zones,
    ramps: m.ramps.map((r) => ({ x: r.x, y: r.y, w: r.w, h: r.h, dir: r.dir, from: r.from, to: r.to })),
    objects: m.objects.map((o) => ({ type: o.type, x: o.x, y: o.y, rot: o.rot })),
    houses: m.houses.map((h) => ({ x: h.x, y: h.y, w: h.w, h: h.h, style: h.style, seed: h.seed })),
    targets: m.targets.map((p) => ({ x: p.x, y: p.y })),
    allies: m.allies.map((p) => ({ x: p.x, y: p.y })),
    modeObjects: m.modeObjects.map((o) =>
      o.type === 'flag' ? { type: o.type, team: o.team, x: o.x, y: o.y } : { type: o.type, letter: o.letter, ...(o.radius !== undefined ? { radius: o.radius } : {}), x: o.x, y: o.y },
    ),
  };
  // maps without mode objects keep the pre-16a file text
  if (!ordered.modeObjects.length) delete (ordered as Partial<MapData>).modeObjects;
  // Small objects on one line each; JSON.stringify would spread them over many.
  return (
    JSON.stringify(ordered, null, 2)
      .replace(/\{\n\s+([^{}[\]]*?)\n\s+\}/g, (_, body: string) => `{ ${body.replace(/\n\s+/g, ' ')} }`)
      .replace(/\[\n\s+(-?[\d.]+),\n\s+(-?[\d.]+)\n\s+\]/g, '[$1, $2]') + '\n'
  );
}

/** Footprint of the pre-14 catalog `house` object (8 x 8 m box), for the format 1 upgrade. */
const LEGACY_HOUSE = { w: 8, h: 8 };

/** Deterministic house seed from a position and a salt ("Інший варіант" bumps the salt). */
export function houseSeedAt(x: number, y: number, salt = 0): number {
  let h = (Math.imul(x + 1, 73856093) ^ Math.imul(y + 1, 19349663) ^ Math.imul(salt + 1, 83492791)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b) >>> 0;
  return (h ^ (h >>> 16)) & 0x7fffffff;
}

/**
 * Upgrades an older map file to the current format; returns the input itself
 * when it is not a format 1 map. Never throws (garbage stays garbage for the
 * schema to report). Format 1 → 2: walls on the outer ring become cliffs,
 * catalog `house` objects become procedural houses (style `hata`, seed from
 * the position), the new fields get their defaults.
 */
export function upgradeMapData(input: unknown): unknown {
  const m = input as Record<string, unknown> | null;
  if (!m || typeof m !== 'object' || m.format !== 1) return input;
  const w = m.width as number;
  const h = m.height as number;
  const cs = m.cellSize as number;
  const edge = (x: number, y: number) => x === 0 || y === 0 || x === w - 1 || y === h - 1;
  const walls = Array.isArray(m.walls)
    ? (m.walls as unknown[]).map((row, y) => (typeof row !== 'string' ? row : [...row].map((ch, x) => (ch === '#' && edge(x, y) ? '^' : ch)).join('')))
    : m.walls;
  const objects: unknown[] = [];
  const houses: MapHouse[] = [];
  for (const o of Array.isArray(m.objects) ? (m.objects as PlacedObject[]) : []) {
    if (o?.type !== 'house' || typeof cs !== 'number' || cs <= 0) {
      objects.push(o);
      continue;
    }
    const turned = o.rot === 90 || o.rot === 270;
    const bw = Math.max(1, Math.round((turned ? LEGACY_HOUSE.h : LEGACY_HOUSE.w) / cs));
    const bh = Math.max(1, Math.round((turned ? LEGACY_HOUSE.w : LEGACY_HOUSE.h) / cs));
    const x = Math.max(0, Math.round(o.x - bw / 2));
    const y = Math.max(0, Math.round(o.y - bh / 2));
    houses.push({ x, y, w: bw, h: bh, style: 'hata', seed: houseSeedAt(x, y) });
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(m)) {
    out[k] = v;
    if (k === 'wallHeight') {
      out.cliffHeight = DEFAULT_CLIFF_HEIGHT;
      out.openEdges = false;
      out.killZ = null;
    }
  }
  out.format = MAP_FORMAT;
  out.walls = walls;
  out.objects = objects;
  out.houses = houses;
  return out;
}
