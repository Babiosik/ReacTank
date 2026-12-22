import * as THREE from 'three';
import { ENV_ATLAS, TANK_ATLAS, type PaintConfig } from '@tanks/shared';
import { injectSurface } from './surfaceShader';
import { overheadBarMaterial, overheadNameMaterial } from './overheadShaders';
import { createPaintUniforms, injectPaint, paintUniformsOf, setPaintUniforms } from './paintShader';
import type { QualityPreset } from './quality';
import type { TextureStore } from './textures';

/**
 * Object code never creates materials. It binds meshes to a semantic key and
 * the factory picks the implementation for the current preset.
 *
 * - solid: vertex-colored world geometry; on medium+ the env texture atlas
 *          (render/surfaceShader.ts, world-projected, per-vertex `surf` layers)
 * - tank:  vertex-colored tank hull / turret; on medium+ also the paint pattern
 *          from the shared atlas (render/paintShader.ts), set per mesh with setPaint,
 *          and the tank texture atlas (model-projected)
 * - fx:    unlit, tinted per instance (projectiles, sparks); not tone-mapped so it blooms
 * - blob:  fake contact shadow
 * - debugLine: unlit vertex-colored lines drawn on top (bot debug overlay)
 * - overheadBar: instanced camera-facing ally HP bars, drawn through walls
 * - overheadName / overheadNameHidden: instanced name labels from the name
 *   atlas; the first draws through walls (allies), the second is depth-tested (enemies)
 */
export type MaterialKey = 'solid' | 'tank' | 'fx' | 'blob' | 'debugLine' | 'overheadBar' | 'overheadName' | 'overheadNameHidden';

/** Anything with a `material` slot the factory can manage. */
export type Bindable = THREE.Mesh | THREE.LineSegments;

interface Binding {
  mesh: Bindable;
  key: MaterialKey;
  castShadow: boolean;
  receiveShadow: boolean;
  /** Own material instance (per-object tint); disposed on rebuild/unbind. */
  own: THREE.Material | null;
  unique: boolean;
  plain: boolean;
  /** Paint of a 'tank' binding (kept across preset rebuilds). */
  paint: PaintConfig | null;
}

export interface BindOptions {
  castShadow?: boolean;
  receiveShadow?: boolean;
  /**
   * Give this mesh its own material instance so its `color` / `emissive` can
   * be tinted per object (frozen / scorched tanks). Same shader program as the
   * shared one, so it only costs a uniform upload.
   */
  unique?: boolean;
  /** Skip the battle-scene decoration (CSM): for meshes drawn in another scene (garage preview). Implies unique. */
  plain?: boolean;
}

export class MaterialFactory {
  private mats = new Map<MaterialKey, THREE.Material>();
  private bindings: Binding[] = [];
  /** Hook for render-pipeline tweaks such as CSM shader injection. */
  private decorate: ((m: THREE.Material, key: MaterialKey) => void) | null = null;

  constructor(
    private preset: QualityPreset,
    private textures: TextureStore,
  ) {}

  get(key: MaterialKey): THREE.Material {
    let m = this.mats.get(key);
    if (!m) {
      m = this.create(key);
      this.decorate?.(m, key);
      this.finish(m, key);
      this.mats.set(key, m);
    }
    return m;
  }

  bind<T extends Bindable>(mesh: T, key: MaterialKey, opts: BindOptions = {}): T {
    const b: Binding = {
      mesh,
      key,
      castShadow: opts.castShadow ?? false,
      receiveShadow: opts.receiveShadow ?? false,
      own: null,
      unique: (opts.unique ?? false) || (opts.plain ?? false),
      plain: opts.plain ?? false,
      paint: null,
    };
    this.bindings.push(b);
    this.apply(b);
    return mesh;
  }

  /**
   * Paints a 'tank' mesh bound with `unique` / `plain`: only uniforms change
   * (medium+), never the program. Low ignores it (colors are in the geometry).
   */
  setPaint(mesh: Bindable, paint: PaintConfig | null): void {
    const b = this.bindings.find((x) => x.mesh === mesh);
    if (!b) return;
    b.paint = paint;
    const u = b.own ? paintUniformsOf(b.own) : null;
    if (u) setPaintUniforms(u, paint);
  }

  unbind(mesh: Bindable): void {
    for (const b of this.bindings) if (b.mesh === mesh) b.own?.dispose();
    this.bindings = this.bindings.filter((b) => b.mesh !== mesh);
  }

  /** One-shot material rebuild for a new preset (done outside of combat). */
  rebuild(preset: QualityPreset, decorate: ((m: THREE.Material, key: MaterialKey) => void) | null): void {
    const old = this.mats;
    this.preset = preset;
    this.decorate = decorate;
    this.mats = new Map();
    if (!preset.normalMaps) this.textures.releaseHeavy();
    if (preset.materials === 'lambert') this.textures.releasePaint();
    this.textures.releaseSurfaces(preset.materials === 'lambert' ? 0 : preset.textureCell, preset.normalMaps);
    for (const b of this.bindings) this.apply(b);
    old.forEach((m) => m.dispose());
  }

  private apply(b: Binding): void {
    if (b.unique) {
      const prev = b.own;
      b.own = this.create(b.key);
      if (!b.plain) this.decorate?.(b.own, b.key);
      this.finish(b.own, b.key);
      const u = paintUniformsOf(b.own);
      if (u) setPaintUniforms(u, b.paint);
      if (prev && 'color' in prev && 'color' in b.own) {
        // keep the current tint across a preset change
        (b.own as THREE.MeshLambertMaterial).color.copy((prev as THREE.MeshLambertMaterial).color);
        if ('emissive' in prev && 'emissive' in b.own) {
          (b.own as THREE.MeshLambertMaterial).emissive.copy((prev as THREE.MeshLambertMaterial).emissive);
        }
      }
      prev?.dispose();
      b.mesh.material = b.own;
    } else {
      b.mesh.material = this.get(b.key);
    }
    const realShadows = this.preset.shadows !== 'blob';
    b.mesh.castShadow = realShadows && b.castShadow;
    b.mesh.receiveShadow = realShadows && b.receiveShadow;
  }

  /**
   * Last step after create + decorate: the paint patch for tanks on medium+ (needs the atlas), then the texture
   * atlases (stage 11) for the map ('solid', world projection) and tanks (model projection).
   */
  private finish(m: THREE.Material, key: MaterialKey): void {
    const p = this.preset;
    if (key === 'tank' && p.materials !== 'lambert') injectPaint(m, createPaintUniforms(this.textures.paintAtlas()));
    if ((key === 'solid' || key === 'tank') && p.textureCell > 0 && p.materials !== 'lambert') {
      const layout = key === 'solid' ? ENV_ATLAS : TANK_ATLAS;
      injectSurface(m, this.textures.surface(layout, p.textureCell, p.normalMaps), key === 'solid' ? 'world' : 'model');
    }
  }

  private create(key: MaterialKey): THREE.Material {
    const p = this.preset;
    switch (key) {
      case 'solid':
      case 'tank':
        if (p.materials === 'lambert') {
          return new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
        }
        return new THREE.MeshStandardMaterial({
          vertexColors: true,
          flatShading: true,
          roughness: 0.85,
          metalness: 0.1,
          envMapIntensity: 0.7,
          normalMap: p.normalMaps ? this.textures.normalMap() : null,
          normalScale: new THREE.Vector2(0.6, 0.6),
        });
      case 'fx':
        return new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });
      case 'blob':
        return new THREE.MeshBasicMaterial({
          map: this.textures.blob(),
          transparent: true,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -1,
          polygonOffsetUnits: -1,
        });
      case 'debugLine':
        return new THREE.LineBasicMaterial({ vertexColors: true, toneMapped: false, depthTest: false, transparent: true });
      case 'overheadBar':
        return overheadBarMaterial();
      case 'overheadName':
        return overheadNameMaterial(this.textures.nameAtlas().texture, false);
      case 'overheadNameHidden':
        return overheadNameMaterial(this.textures.nameAtlas().texture, true);
    }
  }
}
