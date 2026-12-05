import * as THREE from 'three';
import { FX_BUDGET, fxCount, SlotPool, type FxLevel } from '@tanks/shared';
import type { MaterialFactory } from './MaterialFactory';

const MAX_SPARKS = 768;
const MAX_LINES = 32;
const GRAVITY = -14;

/**
 * Pooled particles in a single InstancedMesh (1 draw call), line effects
 * (beams, pierce tracers) in another, plus a fixed point-light pool for ultra.
 * No allocations per frame.
 */
export class Effects {
  readonly mesh: THREE.InstancedMesh;
  readonly lines: THREE.InstancedMesh;

  private px = new Float32Array(MAX_SPARKS);
  private py = new Float32Array(MAX_SPARKS);
  private pz = new Float32Array(MAX_SPARKS);
  private vx = new Float32Array(MAX_SPARKS);
  private vy = new Float32Array(MAX_SPARKS);
  private vz = new Float32Array(MAX_SPARKS);
  private grav = new Float32Array(MAX_SPARKS);
  private growth = new Float32Array(MAX_SPARKS);
  private life = new Float32Array(MAX_SPARKS);
  private maxLife = new Float32Array(MAX_SPARKS);
  private size = new Float32Array(MAX_SPARKS);
  private readonly pool = new SlotPool(MAX_SPARKS);
  /** Particle count / rate multiplier of the current preset (FX_BUDGET). */
  scale = 1;
  wreckSec = FX_BUDGET.high.wreckSec;

  // persistent line effects (pierce tracers); per-frame beams are queued separately
  private tracerA = new Float32Array(MAX_LINES * 3);
  private tracerB = new Float32Array(MAX_LINES * 3);
  private tracerLife = new Float32Array(MAX_LINES);
  private tracerMax = new Float32Array(MAX_LINES);
  private tracerWidth = new Float32Array(MAX_LINES);
  private tracerColor = new Uint32Array(MAX_LINES);
  private tracerCursor = 0;
  private lineCount = 0;

  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private v = new THREE.Vector3();
  private s = new THREE.Vector3();
  private c = new THREE.Color();

  private lights: THREE.PointLight[] = [];
  private lightLife: number[] = [];
  private lightMax: number[] = [];
  private lightPeak: number[] = [];
  private lightCursor = 0;

  constructor(factory: MaterialFactory) {
    this.mesh = new THREE.InstancedMesh(new THREE.OctahedronGeometry(1, 0), undefined, MAX_SPARKS);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    factory.bind(this.mesh, 'fx');
    for (let i = 0; i < MAX_SPARKS; i++) this.mesh.setColorAt(i, this.c.setRGB(1, 1, 1));
    // instances die out of order: keep all slots live and scale dead ones to zero
    this.m.makeScale(0, 0, 0);
    for (let i = 0; i < MAX_SPARKS; i++) this.mesh.setMatrixAt(i, this.m);

    // unit box along +X from 0 to 1
    const lineGeo = new THREE.BoxGeometry(1, 1, 1);
    lineGeo.translate(0.5, 0, 0);
    this.lines = new THREE.InstancedMesh(lineGeo, undefined, MAX_LINES);
    this.lines.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.lines.frustumCulled = false;
    factory.bind(this.lines, 'fx');
    for (let i = 0; i < MAX_LINES; i++) this.lines.setColorAt(i, this.c.setRGB(1, 1, 1));
    this.lines.count = 0;
  }

  /** Effect budget of a quality preset (low = fewest particles). */
  setLevel(level: FxLevel): void {
    this.scale = FX_BUDGET[level].scale;
    this.wreckSec = FX_BUDGET[level].wreckSec;
  }

  /** Called by RenderContext when the preset's light pool is (re)created. */
  setLightPool(lights: THREE.PointLight[]): void {
    this.lights = lights;
    this.lightLife = lights.map(() => 0);
    this.lightMax = lights.map(() => 1);
    this.lightPeak = lights.map(() => 0);
    this.lightCursor = 0;
  }

  private emit(
    x: number, y: number, z: number,
    vx: number, vy: number, vz: number,
    color: THREE.Color, life: number, size: number, gravity: number, growth: number,
  ): void {
    const i = this.pool.acquire();
    this.px[i] = x;
    this.py[i] = y;
    this.pz[i] = z;
    this.vx[i] = vx;
    this.vy[i] = vy;
    this.vz[i] = vz;
    this.grav[i] = gravity;
    this.growth[i] = growth;
    this.maxLife[i] = this.life[i] = life;
    this.size[i] = size;
    this.mesh.setColorAt(i, color);
  }

  /** Radial burst (explosions, hits). */
  burst(x: number, y: number, z: number, count: number, speed: number, color: number, life: number, size: number): void {
    this.c.setHex(color);
    count = fxCount(count, this.scale, Math.random());
    for (let n = 0; n < count; n++) {
      const theta = Math.random() * Math.PI * 2;
      const up = Math.random() * 0.9 + 0.1;
      const s = speed * (0.4 + Math.random() * 0.6);
      const horiz = Math.sqrt(1 - up * up);
      this.emit(
        x, y, z,
        Math.cos(theta) * horiz * s, up * s, Math.sin(theta) * horiz * s,
        this.c, life * (0.6 + Math.random() * 0.4), size * (0.6 + Math.random() * 0.6), GRAVITY, 0,
      );
    }
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  /**
   * Directional stream (flame, frost, charge glow). `rate` is particles
   * per second, so the look does not depend on frame rate.
   */
  spray(
    x: number, y: number, z: number, dirX: number, dirZ: number, spread: number, speed: number,
    rate: number, dt: number, color: number, life: number, size: number, gravity: number, growth: number,
  ): void {
    const count = Math.floor(rate * this.scale * dt + Math.random());
    if (count <= 0) return;
    this.c.setHex(color);
    for (let n = 0; n < count; n++) {
      const a = Math.atan2(dirZ, dirX) + (Math.random() - 0.5) * spread;
      const s = speed * (0.7 + Math.random() * 0.5);
      this.c.offsetHSL(0, 0, (Math.random() - 0.5) * 0.06);
      this.emit(
        x, y, z,
        Math.cos(a) * s, (Math.random() - 0.3) * speed * 0.15, Math.sin(a) * s,
        this.c, life * (0.7 + Math.random() * 0.5), size * (0.7 + Math.random() * 0.6), gravity, growth,
      );
    }
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  /** Flat shockwave: particles racing outward on a horizontal circle to `radius`. */
  ring(x: number, y: number, z: number, radius: number, color: number, life: number, size: number, base = 28): void {
    this.c.setHex(color);
    const count = fxCount(base, this.scale, Math.random());
    const speed = radius / life;
    const a0 = Math.random() * Math.PI * 2;
    for (let n = 0; n < count; n++) {
      const a = a0 + (n / count) * Math.PI * 2;
      const c = Math.cos(a);
      const s = Math.sin(a);
      this.emit(x + c * 0.3, y, z + s * 0.3, c * speed, 0, s * speed, this.c, life, size, 0, 0);
    }
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  /** One stationary glow that swells and fades (muzzle flash core, respawn). */
  glow(x: number, y: number, z: number, color: number, size: number, life: number, growth = 1.5): void {
    this.emit(x, y, z, 0, 0, 0, this.c.setHex(color), life, size, 0, growth);
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  /**
   * Particles flowing from a to b, arriving as they fade (heal / drain along a
   * beam). `rate` per second.
   */
  stream(
    ax: number, ay: number, az: number, bx: number, by: number, bz: number,
    rate: number, dt: number, color: number, life: number, size: number,
  ): void {
    const count = Math.floor(rate * this.scale * dt + Math.random());
    if (count <= 0) return;
    this.c.setHex(color);
    for (let n = 0; n < count; n++) {
      const l = life * (0.75 + Math.random() * 0.25);
      const j = 0.25;
      const ex = bx + (Math.random() - 0.5) * j;
      const ey = by + (Math.random() - 0.5) * j;
      const ez = bz + (Math.random() - 0.5) * j;
      // start a bit along the way so the line reads as continuous
      const f = Math.random() * 0.25;
      const sx = ax + (ex - ax) * f;
      const sy = ay + (ey - ay) * f;
      const sz = az + (ez - az) * f;
      const k = 1 / l;
      this.emit(sx, sy, sz, (ex - ax) * k, (ey - ay) * k, (ez - az) * k, this.c, l * (1 - f), size * (0.7 + Math.random() * 0.6), 0, 0.3);
    }
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  flash(x: number, y: number, z: number, color: number, intensity: number, ms: number): void {
    if (this.lights.length === 0) return;
    const i = this.lightCursor;
    this.lightCursor = (this.lightCursor + 1) % this.lights.length;
    const l = this.lights[i]!;
    l.position.set(x, y, z);
    l.color.setHex(color);
    l.intensity = intensity;
    this.lightLife[i] = this.lightMax[i] = ms / 1000;
    this.lightPeak[i] = intensity;
  }

  /** Fading straight line, e.g. a piercing hitscan shot. */
  tracer(ax: number, ay: number, az: number, bx: number, by: number, bz: number, color: number, width: number, ms: number): void {
    const i = this.tracerCursor;
    this.tracerCursor = (this.tracerCursor + 1) % (MAX_LINES / 2);
    this.tracerA.set([ax, ay, az], i * 3);
    this.tracerB.set([bx, by, bz], i * 3);
    this.tracerLife[i] = this.tracerMax[i] = ms / 1000;
    this.tracerWidth[i] = width;
    this.tracerColor[i] = color;
  }

  /** Call once per frame before `beam()` calls. */
  beginLines(): void {
    this.lineCount = 0;
  }

  /** A line visible for this frame only (continuous beams). */
  beam(ax: number, ay: number, az: number, bx: number, by: number, bz: number, color: number, width: number): void {
    if (this.lineCount >= MAX_LINES) return;
    this.setLine(this.lineCount++, ax, ay, az, bx, by, bz, color, width);
  }

  private setLine(i: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number, color: number, width: number): void {
    const dx = bx - ax, dy = by - ay, dz = bz - az;
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-4) {
      this.m.makeScale(0, 0, 0);
    } else {
      this.v.set(dx / len, dy / len, dz / len);
      this.q.setFromUnitVectors(this.s.set(1, 0, 0), this.v);
      this.s.set(len, width, width);
      this.m.compose(this.v.set(ax, ay, az), this.q, this.s);
    }
    this.lines.setMatrixAt(i, this.m);
    this.lines.setColorAt(i, this.c.setHex(color));
  }

  /** Drops every live effect (leaving a battle / next round). */
  clear(): void {
    this.m.makeScale(0, 0, 0);
    for (let i = 0; i < MAX_SPARKS; i++) {
      this.life[i] = 0;
      this.mesh.setMatrixAt(i, this.m);
    }
    this.pool.clear();
    this.mesh.instanceMatrix.needsUpdate = true;
    this.tracerLife.fill(0);
    this.lineCount = 0;
    this.lines.count = 0;
    for (let i = 0; i < this.lights.length; i++) {
      this.lightLife[i] = 0;
      this.lights[i]!.intensity = 0;
    }
  }

  update(dt: number): void {
    let any = false;
    for (let i = 0; i < MAX_SPARKS; i++) {
      if (this.life[i]! <= 0) continue;
      any = true;
      this.life[i]! -= dt;
      if (this.life[i]! <= 0) {
        this.pool.release(i);
        this.m.makeScale(0, 0, 0);
        this.mesh.setMatrixAt(i, this.m);
        continue;
      }
      this.vy[i]! += this.grav[i]! * dt;
      this.px[i]! += this.vx[i]! * dt;
      this.py[i] = Math.max(0.05, this.py[i]! + this.vy[i]! * dt);
      this.pz[i]! += this.vz[i]! * dt;
      const k = this.life[i]! / this.maxLife[i]!;
      // growth > 0: puffs expand as they fade (flame / frost clouds)
      const s = this.size[i]! * (this.growth[i]! > 0 ? 1 + this.growth[i]! * (1 - k) : k) * Math.min(1, k * 4);
      this.m.makeScale(s, s, s);
      this.m.setPosition(this.px[i]!, this.py[i]!, this.pz[i]!);
      this.mesh.setMatrixAt(i, this.m);
    }
    if (any) this.mesh.instanceMatrix.needsUpdate = true;

    // tracers after this frame's beams
    let n = this.lineCount;
    for (let i = 0; i < MAX_LINES / 2 && n < MAX_LINES; i++) {
      if (this.tracerLife[i]! <= 0) continue;
      this.tracerLife[i]! -= dt;
      if (this.tracerLife[i]! <= 0) continue;
      const k = this.tracerLife[i]! / this.tracerMax[i]!;
      const a = i * 3;
      this.setLine(
        n++,
        this.tracerA[a]!, this.tracerA[a + 1]!, this.tracerA[a + 2]!,
        this.tracerB[a]!, this.tracerB[a + 1]!, this.tracerB[a + 2]!,
        this.tracerColor[i]!, this.tracerWidth[i]! * k,
      );
    }
    this.lines.count = n;
    if (n > 0) {
      this.lines.instanceMatrix.needsUpdate = true;
      if (this.lines.instanceColor) this.lines.instanceColor.needsUpdate = true;
    }

    for (let i = 0; i < this.lights.length; i++) {
      if (this.lightLife[i]! <= 0) continue;
      this.lightLife[i]! -= dt;
      const k = Math.max(0, this.lightLife[i]! / this.lightMax[i]!);
      this.lights[i]!.intensity = this.lightPeak[i]! * k * k;
    }
  }
}
