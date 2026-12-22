import * as THREE from 'three';
import { groundHeight, lerp, pivotX, pivotY, SIGHT_POINTS, sightPoint, type BotBrain, type BotStateName, type BotSystem, type GridMap } from '@tanks/shared';
import type { MaterialFactory } from './MaterialFactory';

/** Enough for ~25 bots with full paths; extra segments are dropped. */
const MAX_SEGMENTS = 1280;
const SIGHT_CLEAR = 0x5aff8a;
const SIGHT_BLOCKED = 0xff4a3a;
/** The "just spotted" burst shows for this long after the bot (re)gains sight. */
const SPOTTED_MS = 600;
const Y = 0.35;

export const STATE_COLORS: Record<BotStateName, number> = {
  patrol: 0x9aa0a6,
  chase: 0xffd84a,
  attack: 0xff4a3a,
  retreat: 0x4aa8ff,
  support: 0x5aff8a,
};

/**
 * F3 overlay: bot paths, state markers, target lines, sight rays to the
 * target's hit box points (green = clear, red = blocked) and a burst over the
 * bot the moment it spots its target, in ONE LineSegments
 * (one draw call). Buffers are preallocated; when hidden nothing is updated,
 * so it costs nothing on low-end machines.
 */
export class BotDebugView {
  readonly lines: THREE.LineSegments;
  private readonly pos = new Float32Array(MAX_SEGMENTS * 6);
  private readonly col = new Float32Array(MAX_SEGMENTS * 6);
  private readonly posAttr: THREE.BufferAttribute;
  private readonly colAttr: THREE.BufferAttribute;
  private readonly c = new THREE.Color();
  private readonly sp = new Float32Array(3);
  private n = 0;

  constructor(factory: MaterialFactory) {
    const geo = new THREE.BufferGeometry();
    this.posAttr = new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage);
    this.colAttr = new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.posAttr);
    geo.setAttribute('color', this.colAttr);
    geo.setDrawRange(0, 0);
    this.lines = new THREE.LineSegments(geo);
    this.lines.frustumCulled = false;
    this.lines.renderOrder = 10;
    this.lines.visible = false;
    factory.bind(this.lines, 'debugLine');
  }

  get visible(): boolean {
    return this.lines.visible;
  }

  set visible(v: boolean) {
    this.lines.visible = v;
  }

  private seg(x1: number, z1: number, x2: number, z2: number, color: number, y1 = Y, y2 = Y): void {
    if (this.n >= MAX_SEGMENTS) return;
    const i = this.n * 6;
    const p = this.pos;
    p[i] = x1;
    p[i + 1] = y1;
    p[i + 2] = z1;
    p[i + 3] = x2;
    p[i + 4] = y2;
    p[i + 5] = z2;
    this.c.setHex(color);
    const c = this.col;
    c[i] = c[i + 3] = this.c.r;
    c[i + 1] = c[i + 4] = this.c.g;
    c[i + 2] = c[i + 5] = this.c.b;
    this.n++;
  }

  update(sys: BotSystem, alpha: number): void {
    if (!this.lines.visible) return;
    this.n = 0;
    for (let i = 0; i < sys.bots.length; i++) this.drawBot(sys.bots[i]!, alpha, sys.nav.map);
    this.lines.geometry.setDrawRange(0, this.n * 2);
    this.posAttr.needsUpdate = true;
    this.colAttr.needsUpdate = true;
  }

  private drawBot(b: BotBrain, alpha: number, map: GridMap): void {
    const t = b.tank;
    if (!t.alive) return;
    const x = lerp(t.prevX, t.x, alpha);
    const z = lerp(t.prevY, t.y, alpha);
    const ty = lerp(t.prevZ, t.z, alpha);
    const color = STATE_COLORS[b.state];

    // State marker: a diamond floating above the tank.
    const h = 3.6 + ty;
    const r = 0.7;
    this.seg(x - r, z, x, z - r, color, h, h);
    this.seg(x, z - r, x + r, z, color, h, h);
    this.seg(x + r, z, x, z + r, color, h, h);
    this.seg(x, z + r, x - r, z, color, h, h);
    this.seg(x, z, x, z, color, Y + ty, h - 0.4);

    // Remaining path.
    if (b.moveMode === 'path') {
      let px = x;
      let pz = z;
      let py = ty + Y;
      for (let k = b.pathIndex; k < b.pathLen; k++) {
        const wx = b.path[k * 2]!;
        const wz = b.path[k * 2 + 1]!;
        const wy = groundHeight(map, wx, wz) + Y;
        this.seg(px, pz, wx, wz, 0xffffff, py, wy);
        px = wx;
        pz = wz;
        py = wy;
      }
      // Goal cross.
      this.seg(px - 0.6, pz - 0.6, px + 0.6, pz + 0.6, 0xffffff, py, py);
      this.seg(px - 0.6, pz + 0.6, px + 0.6, pz - 0.6, 0xffffff, py, py);
    }

    // Sight rays from the muzzle to the target's hit box points (as judged on the last think).
    const tg = b.target;
    if (tg && tg.alive) {
      const ey = ty + t.muzzleHeight;
      for (let k = 0; k < SIGHT_POINTS; k++) {
        const p = sightPoint(tg, k, this.sp);
        this.seg(pivotX(t), pivotY(t), p[0]!, p[1]!, b.sightMask & (1 << k) ? SIGHT_CLEAR : SIGHT_BLOCKED, ey, p[2]!);
      }
    }
    // Just spotted: a starburst over the bot while the reaction delay runs.
    if (b.targetVisible && b.visibleMs < SPOTTED_MS) {
      const sy = h + 1.2;
      for (let k = 0; k < 4; k++) {
        const a = (k * Math.PI) / 4;
        const cx = Math.cos(a) * 1.1;
        const cz = Math.sin(a) * 1.1;
        this.seg(x - cx, z - cz, x + cx, z + cz, 0xffffff, sy, sy);
      }
    }

    // Line to whoever the turret tracks, or to where the target was last seen.
    const other = b.aimAt;
    if (other && other.alive) {
      const oy = lerp(other.prevZ, other.z, alpha);
      this.seg(x, z, lerp(other.prevX, other.x, alpha), lerp(other.prevY, other.y, alpha), color, ty + 1.6, oy + 1.6);
    } else if (b.target) {
      this.seg(x, z, b.lastSeenX, b.lastSeenY, color, ty + 1.6, groundHeight(map, b.lastSeenX, b.lastSeenY) + 0.2);
    }
  }
}
