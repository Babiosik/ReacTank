import * as THREE from 'three';
import {
  buffGlow,
  dropTypeOf,
  EventType,
  lerp,
  lerpAngle,
  lighten,
  mixHex,
  smokeRate,
  statusColors,
  type GameConfig,
  type StatusColors,
  type TankState,
  type World,
  tankWeapon,
  type PaintConfig,
  type ScoreRow,
} from '@tanks/shared';
import { DropsView } from './DropsView';
import { FlagsView } from './FlagsView';
import type { Effects } from './Effects';
import type { MaterialFactory } from './MaterialFactory';
import {
  BARREL_Y,
  buildBlobGeometry,
  buildGroundGeometry,
  buildHullGeometry,
  buildTurretGeometry,
  buildWallGeometry,
  paletteKey,
  tankPalette,
  teamSide,
  turretX,
  turretY,
  type TankPalette,
} from './models';

interface TankView {
  hullId: string;
  weaponId: string;
  /** Paint the meshes were built / tinted with (config object: a hot reload rebuilds). */
  paint: PaintConfig | null;
  /** Modification level the turret geometry was built for (stripes). */
  weaponLevel: number;
  group: THREE.Group;
  hull: THREE.Mesh;
  turretPivot: THREE.Group;
  turret: THREE.Mesh;
  blob: THREE.Mesh;
  barrelY: number;
  hitFlash: number;
  recoil: number;
  /** Smoothed 0..1 visual status levels. */
  frost: number;
  heat: number;
  /** Smoothed 0..1 buff glow level and its last color (kept while it fades out). */
  buff: number;
  buffR: number;
  buffG: number;
  buffB: number;
  /** Smoothed terrain tilt (radians). */
  pitch: number;
  roll: number;
  /** Alive at the last sync (death / respawn edges). */
  wasAlive: boolean;
  /** Seconds left as a wreck after death (0 = hidden until respawn). */
  wreck: number;
  wreckMax: number;
  /** Flying turret (local to the hull group). */
  tvx: number;
  tvy: number;
  tvz: number;
  spin: number;
  turretBaseY: number;
  /** Turret mount along the hull (HullConfig.turretMountX). */
  turretBaseX: number;
}

/** Material tint for frozen (bluish) and scorched (darkened, glowing) tanks. */
type Tintable = THREE.Material & { color: THREE.Color; emissive: THREE.Color };

function tint(mesh: THREE.Mesh, r: number, g: number, b: number, er: number, eg: number, eb: number): void {
  const m = mesh.material as Tintable;
  m.color.setRGB(r, g, b);
  m.emissive.setRGB(er, eg, eb);
}

/** Weapon sets targets on fire (data, not id). */
function burns(w: Readonly<{ onHit: readonly object[] }>): boolean {
  for (const e of w.onHit) if ('burn' in e) return true;
  return false;
}

/** Tracer length = projectileSpeed x this (500 m/s -> 6 m). */
const TRACER_SECONDS = 0.012;
const X_AXIS = new THREE.Vector3(1, 0, 0);
/** Turret flight after a kill. */
const TURRET_GRAVITY = -18;
/** The wreck sinks into the ground over its last this-many seconds. */
const WRECK_SINK_SEC = 1;
const SMOKE_COLOR = 0x5a5856;
const WRECK_SMOKE_COLOR = 0x2c2a28;
const RESPAWN_COLOR = 0x9fe8ff;
const PROTECT_BLINK_HZ = 8;
/** Dust kicked up by a shot hitting a wall. */
const DUST_COLOR = 0x8f8676;

/**
 * Mirrors the simulation World into the three.js scene. Reads sim state only;
 * never writes to it.
 */
export class WorldView {
  readonly root = new THREE.Group();
  private readonly tanks = new Map<number, TankView>();
  private readonly geoCache = new Map<string, THREE.BufferGeometry>();
  private readonly blobCache = new Map<number, THREE.BufferGeometry>();
  private readonly projectiles: THREE.InstancedMesh;
  private readonly drops: DropsView;
  private readonly flags: FlagsView;
  private readonly m = new THREE.Matrix4();
  private readonly c = new THREE.Color();
  private readonly v = new THREE.Vector3();
  private readonly dir = new THREE.Vector3();
  private readonly scl = new THREE.Vector3();
  private readonly q = new THREE.Quaternion();
  private blobsVisible = true;
  /**
   * Online: this tank's hitscan flash / recoil already played locally, so the
   * server's Pierce event only adds the tracer.
   */
  localMuzzleOf = -1;
  private readonly status: StatusColors = { burn: 0, slow: 0 };
  private statusConfig: GameConfig | null = null;
  /** Seconds of drawn time (blink phase). */
  private clock = 0;

  constructor(
    world: World,
    private readonly factory: MaterialFactory,
    private readonly effects: Effects,
    private readonly playerId: number,
  ) {
    const ground = new THREE.Mesh(buildGroundGeometry(world.map));
    factory.bind(ground, 'solid', { receiveShadow: true });
    const walls = new THREE.Mesh(buildWallGeometry(world.map));
    factory.bind(walls, 'solid', { castShadow: true, receiveShadow: true });
    ground.matrixAutoUpdate = walls.matrixAutoUpdate = false;
    this.root.add(ground, walls);

    for (const t of world.tanks) this.addTank(world, t);

    const capacity = world.projectiles.length;
    this.projectiles = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 0), undefined, capacity);
    this.projectiles.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.projectiles.frustumCulled = false;
    for (let i = 0; i < capacity; i++) this.projectiles.setColorAt(i, this.c.setRGB(1, 1, 1));
    this.projectiles.count = 0;
    factory.bind(this.projectiles, 'fx');
    this.root.add(this.projectiles, effects.mesh, effects.lines);
    this.drops = new DropsView(factory);
    this.root.add(this.drops.root);
    this.flags = new FlagsView(factory, this);
    this.root.add(this.flags.root);
  }

  /** Supply drop glow (light pillars, bright boxes): off on low. */
  setDropGlow(on: boolean): void {
    this.drops.glow = on;
  }

  private paletteFor(t: TankState, paint: PaintConfig | null): { key: string; pal: TankPalette } {
    const pal = tankPalette(paint, teamSide(t.team));
    return { key: paletteKey(pal), pal };
  }

  /** Paint by tank id, from the scoreboard rows (they carry it; snapshots don't). */
  private readonly paintIds: string[] = [];

  /** Called with every roster refresh; a changed paint is applied on the next frame. */
  setPaints(rows: readonly ScoreRow[]): void {
    for (const r of rows) this.paintIds[r.tankId] = r.paintId;
  }

  private paintOf(world: World, t: TankState): PaintConfig | null {
    const id = this.paintIds[t.id];
    return (id && world.config.paints[id]) || null;
  }

  private cached(key: string, build: () => THREE.BufferGeometry): THREE.BufferGeometry {
    let g = this.geoCache.get(key);
    if (!g) {
      g = build();
      this.geoCache.set(key, g);
    }
    return g;
  }

  private addTank(world: World, t: TankState): void {
    const group = new THREE.Group();
    group.rotation.order = 'YZX'; // yaw, then pitch (about local Z), then roll (about local X)
    const turretPivot = new THREE.Group();
    const blob = this.factory.bind(new THREE.Mesh(), 'blob');
    blob.renderOrder = -1;
    blob.visible = this.blobsVisible;
    const opts = { castShadow: true, receiveShadow: true, unique: true };
    const hull = this.factory.bind(new THREE.Mesh(), 'tank', opts);
    const turret = this.factory.bind(new THREE.Mesh(), 'tank', opts);
    turretPivot.add(turret);
    group.add(blob, hull, turretPivot);
    this.root.add(group);
    const v: TankView = {
      hullId: '', weaponId: '', paint: null, weaponLevel: 0, group, hull, turretPivot, turret, blob, barrelY: BARREL_Y, hitFlash: 0, recoil: 0,
      frost: 0, heat: 0, buff: 0, buffR: 0, buffG: 0, buffB: 0, pitch: 0, roll: 0, wasAlive: t.alive, wreck: 0, wreckMax: 1, tvx: 0, tvy: 0, tvz: 0, spin: 0, turretBaseY: 0, turretBaseX: 0,
    };
    this.tanks.set(t.id, v);
    this.applyLoadout(world, t, v);
  }

  /** (Re)builds the meshes when hull or turret changed (garage). Geometry is cached. */
  private applyLoadout(world: World, t: TankState, v: TankView): void {
    const paint = this.paintOf(world, t);
    if (v.paint !== paint) {
      // new paint: rebuild both meshes (vertex colors) and retint the pattern uniforms
      v.paint = paint;
      v.hullId = v.weaponId = '';
      this.factory.setPaint(v.hull, paint);
      this.factory.setPaint(v.turret, paint);
    }
    const { key, pal } = this.paletteFor(t, paint);
    if (v.hullId !== t.hullId) {
      v.hullId = t.hullId;
      const hull = world.config.hulls[t.hullId]!;
      v.hull.geometry = this.cached(`hull:${key}:${t.hullId}`, () => buildHullGeometry(pal, t.hullId, hull));
      v.turretPivot.position.y = v.turretBaseY = turretY(hull);
      v.turretPivot.position.x = v.turretBaseX = turretX(hull);
      v.barrelY = v.turretPivot.position.y + 0.25;
      let blob = this.blobCache.get(t.radius);
      if (!blob) {
        blob = buildBlobGeometry(t.radius);
        this.blobCache.set(t.radius, blob);
      }
      v.blob.geometry = blob;
    }
    if (v.weaponId !== t.weaponId || v.weaponLevel !== t.weaponLevel) {
      v.weaponId = t.weaponId;
      v.weaponLevel = t.weaponLevel;
      const w = world.config.weapons[t.weaponId]!;
      v.turret.geometry = this.cached(`turret:${key}:${t.weaponId}@${t.weaponLevel}`, () => buildTurretGeometry(pal, t.weaponId, w.muzzleLength, t.weaponLevel));
    }
  }

  /** Frees the view (leaving the battle / next round). The shared Effects meshes stay alive. */
  dispose(): void {
    this.root.removeFromParent();
    this.root.remove(this.effects.mesh, this.effects.lines);
    const geos = new Set<THREE.BufferGeometry>();
    this.root.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        this.factory.unbind(o);
        geos.add(o.geometry);
      }
    });
    this.geoCache.forEach((g) => geos.add(g));
    this.blobCache.forEach((g) => geos.add(g));
    geos.forEach((g) => g.dispose());
    this.projectiles.dispose();
    this.drops.disposeInstances();
    this.tanks.clear();
  }

  setBlobsVisible(visible: boolean): void {
    this.blobsVisible = visible;
    this.tanks.forEach((v) => (v.blob.visible = visible));
  }

  /** React to the events of the tick that just ran. Colours come from weapon data. */
  handleEvents(world: World): void {
    const fx = this.effects;
    for (let i = 0; i < world.eventCount; i++) {
      const e = world.events[i]!;
      const weapon = world.config.weapons[e.weaponId];
      const color = weapon?.color ?? 0xffffff;
      switch (e.type) {
        case EventType.Fire: {
          if (weapon && (weapon.fire === 'cone' || weapon.fire === 'beam')) break; // streams render continuously
          const v = this.tanks.get(e.sourceId);
          const y = e.z;
          const hot = lighten(color, 0.6);
          fx.glow(e.x, y, e.y, hot, 0.45, 0.09, 2);
          fx.burst(e.x, y, e.y, 6, 5, hot, 0.18, 0.18);
          fx.flash(e.x, y + 0.5, e.y, hot, 6, 90);
          if (v) v.recoil = 1;
          break;
        }
        case EventType.Pierce: {
          const v = this.tanks.get(e.sourceId);
          fx.tracer(e.x, e.z, e.y, e.x2, e.z2, e.y2, color, 0.22, 450);
          if (!this.hitBy(world, e.sourceId, e.weaponId)) this.wallHit(e.x2, e.z2, e.y2, color);
          if (e.sourceId === this.localMuzzleOf) break;
          fx.glow(e.x, e.z, e.y, lighten(color, 0.5), 0.6, 0.12, 2);
          fx.flash(e.x, e.z + 0.5, e.y, color, 12, 200);
          if (v) v.recoil = 1.4;
          break;
        }
        case EventType.Explode:
          if (e.value > 0) {
            // splash weapon: fireball + flat shockwave ring out to the blast radius
            fx.burst(e.x, e.z, e.y, 14 + Math.min(30, e.value * 4), 7 + e.value, color, 0.45, 0.22 + e.value * 0.03);
            fx.glow(e.x, e.z + 0.3, e.y, lighten(color, 0.4), 0.8 + e.value * 0.15, 0.25, 2.5);
            fx.ring(e.x, Math.max(0.15, e.z - 0.4), e.y, e.value, lighten(color, 0.3), 0.35, 0.22, 32);
            fx.flash(e.x, e.z + 0.6, e.y, mixHex(color, 0xff9a40, 0.5), 10 + e.value * 3, 160);
          } else if (e.tankId < 0) {
            this.wallHit(e.x, e.z, e.y, color);
          }
          break;
        case EventType.Hit: {
          const v = this.tanks.get(e.tankId);
          if (v) v.hitFlash = 1;
          // metal: bright fast sparks plus a few in the weapon colour
          fx.burst(e.x, e.z, e.y, 10, 9, lighten(color, 0.75), 0.3, 0.14);
          fx.burst(e.x, e.z, e.y, 6, 6, color, 0.4, 0.2);
          break;
        }
        case EventType.Bounce:
          fx.burst(e.x, e.z, e.y, 5, 5, lighten(color, 0.5), 0.22, 0.12);
          fx.glow(e.x, e.z, e.y, color, 0.35, 0.12, 1.5);
          break;
        case EventType.Kill: {
          fx.glow(e.x, e.z + 1.2, e.y, 0xffd27a, 1.6, 0.3, 2.5);
          fx.burst(e.x, e.z + 1.2, e.y, 48, 11, 0xff7a20, 0.9, 0.35);
          fx.burst(e.x, e.z + 1.2, e.y, 20, 6, 0x555555, 1.2, 0.45);
          fx.ring(e.x, e.z + 0.2, e.y, 6, 0xffb060, 0.4, 0.25, 36);
          fx.flash(e.x, e.z + 2.5, e.y, 0xff7a20, 25, 400);
          break;
        }
        case EventType.DropLand: {
          // dust where the box touched down
          fx.spray(e.x, e.z + 0.1, e.y, 0, 0, Math.PI * 2, 1.5, 300, 1 / 30, DUST_COLOR, 0.6, 0.18, 2, 1);
          break;
        }
        case EventType.DropPickup: {
          const t = dropTypeOf(world.config, e);
          const c = t?.color ?? 0xffffff;
          fx.burst(e.x, e.z + 0.6, e.y, t?.glow ? 36 : 14, t?.glow ? 8 : 5, lighten(c, 0.5), 0.5, 0.14);
          fx.glow(e.x, e.z + 0.6, e.y, c, t?.glow ? 1.4 : 0.7, 0.3, 2);
          break;
        }
        case EventType.Respawn: {
          const v = this.tanks.get(e.tankId);
          if (v) v.wreck = 0;
          fx.ring(e.x, e.z + 0.15, e.y, 3.5, RESPAWN_COLOR, 0.45, 0.18, 28);
          fx.glow(e.x, e.z + 1, e.y, RESPAWN_COLOR, 1.2, 0.35, 1.5);
          fx.spray(e.x, e.z + 0.2, e.y, 0, 0, Math.PI * 2, 1.5, 600, 1 / 30, RESPAWN_COLOR, 0.6, 0.14, 9, 0);
          fx.flash(e.x, e.z + 1.5, e.y, RESPAWN_COLOR, 8, 300);
          break;
        }
      }
    }
  }

  /** A Hit by this shooter / weapon in the same batch (hitscan end on a tank, not a wall). */
  private hitBy(world: World, sourceId: number, weaponId: string): boolean {
    for (let i = 0; i < world.eventCount; i++) {
      const e = world.events[i]!;
      if (e.type === EventType.Hit && e.sourceId === sourceId && e.weaponId === weaponId) return true;
    }
    return false;
  }

  /** Wall / ground impact: a dull dust puff and a few short sparks. */
  private wallHit(x: number, y: number, z: number, color: number): void {
    const fx = this.effects;
    fx.spray(x, y, z, 0, 0, Math.PI * 2, 1.2, 240, 1 / 30, DUST_COLOR, 0.5, 0.15, 1.5, 2);
    fx.burst(x, y, z, 5, 4, lighten(color, 0.4), 0.2, 0.1);
  }

  /** Interpolated scene update; `alpha` in [0,1) between the last two ticks. */
  sync(world: World, alpha: number, dt: number): void {
    const fx = this.effects;
    this.clock += dt;
    // Spawn protection: hull + turret blink (~8 Hz), no extra materials or draw calls.
    const blinkOn = (this.clock * PROTECT_BLINK_HZ) % 1 < 0.6;
    fx.beginLines();
    if (world.config !== this.statusConfig) {
      this.statusConfig = world.config;
      statusColors(world.config, this.status);
    }

    for (const t of world.tanks) {
      const v = this.tanks.get(t.id);
      if (!v) continue;
      if (!t.alive) {
        if (v.wasAlive) {
          v.hull.visible = v.turretPivot.visible = true;
          this.startWreck(v);
        }
        v.wasAlive = false;
        v.group.visible = v.wreck > 0;
        if (v.wreck > 0) this.updateWreck(v, dt);
        continue;
      }
      if (!v.wasAlive) this.endWreck(v);
      v.wasAlive = true;
      v.group.visible = true;
      const shown = t.protectMs <= 0 || blinkOn;
      v.hull.visible = shown;
      v.turretPivot.visible = shown;
      if (v.hullId !== t.hullId || v.weaponId !== t.weaponId || v.paint !== this.paintOf(world, t)) this.applyLoadout(world, t, v);

      const x = lerp(t.prevX, t.x, alpha);
      const z = lerp(t.prevY, t.y, alpha);
      const ty = lerp(t.prevZ, t.z, alpha);
      const hullA = lerpAngle(t.prevAngle, t.angle, alpha);
      const turretA = lerpAngle(t.prevTurretAngle, t.turretAngle, alpha);
      v.group.position.set(x, ty, z);
      v.group.rotation.y = -hullA;
      // Hull pitch / roll (terrain tilt + suspension sway) come from the sim; only interpolated here.
      v.pitch = lerp(t.prevPitch, t.tiltPitch + t.swayPitch, alpha);
      v.roll = lerp(t.prevRoll, t.tiltRoll + t.swayRoll, alpha);
      v.group.rotation.z = v.pitch;
      v.group.rotation.x = v.roll;
      v.turretPivot.rotation.y = -turretA;

      v.recoil = Math.max(0, v.recoil - dt * 5);
      const kick = Math.min(1, v.recoil) * v.recoil;
      v.turret.position.x = -0.35 * kick;
      v.hitFlash = Math.max(0, v.hitFlash - dt * 6);
      const s = 1 + 0.06 * v.hitFlash;
      v.group.scale.set(s, 1 + 0.03 * v.hitFlash, s);

      const w = tankWeapon(world, t);
      const charge = t.chargeMs > 0 && w.chargeMs ? 1 - t.chargeMs / w.chargeMs : 0;
      this.updateTint(world, t, v, dt, charge, w.color);
      const smoke = smokeRate(t.hp / t.maxHp);
      if (smoke > 0) fx.spray(x, ty + 1.1, z, 0, 0, Math.PI * 2, 0.6, smoke, dt, SMOKE_COLOR, 1.1, 0.13, 2.5, 2.2);
      const aim = hullA + turretA;
      const dx = Math.cos(aim);
      const dz = Math.sin(aim);
      const mx = x + Math.cos(hullA) * v.turretBaseX + dx * w.muzzleLength;
      const mz = z + Math.sin(hullA) * v.turretBaseX + dz * w.muzzleLength;
      const by = v.barrelY + ty;

      if (t.firing && w.fire === 'cone') {
        const reach = w.range;
        const speed = reach / 0.45;
        const spread = (w.coneAngle ?? 0.5) * 0.9;
        // hot streams (burn onHit) rise, cold ones sink; a lighter core in the weapon colour
        const lift = burns(w) ? 3 : -1.5;
        fx.spray(mx, by, mz, dx, dz, spread, speed, 140, dt, w.color, 0.45, 0.2, lift, 2.5);
        fx.spray(mx, by, mz, dx, dz, spread * 0.5, speed * 0.9, 50, dt, lighten(w.color, 0.55), 0.3, 0.15, lift * 0.7, 2);
      } else if (t.firing && w.fire === 'beam') {
        const target = t.beamTargetId >= 0;
        let ex = t.beamEndX;
        let ez = t.beamEndY;
        const tv = target ? this.tanks.get(t.beamTargetId) : undefined;
        if (target) {
          // track the interpolated target position
          if (tv) {
            ex = tv.group.position.x;
            ez = tv.group.position.z;
          }
        }
        if (target) {
          const ally = world.tanks.some((k) => k.id === t.beamTargetId && k.team === t.team);
          // heal: weapon colour flowing target -> shooter; drain: reddened, shooter -> target
          const color = ally ? w.color : mixHex(w.color, 0xff3a30, 0.65);
          const pulse = 0.16 + 0.05 * Math.sin(performance.now() * 0.03);
          const ey = (tv ? tv.group.position.y : ty) + 1.1;
          fx.beam(mx, by, mz, ex, ey, ez, color, pulse);
          const life = Math.min(0.6, 0.15 + Math.hypot(ex - mx, ez - mz) / 25);
          if (ally) fx.stream(ex, ey, ez, mx, by, mz, 45, dt, lighten(color, 0.3), life, 0.13);
          else fx.stream(mx, by, mz, ex, ey, ez, 45, dt, lighten(color, 0.2), life, 0.13);
          fx.spray(ex, ey + 0.1, ez, -dx, -dz, Math.PI * 2, 2, 25, dt, color, 0.35, 0.14, 1, 0);
        } else {
          // searching: a flickering glow at the muzzle, no beam until something is locked
          const pulse = 0.5 + 0.5 * Math.sin(performance.now() * 0.02);
          const stub = 0.25 + 0.2 * pulse;
          fx.beam(mx - dx * 0.1, by, mz - dz * 0.1, mx + dx * stub, by, mz + dz * stub, w.color, 0.12 + 0.08 * pulse);
          fx.spray(mx, by, mz, dx, dz, Math.PI * 2, 1.2, 50, dt, w.color, 0.3, 0.1, 0, 0);
        }
      }

      if (t.chargeMs > 0) {
        // charging: particles converge into the muzzle
        fx.spray(mx, by, mz, -dx, -dz, Math.PI * 2, 3, 70, dt, w.color, 0.25, 0.12, 0, 0);
      }
      if (t.burnDps > 0) {
        // tongues of flame licking up from the hull: outer colour plus a hot core
        const rate = 20 + t.burnDps * 4;
        fx.spray(x, ty + 1.0, z, 0, 0, Math.PI * 2, 1.3, rate, dt, this.status.burn, 0.5, 0.18, 6, 1);
        fx.spray(x, ty + 0.9, z, 0, 0, Math.PI * 2, 0.8, rate * 0.4, dt, lighten(this.status.burn, 0.6), 0.3, 0.12, 7, 0.6);
      }
      if (t.slowMs > 0) {
        fx.spray(x, ty + 1.0, z, 0, 0, Math.PI * 2, 1.2, 20, dt, lighten(this.status.slow, 0.4), 0.6, 0.16, -1, 1);
      }
    }

    let n = 0;
    const pool = world.projectiles;
    for (let i = 0; i < pool.length; i++) {
      const p = pool[i]!;
      if (!p.active) continue;
      const w = world.config.weapons[p.weaponId];
      const r = (w?.projectileRadius ?? 0.25) * 1.2;
      this.v.set(lerp(p.prevX, p.x, alpha), lerp(p.prevZ, p.z, alpha), lerp(p.prevY, p.y, alpha));
      // bouncing shells leave a glowing trail
      if (w && (w.bounces ?? 0) > 0) fx.spray(this.v.x, this.v.y, this.v.z, 0, 0, Math.PI * 2, 0.3, 90, dt, w.color, 0.3, r * 0.6, 0, 0);
      // Fast shells are drawn as tracers: the ball stretched back along the flight
      // (the length a shell covers in ~12 ms), so a 500 m/s shot is visible at all.
      const len = (w?.projectileSpeed ?? 0) * TRACER_SECONDS;
      const h = Math.hypot(p.vx, p.vy);
      if (len > r * 2 && h > 1e-6) {
        this.dir.set(p.vx / h, p.slope, p.vy / h).normalize();
        this.q.setFromUnitVectors(X_AXIS, this.dir);
        this.v.addScaledVector(this.dir, r - len / 2); // head stays at the shell
        this.scl.set(len / 2, r * 0.8, r * 0.8);
        this.m.compose(this.v, this.q, this.scl);
      } else {
        this.m.makeScale(r, r, r);
        this.m.setPosition(this.v);
      }
      this.projectiles.setMatrixAt(n, this.m);
      this.c.setHex(w?.color ?? 0xffffff);
      this.projectiles.setColorAt(n, this.c);
      n++;
    }
    this.projectiles.count = n;
    this.drops.sync(world, dt);
    this.flags.sync(world, dt, world.config.ctf.pickupRadius);
    if (n > 0) {
      this.projectiles.instanceMatrix.needsUpdate = true;
      if (this.projectiles.instanceColor) this.projectiles.instanceColor.needsUpdate = true;
    }
  }

  /**
   * Frost turns the tank icy blue while slowed; fire scorches it black with a
   * dull ember glow that fades with the afterburn. Smoothed so it builds up
   * under the stream and wears off gradually.
   */
  private readonly glowRgb = { r: 0, g: 0, b: 0 };

  private updateTint(world: World, t: TankState, v: TankView, dt: number, charge: number, chargeColor: number): void {
    const frostTarget = t.slowMs > 0 ? 1 : 0;
    const heatTarget = Math.min(1, t.burnDps / 15);
    v.frost += (frostTarget - v.frost) * Math.min(1, dt * (frostTarget > v.frost ? 5 : 1.5));
    v.heat += (heatTarget - v.heat) * Math.min(1, dt * (heatTarget > v.heat ? 4 : 0.8));
    if (v.frost < 0.002) v.frost = 0;
    if (v.heat < 0.002) v.heat = 0;

    const f = v.frost;
    const h = v.heat;
    // multiplier on the vertex colours: frost -> pale blue, heat -> soot
    const r = (1 - 0.45 * f) * (1 - 0.88 * h);
    const g = (1 - 0.15 * f) * (1 - 0.89 * h);
    const b = (1 + 0.35 * f) * (1 - 0.9 * h);
    const flicker = 0.75 + 0.25 * Math.sin(performance.now() * 0.013 + t.id * 1.7);
    let er = 0.02 * f + 0.08 * h * flicker;
    let eg = 0.08 * f + 0.015 * h * flicker;
    let eb = 0.22 * f;
    // buffs (stage 12c): a soft pulsing glow in the buff color, seen by everyone
    const buffs = buffGlow(world.config, t, this.glowRgb);
    if (buffs > 0) {
      v.buffR = this.glowRgb.r;
      v.buffG = this.glowRgb.g;
      v.buffB = this.glowRgb.b;
    }
    const buffTarget = buffs > 0 ? 1 : 0;
    v.buff += (buffTarget - v.buff) * Math.min(1, dt * (buffTarget > v.buff ? 6 : 3));
    if (v.buff < 0.002) v.buff = 0;
    if (v.buff > 0) {
      const kb = v.buff * (0.22 + 0.13 * Math.sin(performance.now() * 0.006 + t.id * 2.3));
      er += v.buffR * kb;
      eg += v.buffG * kb;
      eb += v.buffB * kb;
    }
    tint(v.hull, r, g, b, er, eg, eb);
    tint(v.turret, r, g, b, er, eg, eb);
    if (charge > 0) {
      // charging: the barrel glows up in the weapon colour
      const m = v.turret.material as Tintable;
      const k = 0.15 + 0.5 * charge * charge;
      this.c.setHex(chargeColor);
      m.emissive.setRGB(er + this.c.r * k, eg + this.c.g * k, eb + this.c.b * k);
    }
  }

  /** Death: the turret is blown off, the hull stays as a dark wreck for the preset's wreck time. */
  private startWreck(v: TankView): void {
    v.wreck = v.wreckMax = this.effects.wreckSec;
    v.tvy = 6.5 + Math.random() * 2.5;
    v.tvx = (Math.random() - 0.5) * 3;
    v.tvz = (Math.random() - 0.5) * 3;
    v.spin = (Math.random() - 0.5) * 12;
    v.recoil = v.hitFlash = v.frost = v.heat = v.buff = 0;
    v.turret.position.x = 0;
    v.group.scale.set(1, 1, 1);
  }

  private updateWreck(v: TankView, dt: number): void {
    v.wreck = Math.max(0, v.wreck - dt);
    const p = v.turretPivot;
    if (v.tvy !== 0 || p.position.y > 0.31) {
      v.tvy += TURRET_GRAVITY * dt;
      p.position.x += v.tvx * dt;
      p.position.y += v.tvy * dt;
      p.position.z += v.tvz * dt;
      p.rotation.x += v.spin * dt;
      p.rotation.z += v.spin * 0.6 * dt;
      if (p.position.y < 0.3 && v.tvy < 0) {
        // land and bounce once or twice
        p.position.y = 0.3;
        v.tvy = -v.tvy * 0.35;
        v.tvx *= 0.5;
        v.tvz *= 0.5;
        v.spin *= 0.4;
        if (v.tvy < 1.5) v.tvy = v.tvx = v.tvz = v.spin = 0;
      }
    }
    if (v.wreck < WRECK_SINK_SEC) v.group.position.y -= dt * 1.2;
    // charred, with embers dying out
    const k = v.wreck / v.wreckMax;
    const ember = k * k * (0.75 + 0.25 * Math.sin(performance.now() * 0.02 + v.wreckMax));
    tint(v.hull, 0.14, 0.13, 0.12, 0.12 * ember, 0.03 * ember, 0);
    tint(v.turret, 0.14, 0.13, 0.12, 0.12 * ember, 0.03 * ember, 0);
    const g = v.group.position;
    this.effects.spray(g.x, g.y + 1, g.z, 0, 0, Math.PI * 2, 0.5, 3 + 10 * k, dt, WRECK_SMOKE_COLOR, 1.3, 0.16, 2.5, 2.4);
  }

  /** Respawned: the turret goes back on its hull. */
  private endWreck(v: TankView): void {
    v.wreck = 0;
    v.tvx = v.tvy = v.tvz = v.spin = 0;
    v.turretPivot.position.set(v.turretBaseX, v.turretBaseY, 0);
    v.turretPivot.rotation.x = v.turretPivot.rotation.z = 0;
  }


  /** Interpolated ground point of a drawn (alive) tank after sync(), or null. Do not modify. */
  tankAnchor(id: number): Readonly<THREE.Vector3> | null {
    const v = this.tanks.get(id);
    return v && v.group.visible ? v.group.position : null;
  }

  private readonly pose = { x: 0, y: 0, z: 0, aim: 0 };

  /** Interpolated pose (reused object — copy if you need to keep it). y = height. */
  tankPose(t: TankState, alpha: number): Readonly<{ x: number; y: number; z: number; aim: number }> {
    this.pose.x = lerp(t.prevX, t.x, alpha);
    this.pose.y = lerp(t.prevZ, t.z, alpha);
    this.pose.z = lerp(t.prevY, t.y, alpha);
    this.pose.aim = lerpAngle(t.prevAngle + t.prevTurretAngle, t.angle + t.turretAngle, alpha);
    return this.pose;
  }
}
