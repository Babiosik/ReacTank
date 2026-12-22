// Paint pattern candidates for choosing a seed: every seed of the given paint textures, the raw Stable Diffusion
// image next to the 3-colour mask build.mjs would make (tiled 2 x 2, in the colours of the paint that uses it),
// labelled with the directionality score (direction.mjs; ✗ = above the texture's maxDirection).
//
//   node tools/textures/paint-candidates.mjs paint_kalyna paint_night paint_sunflower   -> docs/paints-candidates.png
//
// Also writes apps/game/dev-data/paint-candidates.json (gitignored): the masks for the tank sheet
// `paints.html?candidates` (`node scripts/paints-check.mjs --candidates`, every candidate on two hulls).
// Pick a seed: manifest "chosen", then `node tools/textures/build.mjs`.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { DEFAULT_PAINTS } from '../../packages/shared/src/config/paints.ts';
import { packMask, toMask } from './build.mjs';
import { directionOfFile, loadManifest } from './generate.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const RAW = join(process.env.TEXTURES_SRC ?? join(ROOT, 'assets-src', 'textures'), 'raw');
const OUT = join(ROOT, 'docs', 'paints-candidates.png');
const JSON_OUT = join(ROOT, 'apps', 'game', 'dev-data', 'paint-candidates.json');
const T = 256;
const ids = process.argv.slice(2);
const textures = loadManifest().textures.filter((t) => t.group === 'paint' && (!ids.length || ids.includes(t.id)));
const comps = [];
const json = [];
let svg = '';
let r = 0;
for (const t of textures) {
  const pattern = t.pattern ?? t.id.replace(/^paint_/, '');
  const paint = Object.values(DEFAULT_PAINTS).find((p) => p.pattern === pattern) ?? { id: null, primary: 0x808080, secondary: 0x404040, accent: 0xe0e0e0 };
  const cols = [paint.primary, paint.secondary, paint.accent];
  const files = t.seeds.map((seed) => ({ seed, file: join(RAW, t.id, `${seed}.png`) })).filter((v) => existsSync(v.file));
  for (const [i, { seed, file }] of files.entries()) {
    const c = i % 4;
    if (i && !c) r++;
    comps.push({ input: await sharp(file).resize(T, T).png().toBuffer(), left: c * T * 2, top: r * (T + 24) + 24 });
    const m = await toMask(file, t);
    const px = Buffer.alloc(T * T * 3);
    for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) {
      const col = cols[m[(y % 128) * 128 + (x % 128)]];
      px.set([col >> 16, (col >> 8) & 255, col & 255], (y * T + x) * 3);
    }
    comps.push({ input: await sharp(px, { raw: { width: T, height: T, channels: 3 } }).png().toBuffer(), left: c * T * 2 + T, top: r * (T + 24) + 24 });
    const dir = await directionOfFile(file);
    const bad = t.maxDirection && dir > t.maxDirection ? ' ✗' : '';
    const chosen = [t.chosen].flat().includes(seed) ? ' ✓ chosen' : '';
    svg += `<text x="${c * T * 2 + 6}" y="${r * (T + 24) + 18}">${t.id} ${seed} · dir ${dir.toFixed(2)}${bad}${chosen}</text>`;
    if (paint.id) json.push({ paint: paint.id, label: `#${i + 1} (${seed}) dir ${dir.toFixed(2)}`, mask: packMask(m) });
  }
  r++;
}
const W = T * 8;
const H = r * (T + 24);
const labels = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><style>text{font:600 15px sans-serif;fill:#eee}</style>${svg}</svg>`);
await sharp({ create: { width: W, height: H, channels: 3, background: '#222' } }).composite([...comps, { input: labels, left: 0, top: 0 }]).png().toFile(OUT);
mkdirSync(dirname(JSON_OUT), { recursive: true });
writeFileSync(JSON_OUT, JSON.stringify(json));
console.log(OUT);
console.log(`${JSON_OUT}: ${json.length} candidates`);
