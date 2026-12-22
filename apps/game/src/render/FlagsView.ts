import * as THREE from 'three';
import { FlagPhase, NEUTRAL_TEAM_COLOR, POINT_LETTERS, TEAM_COLORS, type World } from '@tanks/shared';
import type { MaterialFactory } from './MaterialFactory';
import { buildFlagBaseGeometry, buildFlagClothGeometry, buildFlagPoleGeometry } from './models';
import type { WorldView } from './WorldView';

/** Base pads are this big compared with the pick-up radius (the ring shows where to drive). */
const PAD_SCALE = 0.8;
/** A carried flag rides this far above the hull top, meters. */
const CARRY_LIFT = 0.15;
/** Control points: at most one per letter. Pads: a ring + a fill disc each; flags: one each. */
const MAX_POINTS = POINT_LETTERS.length;
const PAD_CAP = Math.max(2, MAX_POINTS * 2);
const FLAG_CAP = Math.max(2, MAX_POINTS);
/** Control point flags stand this much taller than ctf flags. */
const POINT_FLAG_SCALE = 1.35;

/**
 * Capture the flag on screen (stage 16a): two flags (cloth + pole) and two
 * base pads as three InstancedMeshes — a fixed three draw calls in a ctf
 * round, none otherwise. Reads world.flags (the mirror writes it from
 * snapshots); a carried flag rides on its carrier's interpolated pose.
 *
 * Control points (stage 16b) reuse the same three meshes (no new draw
 * calls): per point a pad scaled to the circle in the owner's color
 * (neutral grey), a smaller pad on top filling with the color of the team
 * taking it as the progress grows, and a flag in the owner's color (its
 * letter is drawn by Overhead). Allocation-free per frame.
 */
export class FlagsView {
  readonly root = new THREE.Group();
  private readonly cloth: THREE.InstancedMesh;
  private readonly poles: THREE.InstancedMesh;
  private readonly pads: THREE.InstancedMesh;
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly e = new THREE.Euler();
  private readonly v = new THREE.Vector3();
  private readonly s = new THREE.Vector3();
  private readonly c = new THREE.Color();
  private clock = 0;

  constructor(
    factory: MaterialFactory,
    private readonly view: WorldView,
  ) {
    this.cloth = this.mesh(buildFlagClothGeometry(), FLAG_CAP);
    this.poles = this.mesh(buildFlagPoleGeometry(), FLAG_CAP);
    this.pads = this.mesh(buildFlagBaseGeometry(), PAD_CAP);
    factory.bind(this.cloth, 'solid', { castShadow: true });
    factory.bind(this.poles, 'solid', { castShadow: true });
    factory.bind(this.pads, 'solid');
    // every instance gets a color slot up front (setColorAt allocates the attribute on first use)
    this.c.set(NEUTRAL_TEAM_COLOR);
    for (let i = 0; i < PAD_CAP; i++) this.pads.setColorAt(i, this.c);
    for (let i = 0; i < FLAG_CAP; i++) this.cloth.setColorAt(i, this.c);
    this.root.add(this.cloth, this.poles, this.pads);
  }

  private mesh(geo: THREE.BufferGeometry, cap: number): THREE.InstancedMesh {
    const m = new THREE.InstancedMesh(geo, undefined, cap);
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    m.frustumCulled = false;
    m.count = 0;
    m.visible = false;
    return m;
  }

  private teamColor(team: number): THREE.Color {
    return this.c.set(team === 0 || team === 1 ? TEAM_COLORS[team]! : NEUTRAL_TEAM_COLOR);
  }

  sync(world: World, dt: number, padRadius: number): void {
    const fs = world.flags;
    const on = fs.on || world.points.on;
    this.cloth.visible = this.poles.visible = this.pads.visible = on;
    if (!on) return;
    this.clock += dt;
    if (!fs.on) {
      this.syncPoints(world);
      return;
    }
    for (let t = 0; t < 2; t++) {
      this.cloth.setColorAt(t, this.teamColor(t));
      this.pads.setColorAt(t, this.c);
    }
    for (let t = 0; t < 2; t++) {
      const f = fs.flags[t]!;
      // base pad
      const r = padRadius * PAD_SCALE;
      this.m.makeScale(r, 1, r);
      this.m.setPosition(f.baseX, f.baseZ + 0.01, f.baseY);
      this.pads.setMatrixAt(t, this.m);
      // the flag: on its base, on its carrier, or lying (leaning, pulsing) where it fell
      let x = f.x;
      let y = f.z;
      let z = f.y;
      let lean = 0;
      let scale = 1;
      if (f.phase === FlagPhase.Base) {
        x = f.baseX;
        y = f.baseZ + 0.14;
        z = f.baseY;
      } else if (f.phase === FlagPhase.Carried) {
        const p = this.view.tankAnchor(f.carrierId);
        let body = 1;
        for (const o of world.tanks) if (o.id === f.carrierId) body = o.bodyHeight;
        if (p) {
          x = p.x;
          y = p.y + body + CARRY_LIFT;
          z = p.z;
        }
        scale = 0.8;
      } else if (f.phase === FlagPhase.Dropped) {
        lean = 0.5;
        scale = 1 + 0.08 * Math.sin(this.clock * 6);
      }
      // the cloth turns slowly in the wind
      this.e.set(lean, this.clock * 0.6 + t * Math.PI, 0, 'YXZ');
      this.q.setFromEuler(this.e);
      this.v.set(x, y, z);
      this.s.set(scale, scale, scale);
      this.m.compose(this.v, this.q, this.s);
      this.cloth.setMatrixAt(t, this.m);
      this.poles.setMatrixAt(t, this.m);
    }
    this.finish(2, 2);
  }

  private finish(pads: number, flags: number): void {
    this.pads.count = pads;
    this.cloth.count = this.poles.count = flags;
    for (const mesh of [this.cloth, this.poles, this.pads]) {
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  }

  /** Control points: ring + fill pads and a flag per point. */
  private syncPoints(world: World): void {
    const pts = world.points.points;
    const n = Math.min(pts.length, MAX_POINTS);
    let np = 0;
    for (let k = 0; k < n; k++) {
      const p = pts[k]!;
      // the circle in the owner's color
      this.m.makeScale(p.radius, 0.5, p.radius);
      this.m.setPosition(p.x, p.z + 0.01, p.y);
      this.pads.setMatrixAt(np, this.m);
      this.pads.setColorAt(np++, this.teamColor(p.owner));
      // progress: a disc of the leading team's color growing toward the full circle (hidden when it is just the owner's)
      const lead = p.progress > 0 ? 0 : p.progress < 0 ? 1 : -1;
      const fill = Math.abs(p.progress);
      if (lead >= 0 && fill > 0.01 && !(lead === p.owner && fill >= 0.999)) {
        const r = Math.max(0.05, p.radius * 0.96 * fill);
        this.m.makeScale(r, 0.6, r);
        this.m.setPosition(p.x, p.z + 0.02, p.y);
        this.pads.setMatrixAt(np, this.m);
        this.pads.setColorAt(np++, this.teamColor(lead));
      }
      // the flag in the middle, waving slowly
      this.e.set(0, this.clock * 0.6 + k, 0, 'YXZ');
      this.q.setFromEuler(this.e);
      this.v.set(p.x, p.z + 0.14, p.y);
      this.s.set(POINT_FLAG_SCALE, POINT_FLAG_SCALE, POINT_FLAG_SCALE);
      this.m.compose(this.v, this.q, this.s);
      this.cloth.setMatrixAt(k, this.m);
      this.poles.setMatrixAt(k, this.m);
      this.cloth.setColorAt(k, this.teamColor(p.owner));
    }
    this.finish(np, n);
  }
}
