import * as THREE from 'three';

/**
 * Procedural sky for medium+ (stage 11, no image files): a small equirectangular canvas, zenith blue fading to a
 * warm haze at the horizon (= the fog color, so far terrain melts into it) and soft clouds from wrapping value
 * noise. Built once (~512 x 256, a few ms) and kept; low keeps the flat background color (one draw call less).
 */
export const SKY_HORIZON = 0xa9c4dc;
const ZENITH = new THREE.Color(0x6f98c4);
const HAZE = new THREE.Color(0xc9d6dc);
const CLOUD = new THREE.Color(0xf4f2ec);

let cached: THREE.CanvasTexture | null = null;

export function skyTexture(): THREE.CanvasTexture {
  if (cached) return cached;
  const W = 512, H = 256;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(W, H);
  const horizon = new THREE.Color(SKY_HORIZON);
  const c = new THREE.Color();
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  // wrapping value-noise octaves (x wraps around the sky, y does not need to)
  const octaves = [16, 8, 4].map((cells) => ({ cells, grid: Array.from({ length: cells * cells }, rnd) }));
  const noise = (u: number, v: number) => {
    let s = 0, a = 0.55;
    for (const { cells, grid } of octaves) {
      const x = u * cells, y = v * cells;
      const x0 = Math.floor(x), y0 = Math.floor(y);
      const tx = x - x0, ty = y - y0;
      const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
      const at = (i: number, j: number) => grid[(((j % cells) + cells) % cells) * cells + (((i % cells) + cells) % cells)]!;
      const top = at(x0, y0) + (at(x0 + 1, y0) - at(x0, y0)) * sx;
      const bot = at(x0, y0 + 1) + (at(x0 + 1, y0 + 1) - at(x0, y0 + 1)) * sx;
      s += a * (top + (bot - top) * sy);
      a *= 0.5;
    }
    return s / 0.9625;
  };
  for (let y = 0; y < H; y++) {
    // v: 0 = zenith, 0.5 = horizon, 1 = nadir (below the horizon stays horizon colour, under the map anyway)
    const v = y / (H - 1);
    const up = Math.max(0, 1 - v * 2); // 1 at zenith, 0 at horizon
    for (let x = 0; x < W; x++) {
      c.copy(horizon).lerp(ZENITH, Math.pow(up, 0.7));
      c.lerp(HAZE, Math.max(0, 1 - up * 6) * 0.35 * (v <= 0.5 ? 1 : 0));
      if (up > 0.04) {
        const n = noise(x / W, (y / H) * 2);
        const cloud = Math.min(1, Math.max(0, (n - 0.55) * 3.2)) * Math.min(1, (up - 0.04) * 5) * 0.75;
        c.lerp(CLOUD, cloud);
      }
      const i = (y * W + x) * 4;
      img.data[i] = c.r * 255;
      img.data[i + 1] = c.g * 255;
      img.data[i + 2] = c.b * 255;
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  cached = tex;
  return tex;
}
