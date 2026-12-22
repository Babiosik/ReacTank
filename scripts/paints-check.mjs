// Screenshot of the paint sheet (apps/game/paints.html): every paint on three hulls, medium preset.
// Needs the game dev server: `pnpm dev`, then `node scripts/paints-check.mjs [out.png] [http://localhost:5173]`
// (default docs/paints-check.png). Compare it before / after a change to the paint mapping or the masks.
// `--candidates`: the seed candidates of tools/textures/paint-candidates.mjs instead, each on two hulls.
import { fileURLToPath } from 'node:url';
import { gameUrl, launch } from './playwright.mjs';

const candidates = process.argv.includes('--candidates');
const out = process.argv.slice(2).find((a) => !a.startsWith('http') && !a.startsWith('--')) ?? fileURLToPath(new URL('../docs/paints-check.png', import.meta.url));
const browser = await launch();
const page = await browser.newPage({ viewport: { width: 1800, height: 1300 } });
await page.goto(`${gameUrl()}/paints.html${candidates ? '?candidates' : ''}`);
await page.waitForSelector('body[data-ready="1"]', { timeout: 20000 });
await page.locator('#sheet').screenshot({ path: out });
console.log(out);
await browser.close();
