import * as THREE from 'three';
import {
  healTargetOf,
  hpColor,
  needsHealMarker,
  showAllyBar,
  showName,
  type AllyBarsMode,
  type ScoreRow,
  type TankState,
  type World,
} from '@tanks/shared';
import type { MaterialFactory } from './MaterialFactory';
import { BAR_H, BAR_W } from './overheadShaders';
import { NAME_ATLAS_H, NAME_ATLAS_W, type TextureStore } from './textures';
import type { WorldView } from './WorldView';

/** Atlas layout: 2 columns x 16 rows of 32 px = 32 name slots. */
const SLOT_W = NAME_ATLAS_W / 2;
const SLOT_H = 32;
const SLOTS = 2 * (NAME_ATLAS_H / SLOT_H);
/** Name height in meters at the reference distance. */
const NAME_H = 0.52;
/** Bar center above the hull's ground point. */
const LIFT = 1.15;

const ALLY_TINT = [0.72, 1, 0.76] as const;
const ENEMY_TINT = [1, 0.56, 0.5] as const;

interface Layer {
  mesh: THREE.InstancedMesh;
  pos: Float32Array;
  rect: Float32Array;
  size: Float32Array;
  color: Float32Array;
}

function attr(geo: THREE.BufferGeometry, name: string, arr: Float32Array, itemSize: number): void {
  geo.setAttribute(name, new THREE.InstancedBufferAttribute(arr, itemSize).setUsage(THREE.DynamicDrawUsage));
}

function touch(mesh: THREE.InstancedMesh, ...names: string[]): void {
  for (const n of names) (mesh.geometry.getAttribute(n) as THREE.InstancedBufferAttribute).needsUpdate = true;
}

/**
 * Overhead markers: ally HP bars (one instanced draw call, through walls) and
 * name labels (two instanced draw calls: allies through walls, enemies
 * depth-tested). Names come from a texture atlas redrawn only when the
 * roster changes. Per frame: only tanks inside the view frustum are written,
 * into preallocated typed arrays; nothing is allocated and no DOM is touched.
 */
export class Overhead {
  private readonly bars: THREE.InstancedMesh;
  private readonly barPos: Float32Array;
  private readonly barData: Float32Array;
  private readonly barColor: Float32Array;
  private readonly allyNames: Layer;
  private readonly enemyNames: Layer;
  /** Label slot per tank id (-1: no label yet). */
  private readonly slotOf = new Map<number, number>();
  /** Atlas rect (u0, v0, u1, v1) and quad size (w, h) per slot. */
  private readonly slotRect = new Float32Array(SLOTS * 4);
  private readonly slotSize = new Float32Array(SLOTS * 2);
  private readonly labels = new Map<number, string>();
  private readonly fullNames = new Map<number, string>();
  private readonly frustum = new THREE.Frustum();
  private readonly pm = new THREE.Matrix4();
  private readonly sphere = new THREE.Sphere(new THREE.Vector3(), 2.5);
  private readonly col = { r: 0, g: 0, b: 0 };
  private time = 0;

  constructor(
    world: World,
    private readonly factory: MaterialFactory,
    private readonly textures: TextureStore,
    private readonly view: WorldView,
    parent: THREE.Object3D,
  ) {
    const cap = Math.max(1, world.tanks.length);
    const geo = new THREE.PlaneGeometry(BAR_W, BAR_H);
    attr(geo, 'aPos', (this.barPos = new Float32Array(cap * 3)), 3);
    attr(geo, 'aData', (this.barData = new Float32Array(cap * 4)), 4);
    attr(geo, 'aColor', (this.barColor = new Float32Array(cap * 3)), 3);
    this.bars = this.mesh(geo, cap, 'overheadBar', 12);
    this.allyNames = this.layer(cap, 'overheadName', 13);
    this.enemyNames = this.layer(cap, 'overheadNameHidden', 11);
    parent.add(this.bars, this.allyNames.mesh, this.enemyNames.mesh);
  }

  private mesh(geo: THREE.BufferGeometry, cap: number, key: 'overheadBar' | 'overheadName' | 'overheadNameHidden', order: number): THREE.InstancedMesh {
    const m = new THREE.InstancedMesh(geo, undefined, cap);
    this.factory.bind(m, key);
    m.frustumCulled = false;
    m.renderOrder = order;
    m.count = 0;
    return m;
  }

  private layer(cap: number, key: 'overheadName' | 'overheadNameHidden', order: number): Layer {
    const geo = new THREE.PlaneGeometry(1, 1).translate(0, 0.5, 0);
    const l = { pos: new Float32Array(cap * 3), rect: new Float32Array(cap * 4), size: new Float32Array(cap * 2), color: new Float32Array(cap * 3) };
    attr(geo, 'aPos', l.pos, 3);
    attr(geo, 'aRect', l.rect, 4);
    attr(geo, 'aSize', l.size, 2);
    attr(geo, 'aColor', l.color, 3);
    return { ...l, mesh: this.mesh(geo, cap, key, order) };
  }

  /** Full display name (kill feed); '' when unknown. */
  nameOf(tankId: number): string {
    return this.fullNames.get(tankId) ?? '';
  }

  /**
   * Roster from the scoreboard (called at UI rates). The atlas is redrawn
   * only when someone joined, left or got renamed.
   */
  setRoster(rows: readonly ScoreRow[]): void {
    let same = rows.length === this.labels.size;
    for (const r of rows) {
      if (!same) break;
      if (this.labels.get(r.tankId) !== (r.bot ? 'Бот' : r.name) || this.fullNames.get(r.tankId) !== r.name) same = false;
    }
    if (same) return;
    this.labels.clear();
    this.fullNames.clear();
    this.slotOf.clear();
    const { canvas, texture } = this.textures.nameAtlas();
    const ctx = canvas.getContext('2d')!;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.font = 'bold 22px system-ui, "Segoe UI", sans-serif';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 5;
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.85)';
    ctx.fillStyle = '#ffffff';
    let slot = 0;
    for (const r of rows) {
      const label = r.bot ? 'Бот' : r.name;
      this.labels.set(r.tankId, label);
      this.fullNames.set(r.tankId, r.name);
      if (slot >= SLOTS) continue;
      const x0 = (slot % 2) * SLOT_W;
      const y0 = Math.floor(slot / 2) * SLOT_H;
      const w = Math.min(SLOT_W, Math.ceil(ctx.measureText(label).width) + 10);
      ctx.strokeText(label, x0 + 5, y0 + SLOT_H / 2, SLOT_W - 10);
      ctx.fillText(label, x0 + 5, y0 + SLOT_H / 2, SLOT_W - 10);
      // CanvasTexture is flipped: canvas row y maps to v = 1 - y / H
      this.slotRect.set([x0 / NAME_ATLAS_W, 1 - (y0 + SLOT_H) / NAME_ATLAS_H, (x0 + w) / NAME_ATLAS_W, 1 - y0 / NAME_ATLAS_H], slot * 4);
      this.slotSize[slot * 2] = (NAME_H * w) / SLOT_H;
      this.slotSize[slot * 2 + 1] = NAME_H;
      this.slotOf.set(r.tankId, slot++);
    }
    texture.needsUpdate = true;
  }

  /** Per frame, after WorldView.sync (anchors are the interpolated tank poses). */
  update(world: World, viewer: TankState, camera: THREE.Camera, mode: AllyBarsMode, focusX: number, focusZ: number, dt: number, enemyNames = true): void {
    this.time += dt;
    const mat = this.bars.material as THREE.ShaderMaterial;
    if (mat.uniforms?.uTime) mat.uniforms.uTime.value = this.time;
    this.pm.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.pm);
    const weapon = world.config.weapons[viewer.weaponId]!;
    const healing = healTargetOf(viewer, weapon, world.tanks);
    let nb = 0;
    let na = 0;
    let ne = 0;
    for (const t of world.tanks) {
      if (!t.alive || t.id === viewer.id) continue;
      const p = this.view.tankAnchor(t.id);
      if (!p) continue;
      const y = p.y + t.bodyHeight + LIFT;
      this.sphere.center.set(p.x, y, p.z);
      if (!this.frustum.intersectsSphere(this.sphere)) continue;
      const ally = t.team === viewer.team;
      if (showAllyBar(t, viewer, mode)) {
        const frac = t.hp / t.maxHp;
        hpColor(frac, this.col);
        this.barPos[nb * 3] = p.x;
        this.barPos[nb * 3 + 1] = y;
        this.barPos[nb * 3 + 2] = p.z;
        const d = nb * 4;
        this.barData[d] = frac;
        this.barData[d + 1] = t.slowMs > 0 ? 1 : 0;
        this.barData[d + 2] = t.burnDps > 0 ? 1 : 0;
        this.barData[d + 3] = t.id === healing ? 2 : needsHealMarker(t, viewer, weapon) ? 1 : 0;
        this.barColor[nb * 3] = this.col.r;
        this.barColor[nb * 3 + 1] = this.col.g;
        this.barColor[nb * 3 + 2] = this.col.b;
        nb++;
      }
      const slot = this.slotOf.get(t.id);
      const dx = p.x - focusX;
      const dz = p.z - focusZ;
      if (slot === undefined || (!ally && !enemyNames) || !showName(t, viewer, dx * dx + dz * dz)) continue;
      const l = ally ? this.allyNames : this.enemyNames;
      const i = ally ? na++ : ne++;
      const tint = ally ? ALLY_TINT : ENEMY_TINT;
      // names sit right above the bar (or where it would be)
      l.pos[i * 3] = p.x;
      l.pos[i * 3 + 1] = y;
      l.pos[i * 3 + 2] = p.z;
      for (let k = 0; k < 4; k++) l.rect[i * 4 + k] = this.slotRect[slot * 4 + k]!;
      l.size[i * 2] = this.slotSize[slot * 2]!;
      l.size[i * 2 + 1] = this.slotSize[slot * 2 + 1]!;
      l.color[i * 3] = tint[0];
      l.color[i * 3 + 1] = tint[1];
      l.color[i * 3 + 2] = tint[2];
    }
    this.bars.count = nb;
    if (nb) touch(this.bars, 'aPos', 'aData', 'aColor');
    this.allyNames.mesh.count = na;
    if (na) touch(this.allyNames.mesh, 'aPos', 'aRect', 'aSize', 'aColor');
    this.enemyNames.mesh.count = ne;
    if (ne) touch(this.enemyNames.mesh, 'aPos', 'aRect', 'aSize', 'aColor');
  }

  dispose(): void {
    for (const m of [this.bars, this.allyNames.mesh, this.enemyNames.mesh]) {
      m.removeFromParent();
      this.factory.unbind(m);
      m.geometry.dispose();
    }
  }
}
