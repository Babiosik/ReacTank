import { isContinuous, weaponHeals, weaponReach, type WeaponConfig } from '../config';
import { cellSurfaceAt, groundHeight, isVoidCell, isWallCell, type GridMap } from '../map';
import { clamp } from '../math';
import { buffSlot } from '../sim/buffs';
import { DropPhase } from '../sim/drops';
import { tankWeapon } from '../sim/gear';
import type { TankState, World } from '../sim/types';
import { tankSeesPoint } from './aim';
import type { BotBrain } from './brain';
import { navClear, navRadius, segmentWalkable, type NavGrid } from './nav';

/**
 * Stage 15b tactics: the features that were stubs in 15a. Pure helpers the
 * brain calls at its decision rate (think), never per tick; every scratch
 * buffer is preallocated (zero allocations). Each one only picks a spot or a
 * maneuver; the brain decides when it applies (feature + state + aggression).
 */
export type BotTactic = '' | 'ram' | 'push' | 'buff' | 'cover' | 'peek' | 'high' | 'flank' | 'group';

// ------------------------------------------------------------------ ramming

/** Ground this far below the target counts as a ledge worth pushing it off. */
export const LEDGE_DROP = 3;
/** A target this close (meters) to the void / a ledge can be pushed off it. */
export const EDGE_SCAN_M = 6;
/** Weapon push (impulse / target mass, m/s) that is worth aiming for a ledge. */
const WEAPON_PUSH_MIN = 1.5;
/** Rams only from this close, meters (farther: approach as usual). */
const RAM_RANGE = 22;

/** True if (x, y) has no ground (hole / open edge) or ground more than LEDGE_DROP below `z`. */
export function voidOrDrop(map: GridMap, x: number, y: number, z: number): boolean {
  const cx = Math.floor(x / map.cellSize);
  const cy = Math.floor(y / map.cellSize);
  if (isVoidCell(map, cx, cy)) return true;
  if (isWallCell(map, cx, cy)) return false;
  return cellSurfaceAt(map, cx, cy, x, y) < z - LEDGE_DROP;
}

/**
 * Nearest point within `maxDist` of (x, y) where a tank standing at height
 * `z` would fall (void, or a ledge LEDGE_DROP+ down). Writes it into out[0..1]
 * and returns its distance (Infinity if none). Cells are scanned in a square.
 */
export function edgeNear(map: GridMap, x: number, y: number, z: number, maxDist: number, out: Float32Array): number {
  const cs = map.cellSize;
  const r = Math.ceil(maxDist / cs);
  const cx0 = Math.floor(x / cs);
  const cy0 = Math.floor(y / cs);
  let best = Infinity;
  for (let cy = cy0 - r; cy <= cy0 + r; cy++) {
    for (let cx = cx0 - r; cx <= cx0 + r; cx++) {
      const px = clamp(x, cx * cs, (cx + 1) * cs);
      const py = clamp(y, cy * cs, (cy + 1) * cs);
      const d = Math.hypot(px - x, py - y);
      if (d > maxDist || d >= best) continue;
      if (!isVoidCell(map, cx, cy)) {
        if (isWallCell(map, cx, cy)) continue;
        if (cellSurfaceAt(map, cx, cy, px, py) >= z - LEDGE_DROP) continue;
      }
      best = d;
      out[0] = px;
      out[1] = py;
    }
  }
  return best;
}

const EDGE_TMP = new Float32Array(2);
const PUSH_TMP = new Float32Array(2);

/**
 * Pushing a target off a ledge / into the void (ramming feature). Writes the
 * spot to drive to into b.tacticX/Y and returns 'push' (stand on the far side
 * and shoot: a weapon with a push), 'ram' (drive through the target toward
 * the edge, b.ramming once lined up) or '' (no edge near / not worth it).
 * Heavy hulls ram more willingly; aggression lowers the mass bar.
 */
export function planPush(world: World, nav: NavGrid, b: BotBrain, target: TankState, weapon: WeaponConfig, pref: number): BotTactic {
  const me = b.tank;
  b.ramming = false;
  if (target.protectMs > 0 || target.isStatic || !target.grounded) return '';
  const ed = edgeNear(world.map, target.x, target.y, target.z, EDGE_SCAN_M, EDGE_TMP);
  if (ed === Infinity) return '';
  let dx = EDGE_TMP[0]! - target.x;
  let dy = EDGE_TMP[1]! - target.y;
  let len = Math.hypot(dx, dy);
  if (len < 0.1) {
    dx = target.x - me.x;
    dy = target.y - me.y;
    len = Math.hypot(dx, dy) || 1;
  }
  dx /= len;
  dy /= len;
  b.edgeX = EDGE_TMP[0]!;
  b.edgeY = EDGE_TMP[1]!;
  const nr = navRadius(me) + 0.3;
  const reach = weaponReach(weapon);
  // A weapon with a push: shoot from the far side, so the hit sends it over.
  if (!weaponHeals(weapon) && (weapon.impulse ?? 0) / Math.max(0.2, target.mass) >= WEAPON_PUSH_MIN) {
    const d0 = clamp(pref > 0 ? pref : reach * 0.5, 6, reach * 0.8);
    // the preferred distance, or closer if the far side runs out of room
    for (let k = 0; k < 4; k++) {
      const d = Math.max(6, d0 * (1 - k * 0.25));
      const px = target.x - dx * d;
      const py = target.y - dy * d;
      if (!navClear(nav, px, py, nr) || edgeNear(world.map, px, py, groundHeight(world.map, px, py), nr + 1, PUSH_TMP) !== Infinity) continue;
      b.tacticX = px;
      b.tacticY = py;
      return 'push';
    }
  }
  // Ram with the hull: only on the same level, only a hull that won't just bounce off.
  if (Math.abs(target.z - me.z) > 1) return '';
  if (me.mass < target.mass * (1.15 - 0.4 * b.profile.aggression)) return '';
  const rx = me.x - target.x;
  const ry = me.y - target.y;
  const rd = Math.hypot(rx, ry) || 1;
  if (rd > RAM_RANGE) return '';
  const behind = -(rx * dx + ry * dy) / rd; // 1 = right behind it, the edge straight ahead
  if (behind > 0.8) {
    b.ramming = true;
    b.tacticX = target.x + dx * 2;
    b.tacticY = target.y + dy * 2;
    return 'ram';
  }
  // get behind it first
  const back = me.radius + target.radius + 3;
  const bx = target.x - dx * back;
  const by = target.y - dy * back;
  if (!navClear(nav, bx, by, nr)) return '';
  b.tacticX = bx;
  b.tacticY = by;
  return 'ram';
}

/**
 * Ledge guard for driving off the nav grid (a ram, a dodge): true if the
 * ground a bit ahead along `dir` (+1 forward, -1 back) is the void or a drop.
 */
export function ledgeAhead(world: World, me: TankState, dir: number, speed: number): boolean {
  const look = me.halfLength + 1.2 + Math.abs(speed) * 0.35;
  const c = Math.cos(me.angle) * dir;
  const s = Math.sin(me.angle) * dir;
  const map = world.map;
  return voidOrDrop(map, me.x + c * look, me.y + s * look, me.z) || voidOrDrop(map, me.x + c * look * 0.6, me.y + s * look * 0.6, me.z);
}

// -------------------------------------------------------------------- buffs

/** Buffs / medkits are picked up within this radius, meters (a medkit at low HP: twice as far). */
export const BUFF_RADIUS = 16;
/** Below this HP fraction a medkit goes first. */
export const MEDKIT_HP = 0.5;

/**
 * The best buff / medkit box on the ground near the bot (crystal boxes are
 * never sought): writes it into b.tacticX/Y and b.dropId. Safe = no living
 * enemy is closer to the box than the bot (within 40 m of it). A buff the bot
 * already has (> 3 s left) and a medkit at full HP are skipped.
 */
export function pickDrop(world: World, b: BotBrain): boolean {
  const d = world.drops;
  if (!d.on) return false;
  const me = b.tank;
  const types = world.config.drops.types;
  const low = me.hp / me.maxHp < MEDKIT_HP;
  let best = Infinity;
  for (let i = 0; i < d.pool.length; i++) {
    const p = d.pool[i]!;
    if (p.phase !== DropPhase.Ground || p.id === b.dropSkipId) continue;
    const t = types[d.typeIds[p.type]!];
    if (!t) continue;
    const heal = t.content.heal !== undefined;
    const buff = t.content.buff;
    if (!heal && !buff) continue;
    if (heal && me.hp >= me.maxHp * 0.95) continue;
    if (buff && (me.buffMs[buffSlot(buff.stat)] ?? 0) > 3000) continue;
    const dist = Math.hypot(p.x - me.x, p.y - me.y);
    const urgent = heal && low;
    if (dist > (urgent ? BUFF_RADIUS * 2 : BUFF_RADIUS)) continue;
    const score = urgent ? dist * 0.3 : dist;
    if (score >= best || !dropSafe(world, me, p.x, p.y, dist)) continue;
    best = score;
    b.dropId = p.id;
    b.tacticX = p.x;
    b.tacticY = p.y;
  }
  return best < Infinity;
}

function dropSafe(world: World, me: TankState, x: number, y: number, dist: number): boolean {
  const tanks = world.tanks;
  for (let i = 0; i < tanks.length; i++) {
    const o = tanks[i]!;
    if (!o.alive || o.team === me.team || o.isStatic) continue;
    const de = Math.hypot(o.x - x, o.y - y);
    if (de < dist && de < 40) return false;
  }
  return true;
}

/** Is the box the bot is after still on the ground? */
export function dropStillThere(world: World, b: BotBrain): boolean {
  const pool = world.drops.pool;
  for (let i = 0; i < pool.length; i++) {
    const p = pool[i]!;
    if (p.id === b.dropId && p.phase === DropPhase.Ground) return true;
  }
  return false;
}

// ----------------------------------------------------------------- grouping

/**
 * Spacing kept from allies: never so close that one blast hits both
 * (the largest enemy aoeRadius x 1.6, at least 6 m).
 */
export function groupSpacing(world: World, me: TankState): number {
  let aoe = 0;
  const tanks = world.tanks;
  for (let i = 0; i < tanks.length; i++) {
    const o = tanks[i]!;
    if (o.team === me.team || o.isStatic) continue;
    aoe = Math.max(aoe, tankWeapon(world, o).aoeRadius ?? 0);
  }
  return Math.max(6, aoe * 1.6);
}

/**
 * Who a grouping bot keeps with: the nearest living ally with a lower id
 * (within 90 m). The lowest id of a group leads (null: patrols on its own),
 * so followers form a chain instead of circling each other.
 */
export function groupLeader(world: World, me: TankState): TankState | null {
  let best: TankState | null = null;
  let bestD = 90;
  const tanks = world.tanks;
  for (let i = 0; i < tanks.length; i++) {
    const o = tanks[i]!;
    if (!o.alive || o === me || o.team !== me.team || o.isStatic || o.id > me.id) continue;
    const d = Math.hypot(o.x - me.x, o.y - me.y);
    if (d < bestD) {
      bestD = d;
      best = o;
    }
  }
  return best;
}

/** True if a living ally (not `me`) stands within `r` of (x, y). */
export function allyWithin(world: World, me: TankState, x: number, y: number, r: number): boolean {
  const tanks = world.tanks;
  for (let i = 0; i < tanks.length; i++) {
    const o = tanks[i]!;
    if (!o.alive || o === me || o.team !== me.team) continue;
    const dx = o.x - x;
    const dy = o.y - y;
    if (dx * dx + dy * dy < r * r) return true;
  }
  return false;
}

// -------------------------------------------------------------------- dodge

/** Shells slower than this (m/s) can be seen coming and dodged. */
export const DODGE_MAX_SPEED = 120;
/** Reacts to a shell that will arrive within this many seconds. */
const DODGE_HORIZON = 1.2;
export const DODGE_MS = 550;

/**
 * A slow enemy shell on course to hit the bot: sets b.dodgeX/Y (a unit
 * direction away from its line, toward walkable ground) and b.dodgeMs.
 */
export function senseShell(world: World, nav: NavGrid, b: BotBrain): boolean {
  const me = b.tank;
  const ps = world.projectiles;
  for (let i = 0; i < ps.length; i++) {
    const p = ps[i]!;
    if (!p.active || p.ownerTeam === me.team) continue;
    const s2 = p.vx * p.vx + p.vy * p.vy;
    if (s2 < 1 || s2 > DODGE_MAX_SPEED * DODGE_MAX_SPEED) continue;
    if (Math.abs(p.z - (me.z + 1)) > 3) continue;
    const rx = me.x - p.x;
    const ry = me.y - p.y;
    const t = (rx * p.vx + ry * p.vy) / s2;
    if (t <= 0 || t > DODGE_HORIZON) continue;
    const mx = rx - p.vx * t;
    const my = ry - p.vy * t;
    if (Math.hypot(mx, my) > me.radius + 1.2) continue;
    const s = Math.sqrt(s2);
    const px = -p.vy / s;
    const py = p.vx / s;
    let side = mx * px + my * py;
    side = Math.abs(side) < 0.05 ? b.orbitSide : Math.sign(side);
    const nr = navRadius(me);
    for (let k = 0; k < 2; k++) {
      const sx = px * side;
      const sy = py * side;
      if (segmentWalkable(nav, me.x, me.y, me.x + sx * 3, me.y + sy * 3, nr)) {
        b.dodgeX = sx;
        b.dodgeY = sy;
        b.dodgeMs = DODGE_MS;
        return true;
      }
      side = -side;
    }
    return false;
  }
  return false;
}

// -------------------------------------------------------------------- cover

/**
 * Peek out + hide again must fit into the reload: cover pays off only when
 * reloadMs >= COVER_CYCLE x the drive between the spots (charged weapons and
 * low HP always: then it waits in cover at least COVER_HURT_HIDE_MS).
 */
export const COVER_CYCLE = 2;
export const COVER_HURT_HIDE_MS = 700;
/** Below this HP fraction any discrete gun fights from cover. */
export const COVER_HURT_HP = 0.5;
/** Drive time between cover and peek spots: distance / speed + this (start, stop, turn), ms. */
export const COVER_TRAVEL_MS = 400;
/** Re-search cover this often, ms. */
export const COVER_SEARCH_MS = 2000;
const COVER_RINGS = [4, 8] as const;
const COVER_DIRS = 12;

/**
 * Cover against `target`: a spot near the bot the target can't see
 * (wall / house / ledge in between) with a peek spot next to it it can see,
 * within the weapon's reach. Writes b.coverX/Y and b.peekX/Y.
 */
export function findCover(world: World, nav: NavGrid, b: BotBrain, target: TankState, reach: number): boolean {
  const me = b.tank;
  const nr = navRadius(me) + 0.3;
  let best = Infinity;
  for (let ri = 0; ri < COVER_RINGS.length; ri++) {
    const rr = COVER_RINGS[ri]!;
    for (let k = 0; k < COVER_DIRS; k++) {
      const a = (k * Math.PI * 2) / COVER_DIRS;
      const cx = me.x + Math.cos(a) * rr;
      const cy = me.y + Math.sin(a) * rr;
      const dT = Math.hypot(cx - target.x, cy - target.y);
      if (dT > reach * 0.95 || dT < 6 || rr + 1.75 >= best) continue;
      if (!navClear(nav, cx, cy, nr) || tankSeesPoint(world, target, cx, cy)) continue;
      const tx = (target.x - cx) / dT;
      const ty = (target.y - cy) / dT;
      // the whole hull hidden, not just its center
      const h = me.halfLength;
      if (tankSeesPoint(world, target, cx - ty * h, cy + tx * h) || tankSeesPoint(world, target, cx + ty * h, cy - tx * h)) continue;
      for (let j = 0; j < 6; j++) {
        // to either side of the line to the target, or a step toward it; near first
        const dir = j % 3;
        const step = j < 3 ? 3.5 : 6;
        if (rr + step * 0.5 >= best) break;
        const ox = dir === 0 ? -ty : dir === 1 ? ty : tx;
        const oy = dir === 0 ? tx : dir === 1 ? -tx : ty;
        const px = cx + ox * step;
        const py = cy + oy * step;
        if (!navClear(nav, px, py, nr) || !segmentWalkable(nav, cx, cy, px, py, nr - 0.3)) continue;
        // out in the open with the whole hull (the bot's own sight test wants most of the box)
        if (!tankSeesPoint(world, target, px, py)) continue;
        if (!tankSeesPoint(world, target, px - ty * h, py + tx * h) || !tankSeesPoint(world, target, px + ty * h, py - tx * h)) continue;
        best = rr + step * 0.5;
        b.coverX = cx;
        b.coverY = cy;
        b.peekX = px;
        b.peekY = py;
        break;
      }
    }
  }
  return best < Infinity;
}

/** Does this bot fight from cover with this weapon right now? (continuous streams never do) */
export function wantsCover(b: BotBrain, weapon: WeaponConfig): boolean {
  if (isContinuous(weapon) || weaponHeals(weapon)) return false;
  const me = b.tank;
  // reckless bots don't bother unless hurt
  return b.profile.aggression <= 0.8 || me.hp / me.maxHp < COVER_HURT_HP;
}

// ----------------------------------------------------------- height / flank

/** Height advantage worth driving for, meters. */
const HIGH_GAIN = 1.5;
export const HIGH_SEARCH_MS = 3000;
const HIGH_DIRS = 12;
const HIGH_RINGS = [0.5, 0.75, 1] as const;

/**
 * High ground in reach of the target (plateau, ramp top) it can be seen
 * from: writes b.tacticX/Y. Nav (A*) finds the ramp up.
 */
export function findHighGround(world: World, nav: NavGrid, b: BotBrain, target: TankState, dist: number): boolean {
  const me = b.tank;
  const nr = navRadius(me) + 0.3;
  let best = -Infinity;
  for (let k = 0; k < HIGH_DIRS * HIGH_RINGS.length; k++) {
    const a = ((k % HIGH_DIRS) * Math.PI * 2) / HIGH_DIRS;
    const r = dist * HIGH_RINGS[Math.floor(k / HIGH_DIRS)]!;
    const x = target.x + Math.cos(a) * r;
    const y = target.y + Math.sin(a) * r;
    const z = groundHeight(world.map, x, y);
    if (z < me.z + HIGH_GAIN || z < target.z + HIGH_GAIN || z === Infinity) continue;
    if (!navClear(nav, x, y, nr) || !tankSeesPoint(world, target, x, y)) continue;
    const score = z * 2 - Math.hypot(x - me.x, y - me.y) * 0.2;
    if (score <= best) continue;
    best = score;
    b.tacticX = x;
    b.tacticY = y;
  }
  return best > -Infinity;
}

/** Flankers: the more aggressive bots (about 40 % of a team, aggression is spread evenly). */
export function isFlanker(b: BotBrain): boolean {
  return b.profile.aggression > 0.6;
}

/**
 * Flank spot: around the target at `dist`, at the angle chosen when the
 * flank began (b.flankAngle: `orbitSide` x ~70° off the line from the target
 * to the bot), so the spot moves only with the target. Writes b.tacticX/Y.
 */
export function flankSpot(nav: NavGrid, b: BotBrain, target: TankState, dist: number): boolean {
  const me = b.tank;
  const nr = navRadius(me) + 0.3;
  const fresh = Number.isNaN(b.flankAngle);
  const base = Math.atan2(me.y - target.y, me.x - target.x);
  for (let k = 0; k < 3; k++) {
    const a = fresh ? base + b.orbitSide * (1.25 - k * 0.3) : b.flankAngle - b.orbitSide * k * 0.3;
    const x = target.x + Math.cos(a) * dist;
    const y = target.y + Math.sin(a) * dist;
    if (!navClear(nav, x, y, nr)) continue;
    if (fresh) b.flankAngle = a;
    b.tacticX = x;
    b.tacticY = y;
    return true;
  }
  return false;
}
