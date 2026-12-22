import * as THREE from 'three';
import { buildPatternAtlas, heightToNormal, PATTERN_ATLAS_SIZE, type AtlasLayout } from '@tanks/shared';
import type { SurfaceSet } from './surfaceShader';

export const NAME_ATLAS_W = 1024;
export const NAME_ATLAS_H = 768;

/**
 * Owns all textures. Light textures (blob shadow) are always resident;
 * heavy ones (normal maps) exist only while a high+ preset needs them, the
 * paint pattern atlas only while a medium+ preset does (low: vertex colors).
 */
export class TextureStore {
  private blobTex: THREE.Texture | null = null;
  private normalTex: THREE.Texture | null = null;
  private paintTex: THREE.DataTexture | null = null;
  private names: { canvas: HTMLCanvasElement; texture: THREE.CanvasTexture } | null = null;

  /**
   * Name labels atlas (NAME_ATLAS_W x NAME_ATLAS_H, white text with a dark
   * outline, tinted per instance). Small and always resident; redrawn only
   * when the battle roster changes (render/Overhead.ts).
   */
  nameAtlas(): { canvas: HTMLCanvasElement; texture: THREE.CanvasTexture } {
    if (this.names) return this.names;
    const canvas = document.createElement('canvas');
    canvas.width = NAME_ATLAS_W;
    canvas.height = NAME_ATLAS_H;
    const texture = new THREE.CanvasTexture(canvas);
    texture.generateMipmaps = false;
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    this.names = { canvas, texture };
    return this.names;
  }

  blob(): THREE.Texture {
    if (this.blobTex) return this.blobTex;
    const size = 64;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    g.addColorStop(0, 'rgba(0,0,0,0.75)');
    g.addColorStop(0.6, 'rgba(0,0,0,0.35)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
    this.blobTex = new THREE.CanvasTexture(canvas);
    return this.blobTex;
  }

  /** Procedural tileable normal map (stand-in until real atlas art exists). */
  normalMap(): THREE.Texture {
    if (this.normalTex) return this.normalTex;
    const size = 256;
    const h = new Float32Array(size * size);
    // Value-noise octaves on a wrapping lattice -> tileable height field.
    let seed = 1337;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (const [cell, amp] of [[32, 1], [16, 0.5], [8, 0.25]] as const) {
      const n = size / cell;
      const lattice = new Float32Array(n * n).map(() => rnd());
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const fx = x / cell, fy = y / cell;
          const x0 = Math.floor(fx), y0 = Math.floor(fy);
          const tx = fx - x0, ty = fy - y0;
          const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
          const a = lattice[(y0 % n) * n + (x0 % n)]!;
          const b = lattice[(y0 % n) * n + ((x0 + 1) % n)]!;
          const c = lattice[((y0 + 1) % n) * n + (x0 % n)]!;
          const d = lattice[((y0 + 1) % n) * n + ((x0 + 1) % n)]!;
          h[y * size + x]! += amp * (a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy);
        }
      }
    }
    const data = heightToNormal(h, size, size, 2.0);
    const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.needsUpdate = true;
    this.normalTex = tex;
    return tex;
  }

  /**
   * Paint pattern masks (S/paint/patterns.ts): PATTERN_ATLAS_SIZE² RGBA, one
   * padded cell per pattern, R / G / B = weight of the paint's three colors.
   * Mipmaps + trilinear + 4x anisotropy (it exists only on medium+); the
   * wrapped cell border keeps the filter inside the tile (paintShader.ts).
   */
  paintAtlas(): THREE.DataTexture {
    if (this.paintTex) return this.paintTex;
    const tex = new THREE.DataTexture(buildPatternAtlas(), PATTERN_ATLAS_SIZE, PATTERN_ATLAS_SIZE, THREE.RGBAFormat);
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.anisotropy = 4;
    tex.needsUpdate = true;
    this.paintTex = tex;
    return tex;
  }

  /** True while the pattern atlas is resident (tests: low never builds it). */
  get hasPaintAtlas(): boolean {
    return this.paintTex !== null;
  }

  /** Drops the pattern atlas (going down to low). */
  releasePaint(): void {
    this.paintTex?.dispose();
    this.paintTex = null;
  }

  /** Drops heavy textures from CPU and GPU memory (called when going below high). */
  releaseHeavy(): void {
    this.normalTex?.dispose();
    this.normalTex = null;
  }

  private surfaces = new Map<string, SurfaceSet>();

  /**
   * Texture atlas of the map ('env') or tanks ('tank') in the preset's cell size (stage 11). Returned at once with
   * `on` = 0; the WebP loads in the background and flips `on` (no shader recompile). A missing file only logs a
   * warning: the game then looks as before (vertex colors).
   */
  surface(layout: AtlasLayout, cell: number, normals: boolean): SurfaceSet {
    const key = `${layout.stem}-${cell}`;
    let s = this.surfaces.get(key);
    if (!s) {
      s = { layout, cell, albedo: { value: null }, normal: { value: null }, on: { value: 0 }, normalOn: { value: 0 } };
      this.surfaces.set(key, s);
      const set = s;
      loadAtlas(`${key}.webp`, (t) => {
        set.albedo.value = t;
        set.on.value = 1;
      });
    }
    if (normals && !s.normal.value) {
      const set = s;
      set.normal.value = new THREE.Texture(); // placeholder so the sampler is never unbound; normalOn stays 0
      loadAtlas(`${key}-n.webp`, (t) => {
        set.normal.value?.dispose();
        set.normal.value = t;
        set.normalOn.value = 1;
      });
    }
    return s;
  }

  /** True while any atlas of this cell size is resident (tests: low never loads one). */
  hasSurface(cell: number): boolean {
    return [...this.surfaces.values()].some((s) => s.cell === cell);
  }

  /** Drops atlases of other cell sizes (and their normals when `normals` is off): one-time, on a preset change. */
  releaseSurfaces(keepCell: number, normals: boolean): void {
    for (const [key, s] of this.surfaces) {
      if (s.cell !== keepCell) {
        s.albedo.value?.dispose();
        s.normal.value?.dispose();
        s.on.value = s.normalOn.value = 0;
        this.surfaces.delete(key);
      } else if (!normals && s.normal.value) {
        s.normal.value.dispose();
        s.normal.value = null;
        s.normalOn.value = 0;
      }
    }
  }
}

const warned = new Set<string>();

/** Loads public/textures/<file> as a linear, unflipped, mipmapped texture (the atlas layout reads rows top-down). */
function loadAtlas(file: string, done: (t: THREE.Texture) => void): void {
  const url = `${import.meta.env.BASE_URL}textures/${file}`;
  new THREE.TextureLoader().load(
    url,
    (t) => {
      t.flipY = false;
      t.colorSpace = THREE.NoColorSpace;
      t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
      t.generateMipmaps = true;
      t.minFilter = THREE.LinearMipmapLinearFilter;
      t.magFilter = THREE.LinearFilter;
      t.anisotropy = 4;
      t.needsUpdate = true;
      done(t);
    },
    undefined,
    () => {
      if (warned.has(url)) return;
      warned.add(url);
      console.warn(`texture atlas ${url} not found: run node tools/textures/build.mjs (vertex colors meanwhile)`);
    },
  );
}
