import type * as THREE from 'three';

/** Meters per second; Shift = ×3. */
const SPEED = 14;
const FAST = 3;
/** Radians per mouse pixel. */
const LOOK = 0.0025;
const MIN_HEIGHT = 0.6;

/**
 * Fly camera for the map editor's 3D preview (stage 13b, `?view=free`): no
 * tank. WASD / arrows move along the view, Q / E down / up, Shift faster;
 * the mouse looks around while the pointer is locked (click the battle) or
 * while a button is held. Keys by `KeyboardEvent.code` (Ukrainian layout).
 * No allocations per frame.
 */
export class FreeCamera {
  /** Sim coordinates: x, y on the ground, z up (three.js: x, z, y). */
  x: number;
  y: number;
  z: number;
  /** Heading (sim radians, 0 = +x) and pitch (negative = looking down). */
  yaw: number;
  pitch = -0.5;
  private readonly keys = new Set<string>();
  private dragging = false;
  private readonly onKey: (e: KeyboardEvent) => void;
  private readonly onKeyUp: (e: KeyboardEvent) => void;
  private readonly onMove: (e: MouseEvent) => void;
  private readonly onButton: (e: MouseEvent) => void;
  private readonly onBlur: () => void;

  constructor(
    private readonly camera: THREE.PerspectiveCamera,
    private readonly canvas: HTMLElement,
    /** Map size, meters: the camera starts over a corner looking at the center. */
    width: number,
    height: number,
  ) {
    this.x = width * 0.15;
    this.y = height * 0.85;
    this.z = Math.max(width, height) * 0.35;
    this.yaw = Math.atan2(height / 2 - this.y, width / 2 - this.x);
    this.onKey = (e) => this.keys.add(e.code);
    this.onKeyUp = (e) => this.keys.delete(e.code);
    this.onBlur = () => this.keys.clear();
    this.onButton = (e) => {
      this.dragging = e.type === 'mousedown' && e.target === canvas;
    };
    this.onMove = (e) => {
      if (!this.dragging && document.pointerLockElement !== canvas) return;
      this.yaw += e.movementX * LOOK;
      this.pitch = Math.max(-1.5, Math.min(1.2, this.pitch - e.movementY * LOOK));
    };
    window.addEventListener('keydown', this.onKey);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
    window.addEventListener('mousedown', this.onButton);
    window.addEventListener('mouseup', this.onButton);
    window.addEventListener('mousemove', this.onMove);
  }

  /** `ground` = terrain height under the camera (it never goes below it). */
  update(dt: number, ground: (x: number, y: number) => number): void {
    const k = this.keys;
    const f = (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0);
    const s = (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0);
    const u = (k.has('KeyE') ? 1 : 0) - (k.has('KeyQ') ? 1 : 0);
    const v = SPEED * (k.has('ShiftLeft') || k.has('ShiftRight') ? FAST : 1) * dt;
    const cx = Math.cos(this.yaw);
    const cy = Math.sin(this.yaw);
    // Forward follows the view (flying down when looking down), strafe stays level.
    const cp = Math.cos(this.pitch);
    this.x += (cx * cp * f - cy * s) * v;
    this.y += (cy * cp * f + cx * s) * v;
    this.z += (Math.sin(this.pitch) * f + u) * v;
    const g = ground(this.x, this.y);
    if (Number.isFinite(g)) this.z = Math.max(this.z, g + MIN_HEIGHT);
    const cam = this.camera;
    cam.position.set(this.x, this.z, this.y);
    cam.lookAt(this.x + cx * cp, this.z + Math.sin(this.pitch), this.y + cy * cp);
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKey);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
    window.removeEventListener('mousedown', this.onButton);
    window.removeEventListener('mouseup', this.onButton);
    window.removeEventListener('mousemove', this.onMove);
  }
}
