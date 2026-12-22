// Screenshots of the hull / turret sheet (apps/game/silhouettes.html) into docs/:
// silhouettes.png (low preset colors) and silhouettes-bw.png (black shapes on white).
// Needs the game dev server: `pnpm dev`, then `node scripts/silhouettes.mjs [http://localhost:5173]`.
import { fileURLToPath } from 'node:url';
import { gameUrl, launch } from './playwright.mjs';

const docs = fileURLToPath(new URL('../docs/', import.meta.url));
const browser = await launch();
const page = await browser.newPage({ viewport: { width: 2000, height: 1000 } });
for (const [query, file] of [['', 'silhouettes.png'], ['?bw', 'silhouettes-bw.png']]) {
  await page.goto(`${gameUrl()}/silhouettes.html${query}`);
  await page.waitForSelector('body[data-ready="1"]');
  await page.locator('#sheet').screenshot({ path: docs + file });
  console.log(`docs/${file}`);
}
await browser.close();
