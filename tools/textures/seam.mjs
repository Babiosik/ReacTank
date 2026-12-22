// Seam metric for tileable textures (stage 11).
// Shifting a tile by half its size moves the wrap edge into the middle; a seamless tile then looks like any other
// column there. So the metric is: mean colour jump across the wrap edge / mean jump between neighbouring columns
// (and the same for rows), at full size and at 1/4 size (low-frequency seams: lighting or colour steps). ~1 =
// seamless, a hard seam is several times higher.

/**
 * @param {Uint8Array | Uint8ClampedArray} data RGB(A) bytes, row-major
 * @param {number} w
 * @param {number} h
 * @param {number} ch channels per pixel (3 or 4; alpha is ignored)
 * @returns {number} max(seam ratio along x, along y)
 */
export function seamRatio(data, w, h, ch) {
  const px = (x, y, c) => data[(y * w + x) * ch + c];
  // colX[x] = mean jump between column x and x + 1 (wrapping); colY likewise for rows.
  const colX = new Float64Array(w), colY = new Float64Array(h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const xn = x === w - 1 ? 0 : x + 1;
      const yn = y === h - 1 ? 0 : y + 1;
      for (let c = 0; c < 3; c++) {
        colX[x] += Math.abs(px(x, y, c) - px(xn, y, c)) / h;
        colY[y] += Math.abs(px(x, y, c) - px(x, yn, c)) / w;
      }
    }
  }
  return Math.max(edgeRatio(colX), edgeRatio(colY));
}

/**
 * Wrap-edge jump against the 95th percentile of the interior jumps: smooth content legitimately has columns with a
 * bigger slope than average (a sine edge sits at its steepest point), only a real seam stands out from all of them.
 */
function edgeRatio(cols) {
  const n = cols.length;
  const inner = Array.from(cols.subarray(0, n - 1)).sort((a, b) => a - b);
  const p95 = inner[Math.min(inner.length - 1, Math.floor(inner.length * 0.95))];
  return cols[n - 1] / Math.max(p95, 0.5);
}

/** Box-downscales an RGB(A) image by an integer factor (keeps channels). */
export function downscale(data, w, h, ch, f) {
  const W = Math.floor(w / f), H = Math.floor(h / f);
  const out = new Uint8Array(W * H * ch);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      for (let c = 0; c < ch; c++) {
        let s = 0;
        for (let j = 0; j < f; j++) for (let i = 0; i < f; i++) s += data[((y * f + j) * w + x * f + i) * ch + c];
        out[(y * W + x) * ch + c] = Math.round(s / (f * f));
      }
    }
  }
  return { data: out, w: W, h: H };
}

/** Seam score used by the pipeline: worst of full size and 1/4 size. */
export function seamScore(data, w, h, ch) {
  const small = downscale(data, w, h, ch, 4);
  return Math.max(seamRatio(data, w, h, ch), seamRatio(small.data, small.w, small.h, ch));
}
