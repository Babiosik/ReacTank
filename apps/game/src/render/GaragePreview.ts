import * as THREE from 'three';
import type { GameConfig } from '@tanks/shared';
import type { MaterialFactory } from './MaterialFactory';
import { buildHullGeometry, buildTurretGeometry, PALETTES, turretY } from './models';
import type { RenderContext } from './RenderContext';

const BG = 0x1b232c;
const SPIN = 0.45; // rad/s

/**
 * Garage turntable: one tank in its own small scene, drawn with the shared
 * renderer into the screen rectangle of a DOM element (scissor), so there is
 * no second WebGL context. Draws only while attached (garage open); in the
 * lobby it runs its own frame loop, in battle the battle loop calls render().
 */
export class GaragePreview {
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(32, 1, 0.5, 60);
  private readonly tank = new THREE.Group();
  private readonly hull = new THREE.Mesh();
  private readonly turret = new THREE.Mesh();
  private readonly pivot = new THREE.Group();
  private readonly geos = new Map<string, THREE.BufferGeometry>();
  private readonly fullSize = new THREE.Vector2();
  private el: HTMLElement | null = null;
  private hullId = '';
  private weaponId = '';
  private bound = false;
  private raf = 0;
  private last = 0;
  /** Set while a battle loop renders the preview itself (no own frame loop then). */
  external = false;

  constructor(
    private readonly ctx: RenderContext,
    private readonly factory: MaterialFactory,
    private readonly config: GameConfig,
  ) {
    this.scene.background = new THREE.Color(BG);
    const sun = new THREE.DirectionalLight(0xfff1d6, 2.2);
    sun.position.set(-4, 8, 5);
    this.scene.add(sun, new THREE.HemisphereLight(0xdfe9f5, 0x40382c, 1.1));
    this.pivot.add(this.turret);
    this.tank.add(this.hull, this.pivot);
    this.tank.rotation.y = -0.7;
    this.scene.add(this.tank);
  }

  get attached(): boolean {
    return this.el !== null;
  }

  /** Starts drawing into `el`'s rectangle. */
  attach(el: HTMLElement): void {
    this.el = el;
    if (!this.bound) {
      this.factory.bind(this.hull, 'solid', { plain: true });
      this.factory.bind(this.turret, 'solid', { plain: true });
      this.bound = true;
    }
    if (!this.external) this.startLoop();
  }

  detach(el?: HTMLElement): void {
    if (el && el !== this.el) return;
    this.el = null;
    this.stopLoop();
    // Lobby: wipe the last turntable frame (in battle the next frame covers it).
    if (!this.external) this.ctx.renderer.clear();
    if (this.bound) {
      // Materials go back to the factory; geometry stays cached (a few KB).
      this.factory.unbind(this.hull);
      this.factory.unbind(this.turret);
      this.bound = false;
    }
  }

  setLoadout(hullId: string, weaponId: string): void {
    const hull = this.config.hulls[hullId];
    const weapon = this.config.weapons[weaponId];
    if (!hull || !weapon) return;
    if (hullId !== this.hullId) {
      this.hullId = hullId;
      this.hull.geometry = this.cached(`h:${hullId}`, () => buildHullGeometry(PALETTES.player, hullId, hull));
      this.pivot.position.y = turretY(hull);
    }
    if (weaponId !== this.weaponId) {
      this.weaponId = weaponId;
      this.turret.geometry = this.cached(`t:${weaponId}`, () => buildTurretGeometry(PALETTES.player, weaponId, weapon.muzzleLength));
    }
  }

  /** Battle loop takes over (or gives back) the drawing. */
  setExternal(external: boolean): void {
    this.external = external;
    if (external) this.stopLoop();
    else if (this.el) this.startLoop();
  }

  private cached(key: string, build: () => THREE.BufferGeometry): THREE.BufferGeometry {
    let g = this.geos.get(key);
    if (!g) {
      g = build();
      this.geos.set(key, g);
    }
    return g;
  }

  private startLoop(): void {
    if (this.raf) return;
    this.last = performance.now();
    const tick = (now: number) => {
      this.raf = requestAnimationFrame(tick);
      const dt = Math.min(0.1, (now - this.last) / 1000);
      this.last = now;
      this.render(dt);
    };
    this.raf = requestAnimationFrame(tick);
  }

  private stopLoop(): void {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  /** Draws the turntable into the element's rectangle; no-op while detached or hidden. */
  render(dt: number): void {
    const el = this.el;
    if (!el) return;
    const r = this.ctx.renderer;
    const canvas = r.domElement.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    const w = Math.round(box.width);
    const h = Math.round(box.height);
    if (w < 8 || h < 8) return;
    const x = Math.round(box.left - canvas.left);
    const y = Math.round(canvas.bottom - box.bottom);
    this.tank.rotation.y += SPIN * dt;
    this.camera.aspect = w / h;
    const size = this.config.hulls[this.hullId]?.length ?? 6;
    const dist = size * 1.9 + 3;
    this.camera.position.set(dist * 0.78, dist * 0.42, dist * 0.78);
    this.camera.lookAt(0, 1.1, 0);
    this.camera.updateProjectionMatrix();
    this.scene.environment = this.ctx.scene.environment;

    r.getSize(this.fullSize);
    r.setRenderTarget(null);
    r.setScissorTest(true);
    r.setScissor(x, y, w, h);
    r.setViewport(x, y, w, h);
    r.render(this.scene, this.camera);
    r.setScissorTest(false);
    r.setViewport(0, 0, this.fullSize.x, this.fullSize.y);
  }

  dispose(): void {
    this.detach();
    this.geos.forEach((g) => g.dispose());
    this.geos.clear();
  }
}
