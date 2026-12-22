import * as THREE from 'three';
import { DropPhase, MAX_DROPS, type DropSymbol, type DropTypeConfig, type World } from '@tanks/shared';
import type { MaterialFactory } from './MaterialFactory';
import { buildDropBeamGeometry, buildDropBoxGeometry, buildDropEmblemGeometry, buildDropRingGeometry, buildParachuteGeometry } from './models';

const SYMBOLS = ['power', 'shield', 'speed', 'cross'] as const satisfies readonly Exclude<DropSymbol, 'none'>[];

/** A falling box starts this high above its landing spot, meters. */
const FALL_HEIGHT = 32;
/** After landing the parachute drifts off and sinks for this long, seconds. */
const DETACH_SEC = 1.6;
/** Light pillar height over a glowing drop, meters. */
const BEAM_HEIGHT = 40;

interface SlotState {
  /** Drop id the slot showed last frame (a new id = a new drop). */
  id: number;
  /** Seconds since it landed (-1: not landed yet). */
  landed: number;
  /** Where the canopy was when the box touched down (it drifts off from there). */
  chuteY: number;
}

/**
 * Supply drops on screen (stage 12b): four InstancedMeshes sized for the
 * whole pool (boxes, parachutes, ground rings, light pillars), so the draw
 * call count is fixed — and zero when nothing is dropping (meshes hide).
 * Reads world.drops only (the mirror writes it from snapshots). Glow (pillar,
 * bright box) only when the preset has it: low draws the same boxes without.
 * Buff boxes (stage 12c) carry an emblem: one more InstancedMesh per symbol,
 * drawn only while a box with that symbol is on the map.
 */
export class DropsView {
  readonly root = new THREE.Group();
  private readonly boxes: THREE.InstancedMesh;
  private readonly chutes: THREE.InstancedMesh;
  private readonly rings: THREE.InstancedMesh;
  private readonly beams: THREE.InstancedMesh;
  /** Emblems by DropSymbol (SYMBOLS order) and their instance counts this frame. */
  private readonly emblems: THREE.InstancedMesh[];
  private readonly emblemN = new Int32Array(SYMBOLS.length);
  private readonly slots: SlotState[] = [];
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly e = new THREE.Euler();
  private readonly v = new THREE.Vector3();
  private readonly s = new THREE.Vector3();
  private readonly c = new THREE.Color();
  private clock = 0;
  glow = true;

  constructor(factory: MaterialFactory) {
    this.boxes = this.mesh(buildDropBoxGeometry());
    this.chutes = this.mesh(buildParachuteGeometry());
    this.rings = this.mesh(buildDropRingGeometry());
    this.beams = this.mesh(buildDropBeamGeometry());
    factory.bind(this.boxes, 'solid', { castShadow: true });
    factory.bind(this.chutes, 'solid');
    factory.bind(this.rings, 'fx');
    factory.bind(this.beams, 'fx');
    this.emblems = SYMBOLS.map((s) => this.mesh(buildDropEmblemGeometry(s)));
    for (const e of this.emblems) factory.bind(e, 'solid');
    this.root.add(this.boxes, this.chutes, this.rings, this.beams, ...this.emblems);
    for (let i = 0; i < MAX_DROPS; i++) this.slots.push({ id: -1, landed: -1, chuteY: 0 });
  }

  private mesh(geo: THREE.BufferGeometry): THREE.InstancedMesh {
    const m = new THREE.InstancedMesh(geo, undefined, MAX_DROPS);
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    m.frustumCulled = false;
    for (let i = 0; i < MAX_DROPS; i++) m.setColorAt(i, this.c.setRGB(1, 1, 1));
    m.count = 0;
    m.visible = false;
    return m;
  }

  sync(world: World, dt: number): void {
    this.clock += dt;
    const cfg = world.config.drops;
    const ids = Object.keys(cfg.types);
    const pool = world.drops.pool;
    let nb = 0;
    let nc = 0;
    let nr = 0;
    let nl = 0;
    this.emblemN.fill(0);
    for (let i = 0; i < pool.length && i < this.slots.length; i++) {
      const d = pool[i]!;
      const st = this.slots[i]!;
      const t: DropTypeConfig | undefined = cfg.types[ids[d.type]!];
      if (d.phase === DropPhase.Free || !t) {
        st.id = -1;
        continue;
      }
      if (st.id !== d.id) {
        st.id = d.id;
        st.landed = -1;
      }
      const s = t.size;
      const groundY = d.z;
      const glow = this.glow && t.glow;

      // ground marker until it lands (pulsing; bigger and brighter for glowing drops)
      if (d.phase !== DropPhase.Ground) {
        const pulse = 1 + 0.12 * Math.sin(this.clock * (d.phase === DropPhase.Warn ? 6 : 10));
        const r = s * (glow ? 1.6 : 1.1) * pulse;
        this.m.makeScale(r, 1, r);
        this.m.setPosition(d.x, groundY + 0.06, d.y);
        this.rings.setMatrixAt(nr, this.m);
        this.c.setHex(t.color);
        if (!glow) this.c.multiplyScalar(0.8);
        this.rings.setColorAt(nr++, this.c);
      }
      if (glow) {
        this.m.makeScale(s, BEAM_HEIGHT, s);
        this.m.setPosition(d.x, groundY, d.y);
        this.beams.setMatrixAt(nl, this.m);
        this.c.setHex(t.color).multiplyScalar(1.3);
        this.beams.setColorAt(nl++, this.c);
      }
      if (d.phase === DropPhase.Warn) continue;

      // box: falls along the parachute, then lies on the ground
      let boxY = groundY + s / 2;
      let sway = 0;
      if (d.phase === DropPhase.Fall) {
        const k = Math.min(1, d.ms / Math.max(1, t.fallMs));
        boxY += FALL_HEIGHT * k;
        sway = Math.sin(this.clock * 1.7 + i) * 0.12 * k;
      } else if (st.landed < 0) {
        st.landed = 0;
        st.chuteY = boxY;
      } else {
        st.landed += dt;
      }
      this.e.set(sway, this.clock * 0.3 * (d.phase === DropPhase.Fall ? 1 : 0) + i, sway * 0.7);
      this.q.setFromEuler(this.e);
      this.s.set(s, s, s);
      this.v.set(d.x, boxY, d.y);
      this.m.compose(this.v, this.q, this.s);
      this.boxes.setMatrixAt(nb, this.m);
      this.c.setHex(t.color);
      if (glow) this.c.multiplyScalar(1.25);
      this.boxes.setColorAt(nb++, this.c);
      const sym = t.symbol === 'none' ? -1 : SYMBOLS.indexOf(t.symbol);
      if (sym >= 0) {
        const em = this.emblems[sym]!;
        const k = this.emblemN[sym]!++;
        em.setMatrixAt(k, this.m);
        em.setColorAt(k, this.c.setRGB(1, 1, 1));
      }

      // parachute: over the box while falling; detached after landing (drifts away, sinks and shrinks)
      if (d.phase === DropPhase.Fall || st.landed < DETACH_SEC) {
        const k = d.phase === DropPhase.Fall ? 0 : st.landed / DETACH_SEC;
        const shrink = 1 - k * 0.7;
        this.s.set(s * shrink, s * (1 - k * 0.9), s * shrink);
        const y = d.phase === DropPhase.Fall ? boxY : st.chuteY + k * 0.5;
        this.v.set(d.x + k * 3, y - k * s * 2, d.y + k * 1.5);
        this.e.set(sway + k * 0.9, i, sway * 0.7);
        this.q.setFromEuler(this.e);
        this.m.compose(this.v, this.q, this.s);
        this.chutes.setMatrixAt(nc, this.m);
        this.c.setHex(t.color).lerp(WHITE, 0.6);
        this.chutes.setColorAt(nc++, this.c);
      }
    }
    finish(this.boxes, nb);
    finish(this.chutes, nc);
    finish(this.rings, nr);
    finish(this.beams, nl);
    for (let s = 0; s < this.emblems.length; s++) finish(this.emblems[s]!, this.emblemN[s]!);
  }

  /** Instance buffers (geometry and bindings go with the parent view's dispose). */
  disposeInstances(): void {
    for (const m of [this.boxes, this.chutes, this.rings, this.beams, ...this.emblems]) m.dispose();
  }
}

const WHITE = new THREE.Color(1, 1, 1);

function finish(mesh: THREE.InstancedMesh, n: number): void {
  mesh.count = n;
  mesh.visible = n > 0;
  if (n > 0) {
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }
}
