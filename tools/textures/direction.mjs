// Directionality metric for paint patterns (stage 12 paint rework).
// Global structure tensor of the luminance gradients: J = Σ [gx², gx·gy; gx·gy, gy²] over the wrapped tile. Its
// coherence (λ1 − λ2) / (λ1 + λ2) is 0 when the edges point every which way (blotches, swirls, clouds) and 1 when
// they all share one orientation (parallel stripes, grass blades), whatever that orientation is — horizontal,
// vertical or diagonal, which a plain x / y energy ratio would miss. Measured at a fine and a coarse size (thin
// strokes and wide bands), the score is the larger one. Pure: RGB(A) bytes in, number out.

/**
 * @param {Uint8Array | Uint8ClampedArray} data RGB(A) bytes, row-major, square or not
 * @param {number} w
 * @param {number} h
 * @param {number} ch channels per pixel (3 or 4; alpha is ignored)
 * @returns {{ coherence: number, angle: number }} coherence 0..1, dominant edge-normal angle in degrees (-90..90)
 */
export function structureTensor(data, w, h, ch) {
  const lum = new Float64Array(w * h);
  for (let i = 0; i < w * h; i++) lum[i] = 0.2126 * data[i * ch] + 0.7152 * data[i * ch + 1] + 0.0722 * data[i * ch + 2];
  let xx = 0, yy = 0, xy = 0;
  for (let y = 0; y < h; y++) {
    const yp = (y + 1) % h, ym = (y + h - 1) % h;
    for (let x = 0; x < w; x++) {
      const xp = (x + 1) % w, xm = (x + w - 1) % w;
      const gx = lum[y * w + xp] - lum[y * w + xm];
      const gy = lum[yp * w + x] - lum[ym * w + x];
      xx += gx * gx;
      yy += gy * gy;
      xy += gx * gy;
    }
  }
  const tr = xx + yy;
  if (tr < 1e-9) return { coherence: 0, angle: 0 };
  const coherence = Math.sqrt((xx - yy) ** 2 + 4 * xy * xy) / tr;
  const angle = (0.5 * Math.atan2(2 * xy, xx - yy) * 180) / Math.PI;
  return { coherence, angle };
}

/** Box-downscale by an integer factor (wrapped tile stays wrapped). */
function shrink(data, w, h, ch, f) {
  const W = Math.floor(w / f), H = Math.floor(h / f);
  const out = new Float64Array(W * H * 3);
  for (let y = 0; y < H * f; y++) {
    for (let x = 0; x < W * f; x++) {
      const o = (Math.floor(y / f) * W + Math.floor(x / f)) * 3;
      for (let c = 0; c < 3; c++) out[o + c] += data[(y * w + x) * ch + c] / (f * f);
    }
  }
  return { data: out, w: W, h: H };
}

/**
 * Directionality score of a tile: max coherence at ~256 px and ~64 px.
 * Calibrated on the stage 11 paints: blotchy camo ≈ 0.02–0.15, tiger stripes / grass strokes ≥ 0.3.
 * @returns {number} 0..1
 */
export function directionScore(data, w, h, ch) {
  let best = 0;
  for (const size of [256, 64]) {
    const f = Math.max(1, Math.round(Math.min(w, h) / size));
    const s = shrink(data, w, h, ch, f);
    best = Math.max(best, structureTensor(s.data, s.w, s.h, 3).coherence);
  }
  return best;
}

// CLI: `node tools/textures/direction.mjs [paint ids…]` prints the score of every raw variant (calibration).
const { fileURLToPath } = await import('node:url');
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { existsSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { default: sharp } = await import('sharp');
  const { loadManifest, RAW } = await import('./generate.mjs');
  const only = process.argv.slice(2);
  for (const t of loadManifest().textures.filter((x) => x.group === 'paint' && (!only.length || only.includes(x.id)))) {
    const out = [];
    for (const seed of t.seeds) {
      for (const suf of ['', '.seam', '.dir']) {
        const f = join(RAW, t.id, `${seed}${suf}.png`);
        if (!existsSync(f)) continue;
        const { data, info } = await sharp(f).removeAlpha().raw().toBuffer({ resolveWithObject: true });
        out.push(`${seed}${suf} ${directionScore(data, info.width, info.height, info.channels).toFixed(2)}`);
      }
    }
    console.log(`${t.id.padEnd(18)} ${out.join(' · ')}`);
  }
}
