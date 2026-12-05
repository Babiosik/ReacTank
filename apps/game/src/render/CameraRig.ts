import * as THREE from 'three';
import { CameraShake, lerpAngle } from '@tanks/shared';

/** Third-person chase camera that follows the turret direction. */
export class CameraRig {
  distance = 11;
  height = 6;
  lookAhead = 5;
  private yaw = 0;
  /** Current camera heading, sim radians (audio listener). */
  get heading(): number {
    return this.yaw;
  }
  private initialized = false;
  private pos = new THREE.Vector3();
  /** Smoothed position before shake. */
  private cur = new THREE.Vector3();
  /** Trauma-based shake (explosions nearby, hits on me); off via settings. */
  readonly shake = new CameraShake();
  private look = new THREE.Vector3();

  constructor(readonly camera: THREE.PerspectiveCamera) {}

  private y = 0;

  /** (x, z) = interpolated tank position, y = its height; aim = hull + turret angle (sim radians). */
  update(dt: number, x: number, y: number, z: number, aim: number): void {
    const first = !this.initialized;
    this.yaw = first ? aim : lerpAngle(this.yaw, aim, 1 - Math.exp(-dt * 7));
    // Height follows smoothly so ramps and drops don't jolt the view.
    this.y = first ? y : this.y + (y - this.y) * (1 - Math.exp(-dt * 6));
    this.initialized = true;
    const dx = Math.cos(this.yaw);
    const dz = Math.sin(this.yaw);
    this.pos.set(x - dx * this.distance, this.height + this.y, z - dz * this.distance);
    if (first) this.cur.copy(this.pos);
    else this.cur.lerp(this.pos, 1 - Math.exp(-dt * 12));
    this.camera.position.copy(this.cur);
    this.look.set(x + dx * this.lookAhead, 1.0 + this.y, z + dz * this.lookAhead);
    this.camera.lookAt(this.look);
    const sh = this.shake;
    sh.update(dt);
    if (sh.trauma > 0) {
      const p = this.camera.position;
      p.x += sh.offset(0);
      p.y += sh.offset(1) * 0.6;
      p.z += sh.offset(2);
      this.camera.rotateZ(sh.offset(1) * 0.06);
    }
  }

  snap(): void {
    this.initialized = false;
  }
}
