import { createNavGrid, NAV_MAX_STEP, navDistances, reachableCells, snapToPassable, type NavGrid } from '../bots/nav';
import { MAP_OBJECTS, forEachObjectCell } from '../config/objects';
import type { HullConfig } from '../config/types';
import { cellSurfaceAt, CELL_HOLE, CELL_WALL, isWallCell, WALL_CLIFF, type GridMap } from '../map';
import { buildDropSpots } from '../sim/drops';
import { SPAWN_GAP } from '../sim/spawn';
import { buildGridMap } from './build';
import { levelHeight, MIN_CONTROL_POINTS, POINT_RADIUS, rampStep, type FlagObject, type MapData, type PointObject } from './format';

/**
 * Smart map checks for the editor (stage 13b): pure, editor-time (allocates).
 * Errors block publishing (`publishMapDraft` re-checks on the server);
 * warnings only inform. Every issue lists the map cells to highlight.
 * Practice maps (`battle: false`) get spawn room / reachability as warnings:
 * they are dev shortcuts with dummies, not fair battles.
 */

export type MapIssueLevel = 'error' | 'warning';
export type MapIssueCode =
  | 'open-edge'
  | 'ramp-ends'
  | 'ramp-cliff'
  | 'hole-cut'
  | 'ramp-steep'
  | 'spawn-room'
  | 'object-in-zone'
  | 'unreachable'
  | 'unfair'
  | 'narrow'
  | 'few-drops'
  | 'ctf-base-missing'
  | 'ctf-base-in-zone'
  | 'ctf-base-unreachable'
  | 'ctf-unfair'
  | 'cp-few-points'
  | 'cp-point-in-zone'
  | 'cp-point-unreachable'
  | 'cp-overlap'
  | 'cp-unfair';

export interface MapIssue {
  level: MapIssueLevel;
  code: MapIssueCode;
  message: string;
  /** Map cell indices (y * width + x) to highlight, sorted, unique. */
  cells: number[];
}

/** Check limits (data). */
export const MAP_CHECKS = {
  /** Steepest drivable ramp, rise per meter (≈ 31°); bots' nav step can make it lower on big cells. */
  maxRampSlope: 0.6,
  /** A ramp end may differ from the ground next to it by this much, meters. */
  rampEndTolerance: 0.25,
  /** Spawn zones must fit at least this many tanks of the biggest hull... */
  minSpawnTanks: 5,
  /** ...times this margin (5 tanks → 7 separate spawn spots). */
  spawnSlack: 1.3,
  /** Paths from the two zones to the center / a ramp may differ by this share... */
  unfairShare: 0.15,
  /** ...and at least this many meters. */
  unfairMinMeters: 4,
  /** Drop landing spots are counted in squares of this size, meters... */
  dropPlaceSize: 4,
  /** ...and fewer squares than this is "few". */
  minDropPlaces: 10,
  /** Drop spot clearance when no config is given (`DROPS.clearance`). */
  dropClearance: 2,
  /** The hull whose passages are checked ("Тур can't pass"). */
  bigHull: 'tur',
  /** Capture the flag: the way to the enemy base (or home) may differ between teams by this share... */
  ctfUnfairShare: 0.25,
  /** ...and at least this many meters. */
  ctfUnfairMinMeters: 6,
  /** Control points: one team is closer to a point when the drives differ by this share... */
  cpUnfairShare: 0.25,
  /** ...and at least this many meters. */
  cpUnfairMinMeters: 6,
} as const;

const TEAM = ['blue', 'red'] as const;

export interface MapCheckOptions {
  /** Supply drop clearance of the active config (meters). */
  dropClearance?: number;
}

export function checkMap(map: MapData, hulls: Record<string, HullConfig>, opts: MapCheckOptions = {}): MapIssue[] {
  const g = buildGridMap(map, hulls);
  const nav = createNavGrid(g);
  const issues: MapIssue[] = [];
  const soft: MapIssueLevel = map.battle ? 'error' : 'warning';
  const add = (level: MapIssueLevel, code: MapIssueCode, message: string, cells: Iterable<number>) => {
    issues.push({ level, code, message, cells: [...new Set(cells)].sort((a, b) => a - b) });
  };
  const hullList = Object.values(hulls);
  const navR = (h: HullConfig) => h.width / 2 + 0.5;
  const small = hullList.length ? Math.min(...hullList.map(navR)) : 1.5;
  const bigId = hulls[MAP_CHECKS.bigHull] ? MAP_CHECKS.bigHull : Object.keys(hulls).reduce<string | undefined>((a, id) => (!a || hulls[id]!.radius > hulls[a]!.radius ? id : a), undefined);
  const big = bigId ? hulls[bigId] : undefined;
  const bigName = bigId === 'tur' ? 'Тур' : (bigId ?? '');

  checkEdges(map, g, add);
  checkRamps(map, g, nav, hulls, add);
  if (big) checkSpawnRoom(map, g, nav, big, bigName, soft, add);
  checkObjectsInZones(map, add);
  const flags = map.modeObjects.filter((o): o is FlagObject => o.type === 'flag');
  if (flags.length === 1) {
    const have = flags[0]!;
    add(soft, 'ctf-base-missing', `Capture the flag needs both flag bases: add the ${TEAM[1 - have.team]} one`, [have.y * map.width + have.x]);
  }
  for (const f of flags) {
    if (map.zones[f.y]?.[f.x] !== '.') add(soft, 'ctf-base-in-zone', `The ${TEAM[f.team]} flag base is inside a spawn zone`, [f.y * map.width + f.x]);
  }

  const points = map.modeObjects.filter((o): o is PointObject => o.type === 'point');
  checkPointPlaces(map, points, soft, add);

  const haveZones = g.zones[0].length > 0 && g.zones[1].length > 0;
  if (haveZones) {
    const reach = [reachableCells(nav, g.zones[0], small), reachableCells(nav, g.zones[1], small)] as const;
    checkUnreachable(nav, reach, small, soft, add);
    checkHoleCut(map, g, reach, small, hulls, add);

    checkFairness(map, g, nav, small, add);
    if (flags.length === 2) checkFlagBases(map, g, nav, reach, small, soft, add);
    if (points.length) checkPointReach(map, g, nav, points, reach, small, soft, add);

    if (big) {
      const rb = navR(big);
      const bigReach = reachableCells(nav, [...g.zones[0], ...g.zones[1]], rb);
      const narrow: number[] = [];
      for (let i = 0; i < bigReach.length; i++) if ((reach[0][i] || reach[1][i]) && !bigReach[i] && nav.clearance[i]! >= rb) narrow.push(navToCell(nav, i));
      if (narrow.length) add('warning', 'narrow', `${bigName} can't get into ${areaText(narrow.length, nav)} where it would fit (passages too narrow)`, narrow);
    }

    const spots = buildDropSpots(g, opts.dropClearance ?? MAP_CHECKS.dropClearance);
    const place = MAP_CHECKS.dropPlaceSize;
    const squares = new Set<number>();
    for (let k = 0; k < spots.length; k += 2) squares.add(Math.floor(spots[k + 1]! / place) * 4096 + Math.floor(spots[k]! / place));
    if (squares.size < MAP_CHECKS.minDropPlaces) add('warning', 'few-drops', `Only ${squares.size} places for supply drops (want ${MAP_CHECKS.minDropPlaces}+ open ${place}×${place} m squares both teams reach)`, []);
  }
  return issues;
}

export const mapErrors = (issues: readonly MapIssue[]) => issues.filter((i) => i.level === 'error');

type Add = (level: MapIssueLevel, code: MapIssueCode, message: string, cells: Iterable<number>) => void;

function navToCell(nav: NavGrid, i: number): number {
  const x = Math.floor((i % nav.width) / nav.sub);
  const y = Math.floor(Math.floor(i / nav.width) / nav.sub);
  return y * nav.map.width + x;
}

function areaText(navCells: number, nav: NavGrid): string {
  return `${Math.max(1, Math.round(navCells * nav.cellSize * nav.cellSize))} m²`;
}

const DX8 = [1, -1, 0, 0, 1, 1, -1, -1];
const DY8 = [0, 0, 1, -1, 1, -1, 1, -1];

/**
 * Open ground (room for the smallest hull) that a team can't drive to.
 * Each such area grows into its "level region": non-wall nav cells joined by
 * steps of at most NAV_MAX_STEP up or down. A region that holds no reached
 * cell and whose every non-wall neighbor is lower is a raised block nobody
 * can climb onto (cover / scenery): a warning. Anything else (a yard closed
 * by walls, a pit with no way in, a gap too narrow) is an error.
 */
function checkUnreachable(nav: NavGrid, reach: readonly [Uint8Array, Uint8Array], small: number, level: MapIssueLevel, add: Add): void {
  const w = nav.width;
  const n = w * nav.height;
  const isWall = (i: number) => nav.map.cells[navToCell(nav, i)] === CELL_WALL;
  const bad = (i: number) => nav.clearance[i]! >= small && !(reach[0][i] && reach[1][i]);
  const region = new Int32Array(n).fill(-1);
  const queue = new Int32Array(n);
  const errors: number[] = [];
  const raised: number[] = [];
  let id = 0;
  for (let s = 0; s < n; s++) {
    if (region[s] !== -1 || !bad(s)) continue;
    let head = 0;
    let tail = 0;
    queue[tail++] = s;
    region[s] = id;
    let anyReached = false;
    let higherOrEqualNeighbor = false;
    let lowerNeighbor = false;
    const members: number[] = [];
    while (head < tail) {
      const cur = queue[head++]!;
      if (bad(cur)) members.push(cur);
      else if (reach[0][cur] || reach[1][cur]) anyReached = true;
      const cx = cur % w;
      const cy = (cur - cx) / w;
      for (let d = 0; d < 8; d++) {
        const nx = cx + DX8[d]!;
        const ny = cy + DY8[d]!;
        if (nx < 0 || ny < 0 || nx >= w || ny >= nav.height) continue;
        const ni = ny * w + nx;
        if (isWall(ni)) continue;
        if (d >= 4 && (isWall(ny * w + cx) || isWall(cy * w + nx))) continue;
        const dz = nav.ground[ni]! - nav.ground[cur]!;
        if (Math.abs(dz) > NAV_MAX_STEP) {
          if (dz < 0) lowerNeighbor = true;
          else higherOrEqualNeighbor = true;
          continue;
        }
        if (region[ni] === id) continue;
        if (region[ni] !== -1) {
          anyReached = true; // touches an earlier region: never "raised" on its own
          continue;
        }
        region[ni] = id;
        queue[tail++] = ni;
      }
    }
    const isRaised = !anyReached && lowerNeighbor && !higherOrEqualNeighbor;
    for (const m of members) (isRaised ? raised : errors).push(navToCell(nav, m));
    id++;
  }
  if (errors.length) add(level, 'unreachable', `${areaText(errors.length, nav)} of open ground can't be reached from both spawn zones`, errors);
  if (raised.length) add('warning', 'unreachable', `${areaText(raised.length, nav)} of raised ground no tank can climb onto (fine as cover)`, raised);
}

/**
 * A map with cliffs must be closed: every border cell a cliff / wall / object
 * / house (or a hole: falling there is falling). «Без обмежувачів» (open
 * edges) is a choice, so only a warning: driving off the map is death.
 */
function checkEdges(map: MapData, g: GridMap, add: Add): void {
  if (map.openEdges) {
    add('warning', 'open-edge', 'The edges are open (no cliffs): driving off the map = falling to death', []);
    return;
  }
  const open: number[] = [];
  const { width: w, height: h } = g;
  const isOpen = (i: number) => g.cells[i] !== CELL_WALL && g.cells[i] !== CELL_HOLE;
  for (let x = 0; x < w; x++) {
    for (const y of [0, h - 1]) if (isOpen(y * w + x)) open.push(y * w + x);
  }
  for (let y = 1; y < h - 1; y++) {
    for (const x of [0, w - 1]) if (isOpen(y * w + x)) open.push(y * w + x);
  }
  if (open.length) add('error', 'open-edge', `The map is not closed by cliffs: ${open.length} border cells lead out (or turn on «Без обмежувачів»)`, open);
}

/**
 * A hole that cuts the only way between the spawn zones: the zones reach each
 * other on the map with its holes filled in, but not on the real one.
 */
function checkHoleCut(
  map: MapData,
  g: GridMap,
  reach: readonly [Uint8Array, Uint8Array],
  small: number,
  hulls: Record<string, HullConfig>,
  add: Add,
): void {
  if (!map.walls.some((r) => r.includes('o'))) return;
  const meet = (r: readonly [Uint8Array, Uint8Array]) => r[0].some((v, i) => v && r[1][i]);
  if (meet(reach)) return;
  const filled = buildGridMap({ ...map, walls: map.walls.map((r) => r.replace(/o/g, '.')) }, hulls);
  const fnav = createNavGrid(filled);
  if (!meet([reachableCells(fnav, filled.zones[0], small), reachableCells(fnav, filled.zones[1], small)])) return;
  const holes: number[] = [];
  for (let i = 0; i < g.cells.length; i++) if (g.cells[i] === CELL_HOLE) holes.push(i);
  add('warning', 'hole-cut', 'A hole cuts the only way between the spawn zones', holes);
}

function rampCells(map: MapData, r: MapData['ramps'][number]): number[] {
  const out: number[] = [];
  for (let y = r.y; y < r.y + r.h; y++) for (let x = r.x; x < r.x + r.w; x++) out.push(y * map.width + x);
  return out;
}

/**
 * Each lane of a ramp (one cell wide along its rise) must meet the ground at
 * its `from` height before the foot and its `to` height past the top (walls /
 * the map edge at an end are fine); its slope must be drivable by tanks and
 * by bots' nav (a rise of at most NAV_MAX_STEP per nav cell).
 */
function checkRamps(map: MapData, g: GridMap, nav: NavGrid, hulls: Record<string, HullConfig>, add: Add): void {
  const cs = map.cellSize;
  const levels = map.levels.map((l) => levelHeight(l.height, hulls));
  const limit = Math.min(MAP_CHECKS.maxRampSlope, NAV_MAX_STEP / nav.cellSize);
  map.ramps.forEach((r, k) => {
    const [sx, sy] = rampStep(r.dir);
    const len = sx ? r.w : r.h;
    const low = levels[r.from]!;
    const high = levels[r.to]!;
    const slope = Math.abs(high - low) / (len * cs);
    const name = `Ramp ${k + 1} (${r.x}, ${r.y})`;
    if (slope > limit + 1e-6) {
      const deg = (a: number) => Math.round((Math.atan(a) * 180) / Math.PI);
      add('error', 'ramp-steep', `${name} is too steep: ${deg(slope)}° (max ${deg(limit)}°); make it longer`, rampCells(map, r));
    }
    const lanes = sx ? r.h : r.w;
    let bad = 0;
    let cliff = false;
    for (let l = 0; l < lanes; l++) {
      // Foot = the cell before the ramp's low end, top = the cell past its high end.
      const fx = sx > 0 ? r.x - 1 : sx < 0 ? r.x + r.w : r.x + l;
      const fy = sy > 0 ? r.y - 1 : sy < 0 ? r.y + r.h : r.y + l;
      const tx = sx > 0 ? r.x + r.w : sx < 0 ? r.x - 1 : r.x + l;
      const ty = sy > 0 ? r.y + r.h : sy < 0 ? r.y - 1 : r.y + l;
      const meets = (cx: number, cy: number, want: number) => {
        const inMap = cx >= 0 && cy >= 0 && cx < g.width && cy < g.height;
        if (inMap && g.cells[cy * g.width + cx] === CELL_WALL && g.wallKind[cy * g.width + cx] === WALL_CLIFF) {
          cliff = true;
          return true;
        }
        if (isWallCell(g, cx, cy)) return true;
        if (inMap && g.cells[cy * g.width + cx] === CELL_HOLE) return false;
        // The shared edge's middle point between the end cell and the ramp.
        const px = (cx + 0.5 + (cx < r.x ? 0.5 : cx >= r.x + r.w ? -0.5 : 0)) * cs;
        const py = (cy + 0.5 + (cy < r.y ? 0.5 : cy >= r.y + r.h ? -0.5 : 0)) * cs;
        return Math.abs(cellSurfaceAt(g, cx, cy, px, py) - want) <= MAP_CHECKS.rampEndTolerance;
      };
      if (!meets(fx, fy, low) || !meets(tx, ty, high)) bad++;
    }
    if (cliff) add('error', 'ramp-cliff', `${name} runs into a cliff: cliffs are unreachable, no ramps up to them`, rampCells(map, r));
    if (bad) add('error', 'ramp-ends', `${name} doesn't connect its levels: ${bad} of ${lanes} lanes end above or below the ground`, rampCells(map, r));
  });
}

/** Greedy packing of spawn spots for the biggest hull (hit circles + SPAWN_GAP apart, clear of walls / cliffs). */
function checkSpawnRoom(map: MapData, g: GridMap, nav: NavGrid, big: HullConfig, bigName: string, level: MapIssueLevel, add: Add): void {
  const gap = 2 * big.radius + SPAWN_GAP;
  g.zones.forEach((zone, t) => {
    const spots: { x: number; y: number }[] = [];
    for (const s of zone) {
      const ni = Math.floor(s.y / nav.cellSize) * nav.width + Math.floor(s.x / nav.cellSize);
      if (nav.clearance[ni]! < big.radius) continue;
      if (spots.some((p) => (p.x - s.x) ** 2 + (p.y - s.y) ** 2 < gap * gap)) continue;
      spots.push(s);
    }
    const tanks = Math.max(MAP_CHECKS.minSpawnTanks, map.teamSize[t]!);
    const need = Math.ceil(tanks * MAP_CHECKS.spawnSlack);
    if (spots.length < need) {
      const cells = zone.map((s) => Math.floor(s.y / g.cellSize) * g.width + Math.floor(s.x / g.cellSize));
      add(level, 'spawn-room', `The ${TEAM[t]} zone fits ${spots.length} ${bigName} tanks apart; ${tanks} tanks need ${need} with room to spare`, cells);
    }
  });
}

function checkObjectsInZones(map: MapData, add: Add): void {
  map.objects.forEach((o, k) => {
    const def = MAP_OBJECTS[o.type];
    if (!def) return;
    const hit: number[] = [];
    forEachObjectCell(def, o.x, o.y, o.rot, map.cellSize, (cx, cy) => {
      if (cx >= 0 && cy >= 0 && cx < map.width && cy < map.height && map.zones[cy]![cx] !== '.') hit.push(cy * map.width + cx);
    });
    if (hit.length) add('error', 'object-in-zone', `Object ${k + 1} '${o.type}' stands in a spawn zone`, hit);
  });
}

/** Driving distance from each team's zone to the map center and to every ramp. */
/** Capture the flag: both bases reachable from both zones; the teams' ways to the bases about equal. */
function checkFlagBases(map: MapData, g: GridMap, nav: NavGrid, reach: readonly [Uint8Array, Uint8Array], r: number, level: MapIssueLevel, add: Add): void {
  const cs = g.cellSize;
  const base = [0, 1].map((t) => map.modeObjects.find((o) => o.type === 'flag' && o.team === t)!);
  const at = base.map((b) => snapToPassable(nav, (b.x + 0.5) * cs, (b.y + 0.5) * cs, r, Math.ceil(2 / nav.cellSize)));
  let ok = true;
  for (let t = 0; t < 2; t++) {
    const b = base[t]!;
    for (let z = 0; z < 2; z++) {
      const i = at[t]!;
      if (i >= 0 && reach[z]![i]) continue;
      ok = false;
      add(level, 'ctf-base-unreachable', `The ${TEAM[t]} flag base can't be reached from the ${TEAM[z]} spawn zone`, [b.y * map.width + b.x]);
    }
  }
  if (!ok) return;
  const dist = [navDistances(nav, g.zones[0], r), navDistances(nav, g.zones[1], r)] as const;
  const unfair = (a: number, b: number) => {
    const diff = Math.abs(a - b);
    return diff > MAP_CHECKS.ctfUnfairMinMeters && diff > MAP_CHECKS.ctfUnfairShare * Math.max(a, b);
  };
  const cells = base.map((b) => b.y * map.width + b.x);
  // attack: own zone -> enemy base; defence: own zone -> own base
  const blueAttack = dist[0][at[1]!]!;
  const redAttack = dist[1][at[0]!]!;
  if (unfair(blueAttack, redAttack)) add('warning', 'ctf-unfair', `Unfair: to the enemy flag blue drive ${Math.round(blueAttack)} m, red ${Math.round(redAttack)} m`, cells);
  const blueHome = dist[0][at[0]!]!;
  const redHome = dist[1][at[1]!]!;
  if (unfair(blueHome, redHome)) add('warning', 'ctf-unfair', `Unfair: to their own flag blue drive ${Math.round(blueHome)} m, red ${Math.round(redHome)} m`, cells);
}

const pointCell = (map: MapData, p: PointObject) => p.y * map.width + p.x;

/** Control points: enough of them, circles off the spawn zones, circles apart. */
function checkPointPlaces(map: MapData, points: readonly PointObject[], level: MapIssueLevel, add: Add): void {
  if (!points.length) return;
  if (points.length < MIN_CONTROL_POINTS) {
    add(level, 'cp-few-points', `Control points need at least ${MIN_CONTROL_POINTS} points (${points.length} now)`, points.map((p) => pointCell(map, p)));
  }
  const cs = map.cellSize;
  for (const p of points) {
    const r = p.radius ?? POINT_RADIUS;
    const cx = (p.x + 0.5) * cs;
    const cy = (p.y + 0.5) * cs;
    const hit: number[] = [];
    const span = Math.ceil(r / cs) + 1;
    for (let y = Math.max(0, p.y - span); y <= Math.min(map.height - 1, p.y + span); y++) {
      for (let x = Math.max(0, p.x - span); x <= Math.min(map.width - 1, p.x + span); x++) {
        if (map.zones[y]![x] === '.') continue;
        // nearest point of the zone cell to the circle center
        const nx = Math.max(x * cs, Math.min(cx, (x + 1) * cs));
        const ny = Math.max(y * cs, Math.min(cy, (y + 1) * cs));
        if ((nx - cx) ** 2 + (ny - cy) ** 2 < r * r) hit.push(y * map.width + x);
      }
    }
    if (hit.length) add(level, 'cp-point-in-zone', `Control point ${p.letter} reaches into a spawn zone`, [pointCell(map, p), ...hit]);
  }
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      const a = points[i]!;
      const b = points[j]!;
      const d = Math.hypot(a.x - b.x, a.y - b.y) * cs;
      if (d < (a.radius ?? POINT_RADIUS) + (b.radius ?? POINT_RADIUS)) {
        add(level, 'cp-overlap', `Control points ${a.letter} and ${b.letter} overlap`, [pointCell(map, a), pointCell(map, b)]);
      }
    }
  }
}

/** Control points: every point reachable from both zones; no team much closer to most of them. */
function checkPointReach(map: MapData, g: GridMap, nav: NavGrid, points: readonly PointObject[], reach: readonly [Uint8Array, Uint8Array], r: number, level: MapIssueLevel, add: Add): void {
  const cs = g.cellSize;
  const at = points.map((p) => snapToPassable(nav, (p.x + 0.5) * cs, (p.y + 0.5) * cs, r, Math.ceil(2 / nav.cellSize)));
  let ok = true;
  points.forEach((p, k) => {
    for (let z = 0; z < 2; z++) {
      const i = at[k]!;
      if (i >= 0 && reach[z]![i]) continue;
      ok = false;
      add(level, 'cp-point-unreachable', `Control point ${p.letter} can't be reached from the ${TEAM[z]} spawn zone`, [pointCell(map, p)]);
    }
  });
  if (!ok || points.length < MIN_CONTROL_POINTS) return;
  const dist = [navDistances(nav, g.zones[0], r), navDistances(nav, g.zones[1], r)] as const;
  const closer: [PointObject[], PointObject[]] = [[], []];
  points.forEach((p, k) => {
    const a = dist[0][at[k]!]!;
    const b = dist[1][at[k]!]!;
    const diff = Math.abs(a - b);
    if (diff > MAP_CHECKS.cpUnfairMinMeters && diff > MAP_CHECKS.cpUnfairShare * Math.max(a, b)) closer[a < b ? 0 : 1].push(p);
  });
  for (let t = 0; t < 2; t++) {
    const mine = closer[t]!;
    if (mine.length * 2 > points.length && mine.length > closer[1 - t]!.length) {
      add('warning', 'cp-unfair', `Unfair: ${TEAM[t]} is much closer to ${mine.length} of ${points.length} control points (${mine.map((p) => p.letter).join(', ')})`, mine.map((p) => pointCell(map, p)));
    }
  }
}

function checkFairness(map: MapData, g: GridMap, nav: NavGrid, r: number, add: Add): void {
  const dist = [navDistances(nav, g.zones[0], r), navDistances(nav, g.zones[1], r)] as const;
  const cs = g.cellSize;
  const rings = Math.ceil(6 / nav.cellSize);
  const unfair = (b: number, d: number) => {
    const diff = Math.abs(b - d);
    return diff > MAP_CHECKS.unfairMinMeters && diff > MAP_CHECKS.unfairShare * Math.max(b, d);
  };
  const cx = Math.floor(g.width / 2);
  const cy = Math.floor(g.height / 2);
  const c = snapToPassable(nav, (g.width / 2) * cs, (g.height / 2) * cs, r, rings);
  if (c >= 0) {
    const b = dist[0][c]!;
    const d = dist[1][c]!;
    if (Number.isFinite(b) && Number.isFinite(d) && unfair(b, d)) {
      add('warning', 'unfair', `Unfair: to the center blue drive ${Math.round(b)} m, red ${Math.round(d)} m`, [cy * g.width + cx]);
    }
  }
  // Ramps: each team's k-th nearest ramp (a symmetric map gives each team its own near ramp).
  const ramps = map.ramps
    .map((rp, k) => ({ k, i: snapToPassable(nav, (rp.x + rp.w / 2) * cs, (rp.y + rp.h / 2) * cs, r, rings) }))
    .filter((x) => x.i >= 0 && Number.isFinite(dist[0][x.i]!) && Number.isFinite(dist[1][x.i]!));
  const byTeam = [0, 1].map((t) => [...ramps].sort((a, b) => dist[t]![a.i]! - dist[t]![b.i]!));
  for (let n = 0; n < ramps.length; n++) {
    const rb = byTeam[0]![n]!;
    const rr = byTeam[1]![n]!;
    const b = dist[0][rb.i]!;
    const d = dist[1][rr.i]!;
    if (!unfair(b, d)) continue;
    const nth = n === 0 ? 'nearest ramp' : `ramp #${n + 1} by distance`;
    add('warning', 'unfair', `Unfair: to their ${nth} blue drive ${Math.round(b)} m (ramp ${rb.k + 1}), red ${Math.round(d)} m (ramp ${rr.k + 1})`, [
      ...rampCells(map, map.ramps[rb.k]!),
      ...rampCells(map, map.ramps[rr.k]!),
    ]);
  }
}
