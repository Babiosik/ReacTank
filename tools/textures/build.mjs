// Stage 11: packs the chosen texture variants into the game's atlases (see docs/textures.md).
//
//   node tools/textures/build.mjs            uses manifest "chosen" seeds (+ overrides)
//   node tools/textures/build.mjs --preview  textures without a chosen seed take their first seamless variant
//
// Source per texture id, first found wins:
//   1. assets-src/textures/override/<id>.png|webp|jpg  (your own file, any size, must tile)
//   2. assets-src/textures/raw/<id>/<chosen>.png        (the manifest's chosen seed)
// Output:
//   apps/game/public/textures/{env,tank}-{256,512}.webp   albedo as detail (see packages/shared/src/texture/layout.ts)
//   apps/game/public/textures/{env,tank}-512-n.webp       normal maps (high / ultra)
//   packages/shared/src/paint/sdMasks.ts                  3-colour paint masks from the paint_* textures
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { ATLAS_CELLS, ENV_ATLAS, TANK_ATLAS, atlasPad } from '../../packages/shared/src/texture/layout.ts';
import { heightToNormal } from '../../packages/shared/src/texture/normals.ts';
import { loadManifest } from './generate.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
// TEXTURES_SRC: another source folder with the same layout (pipeline tests with placeholder images)
const SRC = process.env.TEXTURES_SRC ?? join(ROOT, 'assets-src', 'textures');
const OUT = join(ROOT, 'apps', 'game', 'public', 'textures');
const MASKS = join(ROOT, 'packages', 'shared', 'src', 'paint', 'sdMasks.ts');
const MASK_TILE = 128; // = PATTERN_TILE in packages/shared/src/paint/patterns.ts
const preview = process.argv.includes('--preview');

/**
 * Source images of a texture, keyed `<id>` for the first chosen variant and `<id>_2`, `<id>_3`... for further ones
 * ("chosen" may be one seed or a list: env `_2` layers = alternate patches, paint `_2`... = extra patterns).
 * An override file `override/<key>.png` replaces that key's seed.
 * @returns {{ key: string, file: string, from: string }[]}
 */
function sourcesOf(t) {
  const dir = join(SRC, 'raw', t.id);
  let seeds = t.chosen == null ? [] : [t.chosen].flat();
  if (!seeds.length && preview) seeds = t.seeds.filter((s) => existsSync(join(dir, `${s}.png`))).slice(0, 1);
  const out = [];
  for (let i = 0; i < Math.max(1, seeds.length); i++) {
    const key = i === 0 ? t.id : `${t.id}_${i + 1}`;
    const over = ['png', 'webp', 'jpg', 'jpeg'].map((ext) => join(SRC, 'override', `${key}.${ext}`)).find(existsSync);
    const seed = seeds[i];
    if (over) out.push({ key, file: over, from: 'override' });
    else if (seed != null && existsSync(join(dir, `${seed}.png`))) out.push({ key, file: join(dir, `${seed}.png`), from: `seed ${seed}` });
  }
  return out;
}

/**
 * Shrinks a tileable image to size x size and keeps it tileable: the image is laid out 3 x 3, resized to 3 x size
 * and the middle tile cut out, so the resampling filter sees the wrapped neighbours at every edge.
 * @returns {Promise<Float32Array>} linear RGB, size * size * 3
 */
async function seamlessResize(file, size) {
  const img = sharp(file).removeAlpha();
  const { width: w, height: h } = await img.metadata();
  const src = await img.png().toBuffer();
  const tiled = await sharp({ create: { width: w * 3, height: h * 3, channels: 3, background: '#000' } })
    .composite([...Array(9).keys()].map((k) => ({ input: src, left: (k % 3) * w, top: Math.floor(k / 3) * h })))
    .png()
    .toBuffer();
  const { data, info } = await sharp(tiled)
    .resize(size * 3, size * 3, { kernel: 'lanczos3', fit: 'fill' })
    .extract({ left: size, top: size, width: size, height: size })
    .removeAlpha() // composite() adds an alpha channel: reading RGBA as RGB shifted every pixel (4 px column stripes)
    .raw()
    .toBuffer({ resolveWithObject: true });
  if (info.channels !== 3) throw new Error(`${file}: expected 3 channels, got ${info.channels}`);
  const out = new Float32Array(size * size * 3);
  for (let i = 0; i < out.length; i++) out[i] = toLinear(data[i] / 255);
  return out;
}

const toLinear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

/** Separable box blur with wrap-around, `passes` times (≈ gaussian), one channel of an interleaved buffer. */
function blurWrap(src, size, ch, c, radius, passes) {
  let a = new Float32Array(size * size);
  for (let i = 0; i < a.length; i++) a[i] = src[i * ch + c];
  let b = new Float32Array(size * size);
  const n = radius * 2 + 1;
  for (let p = 0; p < passes; p++) {
    for (const horizontal of [true, false]) {
      for (let line = 0; line < size; line++) {
        const at = (k) => (horizontal ? line * size + ((k + size) % size) : ((k + size) % size) * size + line);
        let s = 0;
        for (let k = -radius; k <= radius; k++) s += a[at(k)];
        for (let k = 0; k < size; k++) {
          b[at(k)] = s / n;
          s += a[at(k + radius + 1)] - a[at(k - radius)];
        }
      }
      [a, b] = [b, a];
    }
  }
  return a;
}

/**
 * Albedo -> detail: removes most of the low-frequency light baked in by SD (divides by a wide blur, keeping a
 * quarter of it so big patches still read), then scales every channel to mean 0.5 and limits the contrast so the
 * brightest pixels stay below 1 (detail * 2 <= 2x the vertex color).
 */
function toDetail(rgb, size) {
  const out = new Float32Array(rgb.length);
  for (let c = 0; c < 3; c++) {
    const blur = blurWrap(rgb, size, 3, c, Math.max(2, Math.round(size / 10)), 3);
    let mean = 0;
    for (let i = 0; i < size * size; i++) mean += rgb[i * 3 + c];
    mean = Math.max(mean / (size * size), 1e-4);
    for (let i = 0; i < size * size; i++) {
      const low = Math.max(blur[i], 1e-4) ** 0.75 * mean ** 0.25;
      out[i * 3 + c] = rgb[i * 3 + c] / low;
    }
    let m2 = 0;
    for (let i = 0; i < size * size; i++) m2 += out[i * 3 + c];
    m2 /= size * size;
    for (let i = 0; i < size * size; i++) out[i * 3 + c] = (out[i * 3 + c] / m2) * 0.5;
  }
  const sorted = Array.from(out).sort((x, y) => x - y);
  const hi = sorted[Math.floor(sorted.length * 0.995)];
  const lo = sorted[Math.floor(sorted.length * 0.005)];
  const k = Math.min(1, 0.47 / Math.max(hi - 0.5, 1e-3), 0.47 / Math.max(0.5 - lo, 1e-3));
  for (let i = 0; i < out.length; i++) out[i] = Math.min(1, Math.max(0, 0.5 + (out[i] - 0.5) * k));
  return out;
}

/** Normal map of a detail tile: height = luminance (lightly blurred), the shared generator. */
function toNormal(detail, size) {
  const lum = new Float32Array(size * size * 3);
  for (let i = 0; i < size * size; i++) {
    const y = 0.2126 * detail[i * 3] + 0.7152 * detail[i * 3 + 1] + 0.0722 * detail[i * 3 + 2];
    lum[i * 3] = lum[i * 3 + 1] = lum[i * 3 + 2] = y;
  }
  const h = blurWrap(lum, size, 3, 0, 1, 1);
  return heightToNormal(h, size, size, 3 * (size / 256));
}

/** Writes an inner tile (RGB floats 0..1 or RGBA bytes) into an atlas cell with a wrapped border. */
function blit(atlas, atlasW, cell, col, row, inner, tile, rgba) {
  const pad = atlasPad(cell);
  for (let y = 0; y < cell; y++) {
    for (let x = 0; x < cell; x++) {
      const sx = (((x - pad) % inner) + inner) % inner;
      const sy = (((y - pad) % inner) + inner) % inner;
      const o = ((row * cell + y) * atlasW + col * cell + x) * 4;
      const s = sy * inner + sx;
      if (rgba) {
        atlas[o] = tile[s * 4];
        atlas[o + 1] = tile[s * 4 + 1];
        atlas[o + 2] = tile[s * 4 + 2];
      } else {
        atlas[o] = Math.round(tile[s * 3] * 255);
        atlas[o + 1] = Math.round(tile[s * 3 + 1] * 255);
        atlas[o + 2] = Math.round(tile[s * 3 + 2] * 255);
      }
      atlas[o + 3] = 255;
    }
  }
}

async function writeWebp(file, data, w, h) {
  await sharp(data, { raw: { width: w, height: h, channels: 4 } }).removeAlpha().webp({ quality: 90, effort: 6 }).toFile(file);
  return `${file.slice(ROOT.length + 1).replace(/\\/g, '/')} ${(statSync(file).size / 1024).toFixed(0)} KB`;
}

async function buildAtlas(layout, byId) {
  const lines = [];
  for (const cell of ATLAS_CELLS) {
    const inner = cell - 2 * atlasPad(cell);
    const W = layout.cols * cell;
    const H = layout.rows * cell;
    const albedo = new Uint8Array(W * H * 4).fill(128);
    const normals = cell === 512 ? new Uint8Array(W * H * 4) : null;
    if (normals) for (let i = 0; i < W * H; i++) normals.set([128, 128, 255, 255], i * 4);
    for (const [i, id] of layout.layers.entries()) {
      // an alternate layer (`wall_top_2`) without its own variant repeats the main one: patches then just vanish
      const src = byId.get(id) ?? byId.get(id.replace(/_\d+$/, ''));
      if (!src) continue;
      const detail = toDetail(await seamlessResize(src.file, inner), inner);
      const col = i % layout.cols, row = Math.floor(i / layout.cols);
      blit(albedo, W, cell, col, row, inner, detail, false);
      if (normals) blit(normals, W, cell, col, row, inner, toNormal(detail, inner), true);
    }
    lines.push(await writeWebp(join(OUT, `${layout.stem}-${cell}.webp`), albedo, W, H));
    if (normals) lines.push(await writeWebp(join(OUT, `${layout.stem}-${cell}-n.webp`), normals, W, H));
  }
  return lines;
}

/**
 * Paint mask: the image shrunk to the pattern tile, its colours clustered into 3 (k-means), the most common
 * cluster = primary (0), then secondary (1), accent (2); a 3 x 3 majority filter removes speckles, except the
 * accent with `keepDots` (manifest: small sparse motifs such as stars would vanish).
 * `luma: [t1, t2]` (manifest, linear luminance 0..1) replaces the clustering for two-tone images (light motifs on a
 * dark ground): below t1 = primary, up to t2 = secondary, above = accent.
 * @returns {Promise<Uint8Array>} n * n colour indices
 */
export async function toMask(file, { keepDots = false, luma = null, accentSat = null } = {}) {
  const n = MASK_TILE;
  const rgb = await seamlessResize(file, n);
  const px = (i) => [rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2]];
  const lum = (p) => 0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2];
  if (luma) return majority(Uint8Array.from({ length: n * n }, (_, i) => (lum(px(i)) < luma[0] ? 0 : lum(px(i)) < luma[1] ? 1 : 2)), keepDots);
  // `accentSat` (manifest, HSV saturation 0..1): colourful pixels (yellow flashes on grey clouds) are the accent,
  // the rest is clustered into primary / secondary
  const sat = (p) => (Math.max(...p) ? (Math.max(...p) - Math.min(...p)) / Math.max(...p) : 0);
  const fixed = accentSat === null ? null : Uint8Array.from({ length: n * n }, (_, i) => (sat(px(i)) > accentSat ? 1 : 0));
  const k = fixed ? 2 : 3;
  const order = [...Array(n * n).keys()].filter((i) => !fixed?.[i]).sort((a, b) => lum(px(a)) - lum(px(b)));
  const qs = k === 3 ? [0.17, 0.5, 0.83] : [0.25, 0.75];
  let centers = qs.map((q) => px(order[Math.floor(order.length * q)] ?? 0));
  const label = new Uint8Array(n * n);
  for (let it = 0; it < 12; it++) {
    const sum = centers.map(() => [0, 0, 0, 0]);
    for (let i = 0; i < n * n; i++) {
      if (fixed?.[i]) continue;
      const p = px(i);
      let best = 0, bd = Infinity;
      centers.forEach((c, k) => {
        const d = (p[0] - c[0]) ** 2 + (p[1] - c[1]) ** 2 + (p[2] - c[2]) ** 2;
        if (d < bd) (bd = d), (best = k);
      });
      label[i] = best;
      sum[best][0] += p[0], sum[best][1] += p[1], sum[best][2] += p[2], sum[best][3]++;
    }
    centers = sum.map((s, k) => (s[3] ? [s[0] / s[3], s[1] / s[3], s[2] / s[3]] : centers[k]));
  }
  const ids = [...Array(k).keys()];
  const counts = ids.map((c) => label.filter((l, i) => l === c && !fixed?.[i]).length);
  const rank = ids.sort((a, b) => counts[b] - counts[a]);
  const remap = new Uint8Array(3);
  rank.forEach((c, r) => (remap[c] = r));
  return majority(label.map((l, i) => (fixed?.[i] ? 2 : remap[l])), keepDots);
}

/** 3 x 3 majority filter with wrap-around (speckles out); `keepDots` keeps every accent pixel. */
function majority(idx, keepDots) {
  const n = MASK_TILE;
  const mask = new Uint8Array(n * n);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const votes = [0, 0, 0];
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) votes[idx[((y + dy + n) % n) * n + ((x + dx + n) % n)]]++;
      const own = idx[y * n + x];
      mask[y * n + x] = votes[own] >= 3 || (keepDots && own === 2) ? own : votes.indexOf(Math.max(...votes));
    }
  }
  return mask;
}

/** 2 bits per pixel, base64 (decoded by sdMask in patterns.ts). */
export function packMask(mask) {
  const n = MASK_TILE;
  const packed = Buffer.alloc((n * n) / 4);
  for (let i = 0; i < n * n; i++) packed[i >> 2] |= mask[i] << ((i & 3) * 2);
  return packed.toString('base64');
}

async function buildMasks(m) {
  const entries = [];
  // pattern id = the texture's "pattern" (default: id without paint_), extra variants get _2, _3... (patterns.ts)
  for (const t of m.textures.filter((x) => x.group === 'paint')) {
    const base = t.pattern ?? t.id.replace(/^paint_/, '');
    for (const src of sourcesOf(t)) entries.push(`  ${src.key.replace(t.id, base)}: '${packMask(await toMask(src.file, t))}',`);
  }
  writeFileSync(
    MASKS,
    `// GENERATED by tools/textures/build.mjs from the paint_* textures (stage 11); do not edit by hand.\n` +
      `// ${MASK_TILE} x ${MASK_TILE} colour indices (0 primary, 1 secondary, 2 accent), 2 bits per pixel, base64.\n` +
      `export const SD_MASKS: Readonly<Record<string, string>> = {\n${entries.join('\n')}${entries.length ? '\n' : ''}};\n`,
  );
  return `${MASKS.slice(ROOT.length + 1).replace(/\\/g, '/')}: ${entries.length} masks`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();

async function main() {
  const m = loadManifest();
  mkdirSync(OUT, { recursive: true });
  const byId = new Map();
  for (const t of m.textures) {
    const srcs = sourcesOf(t);
    console.log(`${t.id.padEnd(18)} ${srcs.length ? srcs.map((s) => `${s.key}: ${s.from}`).join(', ') : 'MISSING (choose a seed or add an override)'}`);
    for (const s of srcs) byId.set(s.key, s);
  }
  const lines = [...(await buildAtlas(ENV_ATLAS, byId)), ...(await buildAtlas(TANK_ATLAS, byId)), await buildMasks(m)];
  for (const l of lines) console.log(l);
  if (existsSync(join(SRC, 'override'))) console.log(`overrides: ${readdirSync(join(SRC, 'override')).join(', ') || 'none'}`);
}
