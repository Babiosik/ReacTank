import type { WeaponConfig } from '../config';
import { applyOnHit } from './combat';
import { emitEvent } from './events';
import { allocProjectile, moveProjectile } from './projectile';
import { aimShot, createShotAim } from './autoaim';
import { rayTankBox } from './box';
import { groundHeight } from '../map';
import { createRayHit, raycastTerrain, terrainLineClear } from './raycast';
import { EventType, type TankState, type World } from './types';

const hit = createRayHit();
const aim = createShotAim();
// Scratch buffers for hitscan piercing (no per-shot allocation).
const pierceIdx: number[] = [];
const pierceT: number[] = [];

/** Runs the weapon state machine for one tank for one tick. */
export function updateWeapon(world: World, tank: TankState, weapon: WeaponConfig, dt: number): void {
  const dtMs = dt * 1000;
  if (tank.reloadMs > 0) tank.reloadMs -= dtMs;

  switch (weapon.fire) {
    case 'projectile':
      if (tank.input.fire && tank.reloadMs <= 0) {
        fireProjectile(world, tank, weapon);
        tank.reloadMs += weapon.reloadMs;
        if (tank.reloadMs < 0) tank.reloadMs = 0;
      }
      break;
    case 'hitscan':
      updateHitscan(world, tank, weapon, dtMs);
      break;
    case 'cone':
    case 'beam':
      updateContinuous(world, tank, weapon, dt);
      break;
  }
}

/** Resets per-weapon state, e.g. on respawn or loadout change. */
export function resetWeaponState(tank: TankState, weapon: WeaponConfig): void {
  tank.reloadMs = 0;
  tank.chargeMs = 0;
  tank.barrelIndex = 0;
  tank.energy = weapon.energyMax ?? 0;
  tank.overheated = false;
  tank.firing = false;
  tank.beamTargetId = -1;
  tank.beamEndX = tank.x;
  tank.beamEndY = tank.y;
}

// ---------------------------------------------------------------- projectile

function fireProjectile(world: World, tank: TankState, weapon: WeaponConfig): void {
  const p = allocProjectile(world);
  if (!p) return;

  const a = tank.angle + tank.turretAngle;
  const tx = Math.cos(a);
  const ty = Math.sin(a);

  const barrels = weapon.barrels ?? 1;
  let lateral = 0;
  if (barrels > 1) {
    const spacing = weapon.barrelSpacing ?? 0.5;
    lateral = -spacing / 2 + (spacing * (tank.barrelIndex % barrels)) / (barrels - 1);
    tank.barrelIndex = (tank.barrelIndex + 1) % barrels;
  }
  // Right-hand perpendicular of the turret direction (tx, ty) is (-ty, tx).
  const ox = tank.x - ty * lateral;
  const oy = tank.y + tx * lateral;
  const oz = tank.z + tank.muzzleHeight;
  const speed = weapon.projectileSpeed ?? 50;
  const reach = weapon.range + weapon.muzzleLength;
  aimShot(world, tank, weapon, ox, oy, oz, a, reach, aim);
  const { dx, dy, slope } = aim;
  // Terrain-hugging shells fly straight only when aimed at someone.
  const hug = (weapon.groundHug ?? 0) > 0 && aim.targetId < 0 ? weapon.groundHug! : 0;

  p.active = true;
  p.x = ox;
  p.y = oy;
  p.z = hug > 0 ? groundHeight(world.map, ox, oy) + hug : oz;
  p.slope = hug > 0 ? 0 : slope;
  p.hug = hug;
  p.vx = dx * speed;
  p.vy = dy * speed;
  p.ownerId = tank.id;
  p.ownerTeam = tank.team;
  p.weaponId = weapon.id;
  p.bouncesLeft = weapon.bounces ?? 0;
  p.distLeft = reach;
  p.shot = beginShot(world, tank);

  emitEvent(
    world,
    EventType.Fire,
    ox + tx * weapon.muzzleLength,
    oy + ty * weapon.muzzleLength,
    -1,
    tank.id,
    a,
    weapon.id,
    oz + slope * weapon.muzzleLength,
  );

  // Spawn at the hull center and sweep to the muzzle, so shooting point-blank
  // into a wall or a tank still collides instead of tunnelling.
  moveProjectile(world, p, weapon.muzzleLength);
  p.prevX = p.x;
  p.prevY = p.y;
  p.prevZ = p.z;
}

// ------------------------------------------------------------------- hitscan

function updateHitscan(world: World, tank: TankState, weapon: WeaponConfig, dtMs: number): void {
  if (tank.chargeMs > 0) {
    // Committed: the shot goes off when the charge completes, wherever the turret points.
    tank.chargeMs -= dtMs;
    if (tank.chargeMs <= 0) {
      tank.chargeMs = 0;
      fireHitscan(world, tank, weapon);
      tank.reloadMs = weapon.reloadMs;
    }
    return;
  }
  if (!tank.input.fire || tank.reloadMs > 0) return;
  if ((weapon.chargeMs ?? 0) > 0) {
    tank.chargeMs = weapon.chargeMs!;
    emitEvent(world, EventType.Charge, tank.x, tank.y, tank.id, tank.id, weapon.chargeMs!, weapon.id);
  } else {
    fireHitscan(world, tank, weapon);
    tank.reloadMs = weapon.reloadMs;
  }
}

/** Hands out a new shot id and counts the shot (accuracy stats). */
function beginShot(world: World, tank: TankState): number {
  if (world.stats) world.stats.shot(tank.id);
  return ++world.shotSeq;
}

export function fireHitscan(world: World, tank: TankState, weapon: WeaponConfig): void {
  const a = tank.angle + tank.turretAngle;
  const maxDist = weapon.range + weapon.muzzleLength;
  const oz = tank.z + tank.muzzleHeight;
  // Server lag compensation: aim and hit-test against the targets as the shooter saw them.
  const lagComp = world.lagComp;
  if (lagComp) lagComp.begin(world, tank);
  aimShot(world, tank, weapon, tank.x, tank.y, oz, a, maxDist, aim);
  const { dx, dy, slope } = aim;
  const wallDist = raycastTerrain(world.map, tank.x, tank.y, oz, dx, dy, slope, maxDist, hit) ? hit.dist : maxDist;

  // Collect enemies along the ray, nearest first.
  pierceIdx.length = 0;
  pierceT.length = 0;
  for (let i = 0; i < world.tanks.length; i++) {
    const t = world.tanks[i]!;
    if (!t.alive || t.id === tank.id || t.team === tank.team) continue;
    const tt = rayTankBox(tank.x, tank.y, oz, dx, dy, slope, t, 0);
    if (tt < 0 || tt > wallDist) continue;
    let j = pierceT.length;
    pierceIdx.push(i);
    pierceT.push(tt);
    while (j > 0 && pierceT[j - 1]! > tt) {
      pierceT[j] = pierceT[j - 1]!;
      pierceIdx[j] = pierceIdx[j - 1]!;
      j--;
    }
    pierceT[j] = tt;
    pierceIdx[j] = i;
  }
  if (lagComp) lagComp.end(world);

  let endDist = wallDist;
  let scale = 1;
  const falloff = weapon.pierceFalloff ?? 1;
  world.activeShot = beginShot(world, tank);
  for (let k = 0; k < pierceIdx.length; k++) {
    applyOnHit(world, world.tanks[pierceIdx[k]!]!, tank.id, tank.team, weapon, scale);
    if (!weapon.pierce) {
      endDist = pierceT[k]!;
      break;
    }
    scale *= falloff;
  }
  world.activeShot = -1;

  const e = emitEvent(
    world,
    EventType.Pierce,
    tank.x + Math.cos(a) * weapon.muzzleLength,
    tank.y + Math.sin(a) * weapon.muzzleLength,
    -1,
    tank.id,
    a,
    weapon.id,
    oz + slope * weapon.muzzleLength,
  );
  if (e) {
    e.x2 = tank.x + dx * endDist;
    e.y2 = tank.y + dy * endDist;
    e.z2 = oz + slope * endDist;
  }
}

// ---------------------------------------------------------------- continuous

function updateContinuous(world: World, tank: TankState, weapon: WeaponConfig, dt: number): void {
  const max = weapon.energyMax ?? 100;
  if (tank.overheated && tank.energy >= max * (weapon.energyRestart ?? 0.25)) tank.overheated = false;

  const wasFiring = tank.firing;
  tank.firing = tank.input.fire && !tank.overheated && tank.energy > 0;
  if (!tank.firing) {
    tank.energy = Math.min(max, tank.energy + (weapon.energyRegen ?? 20) * dt);
    tank.beamTargetId = -1;
    return;
  }
  if (!wasFiring) {
    emitEvent(world, EventType.Fire, tank.x, tank.y, -1, tank.id, tank.angle + tank.turretAngle, weapon.id, tank.z + tank.muzzleHeight);
  }

  tank.energy -= (weapon.energyDrain ?? 20) * dt;
  if (tank.energy <= 0) {
    tank.energy = 0;
    tank.overheated = true;
  }
  world.activeShot = beginShot(world, tank);
  if (weapon.fire === 'cone') coneAttack(world, tank, weapon, dt);
  else beamAttack(world, tank, weapon, dt);
  world.activeShot = -1;
}

/** Height on `to`'s box closest to `oz` (where a stream from that height aims). */
function streamTargetZ(to: TankState, oz: number): number {
  return oz < to.z ? to.z : oz > to.z + to.bodyHeight ? to.z + to.bodyHeight : oz;
}

/**
 * True if `to` is within the stream's vertical tolerance and nothing in the
 * terrain blocks the line from the muzzle to it.
 */
function streamReaches(world: World, from: TankState, to: TankState, weapon: WeaponConfig, dist: number): boolean {
  const oz = from.z + from.muzzleHeight;
  const tz = streamTargetZ(to, oz);
  const half = (weapon.coneAngle ?? 0) / 2;
  const pitch = Math.atan2(tz - oz, Math.max(dist - to.radius, 0.1));
  const vTol = Math.max(pitch >= 0 ? (weapon.autoAimPitch ?? 0) : (weapon.autoAimPitchDown ?? weapon.autoAimPitch ?? 0), half);
  if (Math.abs(pitch) > vTol) return false;
  if (dist < 1e-6) return true;
  const k = Math.max(0, dist - to.radius) / dist;
  return terrainLineClear(world.map, from.x, from.y, oz, from.x + (to.x - from.x) * k, from.y + (to.y - from.y) * k, tz, hit);
}

/**
 * Angle between the aim and the target, minus the target's angular half-size,
 * so big tanks at the cone edge still count.
 */
function aimOffset(tank: TankState, t: TankState, dist: number): number {
  const a = tank.angle + tank.turretAngle;
  const toT = Math.atan2(t.y - tank.y, t.x - tank.x);
  let d = Math.abs(((toT - a + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
  d -= Math.atan2(t.radius, Math.max(dist, t.radius));
  return d;
}

function coneAttack(world: World, tank: TankState, weapon: WeaponConfig, dt: number): void {
  const half = (weapon.coneAngle ?? 0.5) / 2;
  const reach = weapon.range + weapon.muzzleLength;
  for (let i = 0; i < world.tanks.length; i++) {
    const t = world.tanks[i]!;
    if (!t.alive || t === tank) continue;
    const dist = Math.hypot(t.x - tank.x, t.y - tank.y);
    if (dist - t.radius > reach) continue;
    if (aimOffset(tank, t, dist) > half) continue;
    if (!streamReaches(world, tank, t, weapon, dist)) continue;
    applyOnHit(world, t, tank.id, tank.team, weapon, dt, true);
  }
}

/** Aim offset if `t` is a valid beam target, else -1. */
function beamOffset(world: World, tank: TankState, t: TankState, weapon: WeaponConfig, maxOffset: number, reach: number): number {
  if (!t.alive || t === tank) return -1;
  const dist = Math.hypot(t.x - tank.x, t.y - tank.y);
  if (dist - t.radius > reach) return -1;
  const off = Math.max(0, aimOffset(tank, t, dist));
  if (off > maxOffset) return -1;
  if (!streamReaches(world, tank, t, weapon, dist)) return -1;
  return off;
}

function beamAttack(world: World, tank: TankState, weapon: WeaponConfig, dt: number): void {
  const half = (weapon.coneAngle ?? 0.3) / 2;
  const reach = weapon.range + weapon.muzzleLength;

  // Keep the current lock while it stays roughly in sight (a bit of slack).
  let target: TankState | null = null;
  if (tank.beamTargetId >= 0) {
    for (let i = 0; i < world.tanks.length; i++) {
      const t = world.tanks[i]!;
      if (t.id === tank.beamTargetId) {
        if (beamOffset(world, tank, t, weapon, half * 1.5, reach) >= 0) target = t;
        break;
      }
    }
  }
  if (!target) {
    let best = Infinity;
    for (let i = 0; i < world.tanks.length; i++) {
      const t = world.tanks[i]!;
      const off = beamOffset(world, tank, t, weapon, half, reach);
      if (off >= 0 && off < best) {
        best = off;
        target = t;
      }
    }
  }

  if (target) {
    tank.beamTargetId = target.id;
    tank.beamEndX = target.x;
    tank.beamEndY = target.y;
    applyOnHit(world, target, tank.id, tank.team, weapon, dt, true);
  } else {
    tank.beamTargetId = -1;
    const a = tank.angle + tank.turretAngle;
    const dx = Math.cos(a);
    const dy = Math.sin(a);
    const d = raycastTerrain(world.map, tank.x, tank.y, tank.z + tank.muzzleHeight, dx, dy, 0, reach, hit) ? hit.dist : reach;
    tank.beamEndX = tank.x + dx * d;
    tank.beamEndY = tank.y + dy * d;
  }
}

