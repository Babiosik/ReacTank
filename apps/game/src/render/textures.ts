import * as THREE from 'three';

export const NAME_ATLAS_W = 1024;
export const NAME_ATLAS_H = 512;

/**
 * Owns all textures. Light textures (blob shadow) are always resident;
 * heavy ones (normal maps) exist only while a high+ preset needs them.
 */
export class TextureStore {
  private blobTex: THREE.Texture | null = null;
  private normalTex: THREE.Texture | null = null;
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
    const data = new Uint8Array(size * size * 4);
    const strength = 2.0;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const l = h[y * size + ((x - 1 + size) % size)]!;
        const r = h[y * size + ((x + 1) % size)]!;
        const u = h[((y - 1 + size) % size) * size + x]!;
        const dn = h[((y + 1) % size) * size + x]!;
        let nx = (l - r) * strength, ny = (u - dn) * strength, nz = 1;
        const len = Math.hypot(nx, ny, nz);
        nx /= len; ny /= len; nz /= len;
        const i = (y * size + x) * 4;
        data[i] = (nx * 0.5 + 0.5) * 255;
        data[i + 1] = (ny * 0.5 + 0.5) * 255;
        data[i + 2] = (nz * 0.5 + 0.5) * 255;
        data[i + 3] = 255;
      }
    }
    const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.needsUpdate = true;
    this.normalTex = tex;
    return tex;
  }

  /** Drops heavy textures from CPU and GPU memory (called when going below high). */
  releaseHeavy(): void {
    this.normalTex?.dispose();
    this.normalTex = null;
  }
}
