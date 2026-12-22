import * as THREE from 'three';
import {
  FlagPhase,
  POINT_LETTERS,
  healTargetOf,
  needsHealMarker,
  rankDef,
  rankIconPaths,
  showAllyBar,
  type GameConfig,
  showName,
  teamRgb,
  type AllyBarsMode,
  type ScoreRow,
  type TankState,
  type World,
  tankWeapon,
} from '@tanks/shared';
import type { MaterialFactory } from './MaterialFactory';
import { BAR_H, BAR_W } from './overheadShaders';
import { NAME_ATLAS_H, NAME_ATLAS_W, type TextureStore } from './textures';
import type { WorldView } from './WorldView';

/** Atlas layout: 2 columns x 24 rows of 32 px: 32 name slots, then quick chat phrase bubbles. */
const SLOT_W = NAME_ATLAS_W / 2;
const SLOT_H = 32;
const SLOTS = 2 * (NAME_ATLAS_H / SLOT_H);
const NAME_SLOTS = 32;
/** Last atlas slot: the capture the flag marker (a flag glyph, tinted with the flag's team color). */
const FLAG_SLOT = SLOTS - 1;
/**
 * Control point letters (stage 16b): 32 px glyphs packed 16 to a slot in the
 * two atlas slots before the flag marker, addressed as virtual slots
 * LETTER_SLOT0 + letter index (their own rect / size entries).
 */
const LETTER_SLOT0 = SLOTS;
const LETTER_PX = 32;
const LETTERS_PER_SLOT = Math.floor(SLOT_W / LETTER_PX);
const LETTER_ATLAS_SLOTS = Math.ceil(POINT_LETTERS.length / LETTERS_PER_SLOT);
/** Letter height above the point's ground, meters. */
const LETTER_LIFT = 4.4;
/** Flag marker height above a carrier's name / above a dropped flag, meters. */
const FLAG_LIFT = 1.5;
const DROPPED_FLAG_LIFT = 4.2;
/** A quick chat bubble stays this long over its author. */
export const BUBBLE_SEC = 3;
/** Bubble height above the name, meters. */
const BUBBLE_LIFT = 0.7;
/** Tank ids are small (seats); bubble timers are indexed by id. */
const MAX_TANK_ID = 256;
/** Rank insignia size inside a name slot, px. */
const ICON_PX = 24;
/** Name height in meters at the reference distance. */
const NAME_H = 0.52;
/** Bar center above the hull's ground point. */
const LIFT = 1.15;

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
  private readonly slotRect = new Float32Array((SLOTS + POINT_LETTERS.length) * 4);
  private readonly slotSize = new Float32Array((SLOTS + POINT_LETTERS.length) * 2);
  private readonly labels = new Map<number, string>();
  private readonly fullNames = new Map<number, string>();
  private readonly ranks = new Map<number, number>();
  private readonly frustum = new THREE.Frustum();
  private readonly pm = new THREE.Matrix4();
  private readonly sphere = new THREE.Sphere(new THREE.Vector3(), 2.5);
  private readonly col = { r: 0, g: 0, b: 0 };
  private time = 0;
  /** Quick chat: seconds left and phrase index per tank id. */
  private readonly bubbleLeft = new Float32Array(MAX_TANK_ID);
  private readonly bubblePhrase = new Int8Array(MAX_TANK_ID);
  private phraseKey = '';
  private phraseCount = 0;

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
    // allies' names + one quick chat bubble per tank, same draw call
    this.allyNames = this.layer(cap * 2 + 2 + POINT_LETTERS.length, 'overheadName', 13);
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

  /** Progression rank of a tank's driver (kill feed); 0 = none. */
  rankOf(tankId: number): number {
    return this.ranks.get(tankId) ?? 0;
  }

  /** Shows a quick chat bubble (phrase index) over a tank for BUBBLE_SEC. */
  showBubble(tankId: number, phrase: number): void {
    if (tankId < 0 || tankId >= MAX_TANK_ID || phrase < 0 || phrase >= this.phraseCount) return;
    this.bubbleLeft[tankId] = BUBBLE_SEC;
    this.bubblePhrase[tankId] = phrase;
  }

  /**
   * Roster from the scoreboard (called at UI rates). The atlas is redrawn
   * only when someone joined, left or got renamed, or the phrases changed.
   */
  setRoster(rows: readonly ScoreRow[], config: GameConfig): void {
    const phrases = config.quickChat.phrases;
    let key = '';
    for (const p of phrases) key += `${p.text}
`;
    let same = rows.length === this.labels.size && key === this.phraseKey;
    for (const r of rows) {
      if (!same) break;
      if (this.labels.get(r.tankId) !== r.name || this.rankOf(r.tankId) !== r.rank) same = false;
    }
    if (same) return;
    this.labels.clear();
    this.fullNames.clear();
    this.ranks.clear();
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
      const label = r.name;
      this.labels.set(r.tankId, label);
      this.fullNames.set(r.tankId, r.name);
      this.ranks.set(r.tankId, r.rank);
      if (slot >= NAME_SLOTS) continue;
      const x0 = (slot % 2) * SLOT_W;
      const y0 = Math.floor(slot / 2) * SLOT_H;
      // rank insignia (24 px, from the shared path data) before the name
      const rank = rankDef(config.progression, r.rank);
      const pad = rank ? ICON_PX + 4 : 0;
      if (rank) {
        ctx.save();
        ctx.translate(x0 + 3, y0 + (SLOT_H - ICON_PX) / 2);
        ctx.scale(ICON_PX / 24, ICON_PX / 24);
        for (const p of rankIconPaths(rank)) {
          ctx.fillStyle = p.fill;
          ctx.fill(new Path2D(p.d));
        }
        ctx.restore();
        ctx.fillStyle = '#ffffff';
      }
      const w = Math.min(SLOT_W, Math.ceil(ctx.measureText(label).width) + 10 + pad);
      ctx.strokeText(label, x0 + 5 + pad, y0 + SLOT_H / 2, SLOT_W - 10 - pad);
      ctx.fillText(label, x0 + 5 + pad, y0 + SLOT_H / 2, SLOT_W - 10 - pad);
      // CanvasTexture is flipped: canvas row y maps to v = 1 - y / H
      this.slotRect.set([x0 / NAME_ATLAS_W, 1 - (y0 + SLOT_H) / NAME_ATLAS_H, (x0 + w) / NAME_ATLAS_W, 1 - y0 / NAME_ATLAS_H], slot * 4);
      this.slotSize[slot * 2] = (NAME_H * w) / SLOT_H;
      this.slotSize[slot * 2 + 1] = NAME_H;
      this.slotOf.set(r.tankId, slot++);
    }
    // quick chat bubbles: white rounded box + dark text (the shader tints the box with the team color)
    this.phraseKey = key;
    this.phraseCount = Math.min(phrases.length, SLOTS - NAME_SLOTS - 1 - LETTER_ATLAS_SLOTS);
    ctx.font = 'bold 20px system-ui, "Segoe UI", sans-serif';
    for (let i = 0; i < this.phraseCount; i++) {
      const s = NAME_SLOTS + i;
      const x0 = (s % 2) * SLOT_W;
      const y0 = Math.floor(s / 2) * SLOT_H;
      const text = phrases[i]!.text;
      const w = Math.min(SLOT_W, Math.ceil(ctx.measureText(text).width) + 20);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
      ctx.beginPath();
      ctx.roundRect(x0 + 1, y0 + 2, w - 2, SLOT_H - 4, 9);
      ctx.fill();
      ctx.fillStyle = '#10140f';
      ctx.fillText(text, x0 + 10, y0 + SLOT_H / 2, SLOT_W - 20);
      this.slotRect.set([x0 / NAME_ATLAS_W, 1 - (y0 + SLOT_H) / NAME_ATLAS_H, (x0 + w) / NAME_ATLAS_W, 1 - y0 / NAME_ATLAS_H], s * 4);
      this.slotSize[s * 2] = (NAME_H * 1.1 * w) / SLOT_H;
      this.slotSize[s * 2 + 1] = NAME_H * 1.1;
    }
    // capture the flag marker: a white flag on a pole (the shader tints it with the team color)
    {
      const x0 = (FLAG_SLOT % 2) * SLOT_W;
      const y0 = Math.floor(FLAG_SLOT / 2) * SLOT_H;
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.85)';
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.rect(x0 + 6, y0 + 3, 3, 27);
      ctx.moveTo(x0 + 9, y0 + 4);
      ctx.lineTo(x0 + 28, y0 + 9);
      ctx.lineTo(x0 + 9, y0 + 16);
      ctx.closePath();
      ctx.stroke();
      ctx.fill();
      const w = 32;
      this.slotRect.set([x0 / NAME_ATLAS_W, 1 - (y0 + SLOT_H) / NAME_ATLAS_H, (x0 + w) / NAME_ATLAS_W, 1 - y0 / NAME_ATLAS_H], FLAG_SLOT * 4);
      this.slotSize[FLAG_SLOT * 2] = NAME_H * 1.8;
      this.slotSize[FLAG_SLOT * 2 + 1] = NAME_H * 1.8;
    }
    // control point letters: white with a dark outline (the shader tints them with the owner's color)
    ctx.font = 'bold 26px system-ui, "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.lineWidth = 5;
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.9)';
    ctx.fillStyle = '#ffffff';
    for (let i = 0; i < POINT_LETTERS.length; i++) {
      const phys = FLAG_SLOT - LETTER_ATLAS_SLOTS + Math.floor(i / LETTERS_PER_SLOT);
      const x0 = (phys % 2) * SLOT_W + (i % LETTERS_PER_SLOT) * LETTER_PX;
      const y0 = Math.floor(phys / 2) * SLOT_H;
      ctx.strokeText(POINT_LETTERS[i]!, x0 + LETTER_PX / 2, y0 + SLOT_H / 2 + 1);
      ctx.fillText(POINT_LETTERS[i]!, x0 + LETTER_PX / 2, y0 + SLOT_H / 2 + 1);
      const v = LETTER_SLOT0 + i;
      this.slotRect.set([x0 / NAME_ATLAS_W, 1 - (y0 + SLOT_H) / NAME_ATLAS_H, (x0 + LETTER_PX) / NAME_ATLAS_W, 1 - y0 / NAME_ATLAS_H], v * 4);
      this.slotSize[v * 2] = NAME_H * 2.2;
      this.slotSize[v * 2 + 1] = NAME_H * 2.2;
    }
    ctx.textAlign = 'start';
    texture.needsUpdate = true;
  }

  /** Writes instance i of a name layer from atlas slot `slot`. */
  private put(l: Layer, i: number, slot: number, x: number, y: number, z: number): void {
    l.pos[i * 3] = x;
    l.pos[i * 3 + 1] = y;
    l.pos[i * 3 + 2] = z;
    for (let k = 0; k < 4; k++) l.rect[i * 4 + k] = this.slotRect[slot * 4 + k]!;
    l.size[i * 2] = this.slotSize[slot * 2]!;
    l.size[i * 2 + 1] = this.slotSize[slot * 2 + 1]!;
    l.color[i * 3] = this.col.r;
    l.color[i * 3 + 1] = this.col.g;
    l.color[i * 3 + 2] = this.col.b;
  }

  /** Per frame, after WorldView.sync (anchors are the interpolated tank poses). */
  update(world: World, viewer: TankState, camera: THREE.Camera, mode: AllyBarsMode, focusX: number, focusZ: number, dt: number, enemyNames = true): void {
    this.time += dt;
    const mat = this.bars.material as THREE.ShaderMaterial;
    if (mat.uniforms?.uTime) mat.uniforms.uTime.value = this.time;
    this.pm.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.pm);
    const weapon = tankWeapon(world, viewer);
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
      // team color (TEAM_COLORS) for the bar fill and the name
      teamRgb(t.team, this.col);
      if (showAllyBar(t, viewer, mode)) {
        const frac = t.hp / t.maxHp;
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
      // names sit right above the bar (or where it would be)
      if (ally) this.put(this.allyNames, na++, slot, p.x, y, p.z);
      else this.put(this.enemyNames, ne++, slot, p.x, y, p.z);
    }
    // quick chat bubbles over allies (the own tank included), above the name
    for (const t of world.tanks) {
      const id = t.id;
      if (id < 0 || id >= MAX_TANK_ID || this.bubbleLeft[id]! <= 0) continue;
      this.bubbleLeft[id]! -= dt;
      if (!t.alive || t.team !== viewer.team) continue;
      const p = this.view.tankAnchor(id);
      if (!p) continue;
      const y = p.y + t.bodyHeight + LIFT + BUBBLE_LIFT;
      this.sphere.center.set(p.x, y, p.z);
      if (!this.frustum.intersectsSphere(this.sphere)) continue;
      teamRgb(t.team, this.col);
      this.put(this.allyNames, na++, NAME_SLOTS + this.bubblePhrase[id]!, p.x, y, p.z);
    }
    // capture the flag: every carrier and dropped flag is marked for everyone, through walls (not the viewer's own flag ride)
    if (world.flags.on && this.slotSize[FLAG_SLOT * 2]! > 0) {
      for (const f of world.flags.flags) {
        let x = f.x;
        let y = f.z + DROPPED_FLAG_LIFT;
        let z = f.y;
        if (f.phase === FlagPhase.Carried) {
          if (f.carrierId === viewer.id) continue;
          const p = this.view.tankAnchor(f.carrierId);
          if (!p) continue;
          x = p.x;
          y = p.y + 1 + LIFT + BUBBLE_LIFT + FLAG_LIFT;
          z = p.z;
        } else if (f.phase !== FlagPhase.Dropped) continue;
        this.sphere.center.set(x, y, z);
        if (!this.frustum.intersectsSphere(this.sphere)) continue;
        teamRgb(f.team, this.col);
        this.put(this.allyNames, na++, FLAG_SLOT, x, y, z);
      }
    }
    // control points: the letter over every point, in the owner's color, for everyone, through walls
    if (world.points.on && this.slotSize[LETTER_SLOT0 * 2]! > 0) {
      for (const p of world.points.points) {
        const li = POINT_LETTERS.indexOf(p.letter);
        if (li < 0) continue;
        const y = p.z + LETTER_LIFT;
        this.sphere.center.set(p.x, y, p.y);
        if (!this.frustum.intersectsSphere(this.sphere)) continue;
        teamRgb(p.owner, this.col);
        this.put(this.allyNames, na++, LETTER_SLOT0 + li, p.x, y, p.y);
      }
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
