import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import type { CSM } from 'three/examples/jsm/csm/CSM.js';
import type { EffectComposer } from 'postprocessing';
import type { Effects } from './Effects';
import type { MaterialFactory } from './MaterialFactory';
import { needsPostprocessing, type QualityPreset } from './quality';
import { SKY_HORIZON, skyTexture } from './sky';

const SKY = SKY_HORIZON;
const SUN_DIR = new THREE.Vector3(-0.45, -1, -0.3).normalize();
const SUN_INTENSITY = 2.4;

/**
 * Owns the WebGL renderer and everything that depends on the quality preset:
 * shadows, environment map, post-processing, the dynamic light pool.
 */
export class RenderContext {
  renderer!: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(60, 1, 0.5, 250);
  preset: QualityPreset;
  /** Extra resolution multiplier driven by AutoQuality (0.5..1). */
  renderScale = 1;

  private readonly sun = new THREE.DirectionalLight(0xfff1d6, SUN_INTENSITY);
  private readonly hemi = new THREE.HemisphereLight(0xdfe9f5, 0x5a5040, 1.0);
  private csm: CSM | null = null;
  private composer: EffectComposer | null = null;
  private envRT: THREE.WebGLRenderTarget | null = null;
  private lightPool: THREE.PointLight[] = [];
  private readonly focus = new THREE.Vector3();
  private readonly drawSize = new THREE.Vector2();

  constructor(
    private readonly container: HTMLElement,
    initial: QualityPreset,
  ) {
    this.preset = initial;
    this.scene.background = new THREE.Color(SKY);
    this.scene.fog = new THREE.Fog(SKY, 70, 200);

    this.sun.position.copy(SUN_DIR).multiplyScalar(-60);
    const sc = this.sun.shadow.camera;
    sc.left = sc.bottom = -36;
    sc.right = sc.top = 36;
    sc.near = 1;
    sc.far = 160;
    this.sun.shadow.bias = -0.0006;
    this.sun.shadow.normalBias = 0.03;
    this.scene.add(this.sun, this.sun.target, this.hemi);

    this.createRenderer(initial.antialias);
    window.addEventListener('resize', () => this.resize());
  }

  get gl(): WebGLRenderingContext | WebGL2RenderingContext {
    return this.renderer.getContext();
  }

  private createRenderer(antialias: boolean): void {
    if (this.renderer) {
      this.renderer.dispose();
      this.renderer.forceContextLoss();
      this.renderer.domElement.remove();
    }
    const r = new THREE.WebGLRenderer({ antialias, powerPreference: 'high-performance', stencil: false });
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.shadowMap.type = THREE.PCFShadowMap; // soft PCF in r18x (PCFSoft was merged into it)
    r.info.autoReset = false; // composer issues many draws; we reset once per frame
    this.container.prepend(r.domElement);
    this.renderer = r;
  }

  /**
   * One-shot rebuild for a new preset. Lazy modules (post-processing, CSM) are
   * fetched first, so the actual swap is synchronous and never half-applied.
   */
  async applyPreset(preset: QualityPreset, factory: MaterialFactory, effects: Effects): Promise<void> {
    const needPP = needsPostprocessing(preset);
    const [pp, csmMod] = await Promise.all([
      needPP ? import('postprocessing') : Promise.resolve(null),
      preset.shadows === 'csm' ? import('three/examples/jsm/csm/CSM.js') : Promise.resolve(null),
    ]);

    // --- tear down previous preset ---
    this.composer?.dispose();
    this.composer = null;
    if (this.csm) {
      for (const l of this.csm.lights) l.dispose(); // frees cascade shadow maps
      this.csm.remove();
      this.csm.dispose();
      this.csm = null;
    }
    this.envRT?.dispose();
    this.envRT = null;
    this.scene.environment = null;
    for (const l of this.lightPool) {
      this.scene.remove(l);
      l.dispose();
    }
    this.lightPool = [];
    this.sun.shadow.map?.dispose();
    this.sun.shadow.map = null;

    if (this.renderer.getContextAttributes().antialias !== preset.antialias) {
      this.createRenderer(preset.antialias);
    }
    this.preset = preset;
    const r = this.renderer;

    // --- lighting & shadows ---
    r.shadowMap.enabled = preset.shadows !== 'blob';
    r.toneMapping = preset.toneMapping && !needPP ? THREE.ACESFilmicToneMapping : THREE.NoToneMapping;
    this.sun.castShadow = preset.shadows === 'directional';
    this.sun.shadow.mapSize.set(preset.shadowMapSize || 512, preset.shadowMapSize || 512);
    this.sun.visible = preset.shadows !== 'csm';
    this.hemi.intensity = preset.materials === 'lambert' ? 1.3 : 0.6;
    // procedural gradient + clouds on medium+ (render/sky.ts), the flat color on low
    this.scene.background = preset.materials === 'lambert' ? new THREE.Color(SKY) : skyTexture();

    if (preset.envMap) {
      const pmrem = new THREE.PMREMGenerator(r);
      this.envRT = pmrem.fromScene(new RoomEnvironment(), 0.04);
      this.scene.environment = this.envRT.texture;
      this.scene.environmentIntensity = 0.5;
      pmrem.dispose();
    }

    if (csmMod) {
      const csm = new csmMod.CSM({
        camera: this.camera,
        parent: this.scene,
        cascades: 3,
        maxFar: 90,
        mode: 'practical',
        shadowMapSize: preset.shadowMapSize,
        shadowBias: -0.0004,
        lightDirection: SUN_DIR.clone(),
        lightIntensity: SUN_INTENSITY,
        lightMargin: 40,
      });
      csm.fade = true;
      for (const l of csm.lights) l.shadow.normalBias = 0.03;
      this.csm = csm;
    }

    // Fixed-size light pool: created once per preset, never resized at runtime.
    for (let i = 0; i < preset.dynamicLights; i++) {
      const l = new THREE.PointLight(0xffaa44, 0, 16, 2);
      this.scene.add(l);
      this.lightPool.push(l);
    }
    effects.setLightPool(this.lightPool);

    const csm = this.csm;
    factory.rebuild(preset, csm ? (m, key) => (key === 'solid' || key === 'tank') && csm.setupMaterial(m) : null);

    if (pp) {
      const composer = new pp.EffectComposer(r, { frameBufferType: THREE.HalfFloatType });
      composer.addPass(new pp.RenderPass(this.scene, this.camera));
      if (preset.ssao) {
        const normalPass = new pp.NormalPass(this.scene, this.camera);
        composer.addPass(normalPass);
        composer.addPass(
          new pp.EffectPass(
            this.camera,
            new pp.SSAOEffect(this.camera, normalPass.texture, {
              samples: 11,
              rings: 4,
              intensity: 1.6,
              luminanceInfluence: 0.6,
              radius: 0.06,
              resolutionScale: 0.5,
              worldDistanceThreshold: 80,
              worldDistanceFalloff: 20,
              worldProximityThreshold: 1.5,
              worldProximityFalloff: 0.8,
            }),
          ),
        );
      }
      const main: InstanceType<typeof pp.Effect>[] = [];
      if (preset.bloom) {
        main.push(new pp.BloomEffect({ luminanceThreshold: 0.8, luminanceSmoothing: 0.15, intensity: 1.1, mipmapBlur: true }));
      }
      if (preset.toneMapping) main.push(new pp.ToneMappingEffect({ mode: pp.ToneMappingMode.ACES_FILMIC }));
      if (main.length) composer.addPass(new pp.EffectPass(this.camera, ...main));
      if (preset.smaa) composer.addPass(new pp.EffectPass(this.camera, new pp.SMAAEffect()));
      this.composer = composer;
    }

    this.resize();
  }

  resize(): void {
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    const dpr = window.devicePixelRatio || 1;
    const pr = Math.min(dpr, this.preset.maxPixelRatio, this.preset.maxRenderHeight / h) * this.renderScale;
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(w, h, true);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.csm?.updateFrustums();
    this.composer?.setSize(w, h);
  }

  setRenderScale(scale: number): void {
    if (scale === this.renderScale) return;
    this.renderScale = scale;
    this.resize();
  }

  /** Keeps the single directional shadow map centred on the player. */
  setFocus(x: number, z: number): void {
    this.focus.set(x, 0, z);
    this.sun.target.position.copy(this.focus);
    this.sun.position.copy(SUN_DIR).multiplyScalar(-70).add(this.focus);
  }

  renderResolution(): THREE.Vector2 {
    return this.renderer.getDrawingBufferSize(this.drawSize);
  }

  render(dt: number): void {
    this.renderer.info.reset();
    this.csm?.update();
    if (this.composer) this.composer.render(dt);
    else this.renderer.render(this.scene, this.camera);
  }
}
