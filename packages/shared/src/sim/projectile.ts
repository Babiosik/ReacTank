import { MAX_PROJECTILES } from '../constants';
import { projectileWeapon } from './gear';
import { resolveImpact } from './combat';
import { emitEvent } from './events';
import { hugGroundHeight } from '../map';
import { rayTankBox } from './box';
import { createRayHit, raycastHug, raycastTerrain } from './raycast';
import { EventType, type Projectile, type TankState, type World } from './types';

const hit = createRayHit();

export function createProjectilePool(): Projectile[] {
  const pool: Projectile[] = [];
  for (let i = 0; i < MAX_PROJECTILES; i++) {
    pool.push({
      active: false,
      x: 0,
      y: 0,
      z: 0,
      prevX: 0,
      prevY: 0,
      prevZ: 0,
      slope: 0,
      hug: 0,
      vx: 0,
      vy: 0,
      ownerId: -1,
      ownerTeam: -1,
      weaponId: '',
      weaponLevel: 0,
      bouncesLeft: 0,
      distLeft: 0,
      gen: 0,
      shot: -1,
    });
  }
  return pool;
}

export function allocProjectile(world: World): Projectile | null {
  const pool = world.projectiles;
  for (let i = 0; i < pool.length; i++) {
    const p = pool[i]!;
    if (!p.active) {
      p.gen = (p.gen + 1) & 0xff;
      return p;
    }
  }
  return null;
}

/**
 * Advances a projectile by `dist` horizontal meters, handling terrain hits,
 * wall bounces and tank hits. Allies of the shooter are passed through.
 * Bounces reflect off vertical faces; hitting a top surface (ground, plateau,
 * wall top) ends the flight. After a bounce a `groundHug` shell hugs the
 * terrain for the rest of its flight.
 */
export function moveProjectile(world: World, p: Projectile, dist: number): void {
  const weapon = projectileWeapon(world, p);
  if (!weapon) {
    p.active = false;
    return;
  }
  if (p.hug > 0) {
    moveHugging(world, p, dist);
    return;
  }
  const radius = weapon.projectileRadius ?? 0;
  let remaining = Math.min(dist, p.distLeft);
  const expired = dist >= p.distLeft;

  for (let iter = 0; iter < 8 && remaining > 1e-6; iter++) {
    const speed = Math.hypot(p.vx, p.vy);
    if (speed < 1e-6) break;
    const dx = p.vx / speed;
    const dy = p.vy / speed;

    const terrainHit = raycastTerrain(world.map, p.x, p.y, p.z, dx, dy, p.slope, remaining, hit);
    let bestT = terrainHit ? hit.dist : remaining;
    let target: TankState | null = null;

    for (let i = 0; i < world.tanks.length; i++) {
      const t = world.tanks[i]!;
      if (!t.alive || t.id === p.ownerId || t.team === p.ownerTeam) continue;
      const tt = rayTankBox(p.x, p.y, p.z, dx, dy, p.slope, t, radius);
      if (tt >= 0 && tt <= bestT) {
        bestT = tt;
        target = t;
      }
    }

    if (target) {
      p.x += dx * bestT;
      p.y += dy * bestT;
      p.z += p.slope * bestT;
      p.active = false;
      resolveImpact(world, p.x, p.y, p.z, target, p.ownerId, p.ownerTeam, weapon, p.shot, p.vx, p.vy);
      return;
    }

    if (terrainHit) {
      p.x = hit.x + hit.nx * 1e-3;
      p.y = hit.y + hit.ny * 1e-3;
      p.z = hit.z + hit.nz * 1e-3;
      remaining -= hit.dist;
      p.distLeft -= hit.dist;
      if (p.bouncesLeft > 0 && hit.nz === 0) {
        p.bouncesLeft--;
        if (hit.nx !== 0) p.vx = -p.vx;
        if (hit.ny !== 0) p.vy = -p.vy;
        emitEvent(world, EventType.Bounce, p.x, p.y, -1, p.ownerId, 0, p.weaponId, p.z);
        if ((weapon.groundHug ?? 0) > 0) {
          // Whatever height it was aimed at, from here on the shell hugs the terrain.
          p.hug = weapon.groundHug!;
          p.slope = 0;
          p.z = hugGroundHeight(world.map, p.x, p.y, p.z - p.hug) + p.hug;
          if (remaining > 1e-6) moveHugging(world, p, remaining);
          return;
        }
        continue;
      }
      p.active = false;
      resolveImpact(world, p.x, p.y, p.z, null, p.ownerId, p.ownerTeam, weapon, p.shot, p.vx, p.vy);
      return;
    }

    p.x += dx * remaining;
    p.y += dy * remaining;
    p.z += p.slope * remaining;
    p.distLeft -= remaining;
    remaining = 0;
  }

  if (expired || p.distLeft <= 1e-6) {
    p.active = false;
    // Explosive shells detonate at max range; plain shells just vanish.
    if ((weapon.aoeRadius ?? 0) > 0) {
      resolveImpact(world, p.x, p.y, p.z, null, p.ownerId, p.ownerTeam, weapon, p.shot, p.vx, p.vy);
    }
  }
}

/**
 * Terrain-hugging flight: the shell stays `p.hug` meters above the ground,
 * climbs ramps, drops off ledges and reflects off vertical faces.
 */
function moveHugging(world: World, p: Projectile, dist: number): void {
  const weapon = projectileWeapon(world, p)!;
  const map = world.map;
  const radius = weapon.projectileRadius ?? 0;
  let remaining = Math.min(dist, p.distLeft);
  const expired = dist >= p.distLeft;

  for (let iter = 0; iter < 8 && remaining > 1e-6; iter++) {
    const speed = Math.hypot(p.vx, p.vy);
    if (speed < 1e-6) break;
    const dx = p.vx / speed;
    const dy = p.vy / speed;

    const wallHit = raycastHug(map, p.x, p.y, dx, dy, remaining, hit, p.z - p.hug);
    let bestT = wallHit ? hit.dist : remaining;
    let target: TankState | null = null;
    for (let i = 0; i < world.tanks.length; i++) {
      const t = world.tanks[i]!;
      if (!t.alive || t.id === p.ownerId || t.team === p.ownerTeam) continue;
      // Footprint first, then the shell's height where it enters the box.
      const tt = rayTankBox(p.x, p.y, t.z + t.bodyHeight * 0.5, dx, dy, 0, t, radius);
      if (tt < 0 || tt > bestT) continue;
      const z = hugGroundHeight(map, p.x + dx * tt, p.y + dy * tt, p.z - p.hug) + p.hug;
      if (z < t.z - radius || z > t.z + t.bodyHeight + radius) continue;
      bestT = tt;
      target = t;
    }

    if (target) {
      p.x += dx * bestT;
      p.y += dy * bestT;
      p.z = hugGroundHeight(map, p.x, p.y, p.z - p.hug) + p.hug;
      p.active = false;
      resolveImpact(world, p.x, p.y, p.z, target, p.ownerId, p.ownerTeam, weapon, p.shot, p.vx, p.vy);
      return;
    }

    if (wallHit) {
      p.x = hit.x + hit.nx * 1e-3;
      p.y = hit.y + hit.ny * 1e-3;
      p.z = hugGroundHeight(map, p.x, p.y, p.z - p.hug) + p.hug;
      remaining -= hit.dist;
      p.distLeft -= hit.dist;
      if (p.bouncesLeft > 0) {
        p.bouncesLeft--;
        if (hit.nx !== 0) p.vx = -p.vx;
        if (hit.ny !== 0) p.vy = -p.vy;
        emitEvent(world, EventType.Bounce, p.x, p.y, -1, p.ownerId, 0, p.weaponId, p.z);
        continue;
      }
      p.active = false;
      resolveImpact(world, p.x, p.y, p.z, null, p.ownerId, p.ownerTeam, weapon, p.shot, p.vx, p.vy);
      return;
    }

    p.x += dx * remaining;
    p.y += dy * remaining;
    p.z = hugGroundHeight(map, p.x, p.y, p.z - p.hug) + p.hug;
    p.distLeft -= remaining;
    remaining = 0;
  }

  if (expired || p.distLeft <= 1e-6) {
    p.active = false;
    if ((weapon.aoeRadius ?? 0) > 0) resolveImpact(world, p.x, p.y, p.z, null, p.ownerId, p.ownerTeam, weapon, p.shot, p.vx, p.vy);
  }
}

export function updateProjectiles(world: World, dt: number): void {
  const pool = world.projectiles;
  for (let i = 0; i < pool.length; i++) {
    const p = pool[i]!;
    if (!p.active) continue;
    p.prevX = p.x;
    p.prevY = p.y;
    p.prevZ = p.z;
    moveProjectile(world, p, Math.hypot(p.vx, p.vy) * dt);
  }
}
