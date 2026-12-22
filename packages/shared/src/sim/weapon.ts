import type { WeaponConfig } from '../config';
import { applyOnHit, impulseHit } from './combat';
import { barrelPose, createBarrelPose, pushTank } from './physics';
import { emitEvent } from './events';
import { allocProjectile, moveProjectile } from './projectile';
import { aimShot, createShotAim } from './autoaim';
import { rayTankBox } from './box';
import { hugGroundHeight } from '../map';
import { createRayHit, raycastTerrain, terrainLineClear } from './raycast';
import { EventType, type TankState, type World } from './types';

const hit = createRayHit();
const aim = createShotAim();
const pose = createBarrelPose();
// Scratch buffers for hitscan piercing (no per-shot allocation).
const pierceIdx: number[] = [];
const pierceT: number[] = [];

/** Runs the weapon state machine for one tank for one tick. */
export function updateWeapon(world: World, tank: TankState, weapon: WeaponConfig, dt: number): void {
  const dtMs = dt * 1000;
  if (tank.reloadMs > 0) tank.reloadMs -= dtMs;
  const shots = world.shotSeq;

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
  // The first shot (or stream) ends spawn protection.
  if (tank.protectMs > 0 && (world.shotSeq !== shots || tank.firing)) tank.protectMs = 0;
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

  // Shots leave along the real barrel: terrain tilt + sway + turret.
  barrelPose(tank, pose);
  const a = pose.angle;
  const tx = pose.dx;
  const ty = pose.dy;

  const barrels = weapon.barrels ?? 1;
  let lateral = 0;
  if (barrels > 1) {
    const spacing = weapon.barrelSpacing ?? 0.5;
    lateral = -spacing / 2 + (spacing * (tank.barrelIndex % barrels)) / (barrels - 1);
    tank.barrelIndex = (tank.barrelIndex + 1) % barrels;
  }
  // Right-hand perpendicular of the turret direction (tx, ty) is (-ty, tx).
  const ox = pose.ox - ty * lateral;
  const oy = pose.oy + tx * lateral;
  const oz = pose.oz;
  const speed = weapon.projectileSpeed ?? 50;
  const reach = weapon.range + weapon.muzzleLength;
  aimShot(world, tank, weapon, ox, oy, oz, a, reach, aim, pose.pitch);
  const { dx, dy, slope } = aim;
  // Terrain-hugging shells fly straight only when aimed at someone.
  const hug = (weapon.groundHug ?? 0) > 0 && aim.targetId < 0 ? weapon.groundHug! : 0;

  p.active = true;
  p.x = ox;
  p.y = oy;
  p.z = hug > 0 ? hugGroundHeight(world.map, ox, oy, tank.z) + hug : oz;
  p.slope = hug > 0 ? 0 : slope;
  p.hug = hug;
  p.vx = dx * speed;
  p.vy = dy * speed;
  p.ownerId = tank.id;
  p.ownerTeam = tank.team;
  p.weaponId = weapon.id;
  p.weaponLevel = tank.weaponLevel;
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
  pushTank(tank, -tx, -ty, weapon.recoil ?? 0);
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

/**
 * Fires along the barrel as it is at this very tick (a charged shot takes
 * the barrel pose at the end of the charge, not at its start).
 */
export function fireHitscan(world: World, tank: TankState, weapon: WeaponConfig): void {
  barrelPose(tank, pose);
  const a = pose.angle;
  const maxDist = weapon.range + weapon.muzzleLength;
  const ox = pose.ox;
  const oy = pose.oy;
  const oz = pose.oz;
  const bdx = pose.dx;
  const bdy = pose.dy;
  // Server lag compensation: aim and hit-test against the targets as the shooter saw them.
  const lagComp = world.lagComp;
  if (lagComp) lagComp.begin(world, tank);
  aimShot(world, tank, weapon, ox, oy, oz, a, maxDist, aim, pose.pitch);
  const { dx, dy, slope } = aim;
  const wallDist = raycastTerrain(world.map, ox, oy, oz, dx, dy, slope, maxDist, hit) ? hit.dist : maxDist;

  // Collect enemies along the ray, nearest first.
  pierceIdx.length = 0;
  pierceT.length = 0;
  for (let i = 0; i < world.tanks.length; i++) {
    const t = world.tanks[i]!;
    if (!t.alive || t.id === tank.id || t.team === tank.team) continue;
    const tt = rayTankBox(ox, oy, oz, dx, dy, slope, t, 0);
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
    const target = world.tanks[pierceIdx[k]!]!;
    applyOnHit(world, target, tank.id, tank.team, weapon, scale);
    impulseHit(world, target, tank.id, tank.team, weapon, dx, dy, scale);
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
    ox + bdx * weapon.muzzleLength,
    oy + bdy * weapon.muzzleLength,
    -1,
    tank.id,
    a,
    weapon.id,
    oz + slope * weapon.muzzleLength,
  );
  if (e) {
    e.x2 = ox + dx * endDist;
    e.y2 = oy + dy * endDist;
    e.z2 = oz + slope * endDist;
  }
  pushTank(tank, -bdx, -bdy, weapon.recoil ?? 0);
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
  barrelPose(tank, pose);
  if (!wasFiring) {
    emitEvent(world, EventType.Fire, tank.x, tank.y, -1, tank.id, pose.angle, weapon.id, pose.oz);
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
 * True if `to` is within the stream's vertical tolerance (measured from the
 * barrel's elevation, `pose`) and nothing in the terrain blocks the line from
 * the muzzle to it.
 */
function streamReaches(world: World, from: TankState, to: TankState, weapon: WeaponConfig, dist: number): boolean {
  const oz = pose.oz;
  const tz = streamTargetZ(to, oz + pose.slope * Math.max(dist - to.radius, 0));
  const half = (weapon.coneAngle ?? 0) / 2;
  const pitch = Math.atan2(tz - oz, Math.max(dist - to.radius, 0.1)) - pose.pitch;
  const vTol = Math.max(pitch >= 0 ? (weapon.autoAimPitch ?? 0) : (weapon.autoAimPitchDown ?? weapon.autoAimPitch ?? 0), half);
  if (Math.abs(pitch) > vTol) return false;
  if (dist < 1e-6) return true;
  const k = Math.max(0, dist - to.radius) / dist;
  return terrainLineClear(world.map, pose.ox, pose.oy, oz, from.x + (to.x - from.x) * k, from.y + (to.y - from.y) * k, tz, hit);
}

/** Continuous weapons push enemies in contact away from the shooter (impulse per second). */
function streamPush(world: World, tank: TankState, t: TankState, weapon: WeaponConfig, dt: number): void {
  if ((weapon.impulse ?? 0) > 0) impulseHit(world, t, tank.id, tank.team, weapon, t.x - tank.x, t.y - tank.y, dt);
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
    streamPush(world, tank, t, weapon, dt);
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
    streamPush(world, tank, target, weapon, dt);
  } else {
    tank.beamTargetId = -1;
    const d = raycastTerrain(world.map, pose.ox, pose.oy, pose.oz, pose.dx, pose.dy, pose.slope, reach, hit) ? hit.dist : reach;
    tank.beamEndX = pose.ox + pose.dx * d;
    tank.beamEndY = pose.oy + pose.dy * d;
  }
}

