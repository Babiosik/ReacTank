// Stage 11: texture candidates from a local ComfyUI + SDXL (see docs/textures.md).
//
//   node tools/textures/generate.mjs                 all textures, every seed in the manifest (existing files are kept)
//   node tools/textures/generate.mjs grass dirt      only these ids
//   node tools/textures/generate.mjs --force grass   regenerate even if the raw file exists
//   node tools/textures/generate.mjs --sheet         only rebuild docs/textures-candidates.png
//   COMFY_URL=http://127.0.0.1:8188 (default)
//
// Raw outputs: assets-src/textures/raw/<id>/<seed>.png (gitignored). A variant whose seam score (seam.mjs) is above
// manifest.seamMaxRatio is renamed to <seed>.seam.png and left out of the contact sheet; while a texture has fewer
// than 4 seamless variants, new seeds (last + 1) are tried, up to 4 extra, and appended to the manifest.
// A texture with "maxDirection" (paints that must not look striped) also drops variants whose directionality
// (direction.mjs, structure-tensor coherence 0..1) is above it: <seed>.dir.png, up to 12 extra seeds.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { directionScore } from './direction.mjs';
import { seamScore } from './seam.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const MANIFEST = join(HERE, 'manifest.json');
export const RAW = join(ROOT, 'assets-src', 'textures', 'raw');
const SHEET = join(ROOT, 'docs', 'textures-candidates.png');
const COMFY = (process.env.COMFY_URL ?? 'http://127.0.0.1:8188').replace(/\/$/, '');
const VARIANTS = 4;
const MAX_EXTRA = 4;

const args = process.argv.slice(2);
const force = args.includes('--force');
const sheetOnly = args.includes('--sheet');
const only = args.filter((a) => !a.startsWith('--'));

export function loadManifest() {
  return JSON.parse(readFileSync(MANIFEST, 'utf8'));
}

/** Writes the manifest back with one texture per line (diff-friendly). */
export function saveManifest(m) {
  const { textures, ...head } = m;
  const lines = JSON.stringify(head, null, 2).replace(/\n}$/, '');
  const tex = textures.map((t) => '    ' + JSON.stringify(t).replace(/","/g, '", "').replace(/,"/g, ', "').replace(/":/g, '": ')).join(',\n');
  writeFileSync(MANIFEST, `${lines},\n  "textures": [\n${tex}\n  ]\n}\n`);
}

async function getJson(path, init) {
  const r = await fetch(COMFY + path, init);
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status} ${await r.text()}`);
  return r.json();
}

/** Checks the checkpoint and the seamless nodes; returns the `tiling` option to use. */
async function preflight(m) {
  let info;
  try {
    info = await getJson('/object_info');
  } catch (e) {
    throw new Error(`ComfyUI is not reachable at ${COMFY} (${e.message})`);
  }
  const ckpts = info.CheckpointLoaderSimple.input.required.ckpt_name[0];
  if (!ckpts.includes(m.checkpoint)) {
    throw new Error(`checkpoint "${m.checkpoint}" not found in ComfyUI; available: ${ckpts.join(', ')}`);
  }
  for (const node of ['SeamlessTile', 'CircularVAEDecode']) {
    if (!info[node]) throw new Error(`ComfyUI node ${node} is missing: install the ComfyUI-seamless-tiling custom nodes and restart ComfyUI`);
  }
  const opts = info.SeamlessTile.input.required.tiling[0];
  return opts.includes(m.defaults.tiling) ? m.defaults.tiling : opts.find((o) => /enable|both/i.test(o)) ?? opts[0];
}

function fill(template, values) {
  const walk = (v) => {
    if (typeof v === 'string') {
      const whole = /^\{\{(\w+)\}\}$/.exec(v);
      if (whole) return values[whole[1]];
      return v.replace(/\{\{(\w+)\}\}/g, (_, k) => String(values[k]));
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).filter(([k]) => k !== '_comment').map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(template);
}

async function render(m, t, seed, tiling) {
  const template = JSON.parse(readFileSync(join(HERE, 'workflow.json'), 'utf8'));
  const d = { ...m.defaults, ...t.params };
  const graph = fill(template, {
    CHECKPOINT: m.checkpoint,
    TILING: tiling,
    PROMPT: `${t.style ?? m.style}, ${t.prompt}`, // `style` per texture overrides the global one
    NEGATIVE: t.negative ? `${m.negative}, ${t.negative}` : m.negative,
    SIZE: d.size,
    SEED: seed,
    STEPS: d.steps,
    CFG: d.cfg,
    SAMPLER: d.sampler,
    SCHEDULER: d.scheduler,
    PREFIX: `tanks/${t.id}_${seed}`,
  });
  const { prompt_id: id } = await getJson('/prompt', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: graph, client_id: 'tanks-textures' }),
  });
  for (;;) {
    await new Promise((r) => setTimeout(r, 1000));
    const h = (await getJson(`/history/${id}`))[id];
    if (!h) continue;
    if (h.status?.status_str === 'error') throw new Error(`${t.id} seed ${seed}: ComfyUI error ${JSON.stringify(h.status.messages?.at(-1))}`);
    const img = Object.values(h.outputs ?? {}).flatMap((o) => o.images ?? [])[0];
    if (!img) continue;
    const q = new URLSearchParams({ filename: img.filename, subfolder: img.subfolder, type: img.type });
    const r = await fetch(`${COMFY}/view?${q}`);
    return Buffer.from(await r.arrayBuffer());
  }
}

export async function scoreFile(file) {
  const { data, info } = await sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return seamScore(data, info.width, info.height, info.channels);
}

/** Directionality of an image file (direction.mjs): 0 = no dominant orientation, 1 = parallel stripes. */
export async function directionOfFile(file) {
  const { data, info } = await sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return directionScore(data, info.width, info.height, info.channels);
}

/** Seamless variants of a texture, in manifest seed order: [{ seed, file }]. */
function variants(t) {
  const dir = join(RAW, t.id);
  return t.seeds.map((seed) => ({ seed, file: join(dir, `${seed}.png`) })).filter((v) => existsSync(v.file));
}

async function generate(m) {
  const tiling = await preflight(m);
  console.log(`ComfyUI ok, checkpoint ${m.checkpoint}, tiling "${tiling}"`);
  for (const t of m.textures) {
    if (only.length && !only.includes(t.id)) continue;
    const dir = join(RAW, t.id);
    mkdirSync(dir, { recursive: true });
    let extra = 0;
    for (let i = 0; i < t.seeds.length; i++) {
      const seed = t.seeds[i];
      const file = join(dir, `${seed}.png`);
      const seamFile = join(dir, `${seed}.seam.png`);
      const dirFile = join(dir, `${seed}.dir.png`);
      if (force || !(existsSync(file) || existsSync(seamFile) || existsSync(dirFile))) {
        const t0 = Date.now();
        writeFileSync(file, await render(m, t, seed, tiling));
        const s = await scoreFile(file);
        const ok = s <= m.seamMaxRatio;
        const d = t.maxDirection ? await directionOfFile(file) : 0;
        const straight = d <= (t.maxDirection ?? 1);
        if (!ok) renameSync(file, seamFile);
        else if (!straight) renameSync(file, dirFile);
        const dirLog = t.maxDirection ? `, direction ${d.toFixed(2)}${straight ? '' : ' REJECTED'}` : '';
        console.log(`${t.id} ${seed}: seam ${s.toFixed(2)}${ok ? '' : ' REJECTED'}${dirLog} (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
      }
      if (i === t.seeds.length - 1 && variants(t).length < VARIANTS && extra < (t.maxDirection ? 12 : MAX_EXTRA)) {
        t.seeds.push(Math.max(...t.seeds) + 1);
        extra++;
        saveManifest(m);
      }
    }
  }
}

function esc(s) {
  return s.replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[c]);
}

/** Contact sheet: one row per texture, each cell = the variant tiled 2x2 (seams would show) + "#n seed". */
async function sheet(m) {
  const CELL = 256, LABEL = 150, CAP = 22, PAD = 8;
  const rows = m.textures.map((t) => ({ t, v: variants(t).slice(0, VARIANTS + MAX_EXTRA) }));
  const cols = Math.max(VARIANTS, ...rows.map((r) => r.v.length));
  const W = LABEL + cols * (CELL + PAD) + PAD;
  const RH = CELL + CAP + PAD;
  const H = rows.length * RH + PAD;
  const layers = [];
  let svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><style>text{font:600 15px sans-serif;fill:#eee}</style>`;
  for (const [ri, { t, v }] of rows.entries()) {
    const y = PAD + ri * RH;
    svg += `<text x="10" y="${y + CELL / 2}">${esc(t.id)}</text><text x="10" y="${y + CELL / 2 + 20}" style="font-size:12px;fill:#999">${t.group}${t.chosen ? ` · chosen ${[t.chosen].flat().join(", ")}` : ''}</text>`;
    if (!v.length) svg += `<text x="${LABEL}" y="${y + CELL / 2}" style="fill:#f88">no seamless variants yet</text>`;
    for (const [ci, { seed, file }] of v.entries()) {
      const x = LABEL + ci * (CELL + PAD);
      const half = await sharp(file).resize(CELL / 2, CELL / 2, { kernel: 'lanczos3' }).png().toBuffer();
      const tiled = await sharp({ create: { width: CELL, height: CELL, channels: 3, background: '#000' } })
        .composite([0, 1, 2, 3].map((k) => ({ input: half, left: (k % 2) * (CELL / 2), top: Math.floor(k / 2) * (CELL / 2) })))
        .png()
        .toBuffer();
      layers.push({ input: tiled, left: x, top: y });
      const mark = [t.chosen].flat().includes(seed) ? ' ✔' : '';
      svg += `<text x="${x}" y="${y + CELL + 17}">#${ci + 1}  (seed ${seed})${mark}</text>`;
    }
  }
  svg += '</svg>';
  await sharp({ create: { width: W, height: H, channels: 3, background: '#222' } })
    .composite([...layers, { input: Buffer.from(svg), left: 0, top: 0 }])
    .png({ compressionLevel: 9 })
    .toFile(SHEET);
  console.log(`contact sheet: ${SHEET} (${W}x${H})`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const m = loadManifest();
  try {
    if (!sheetOnly) await generate(m);
    await sheet(m);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
