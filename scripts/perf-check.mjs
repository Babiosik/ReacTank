// Performance check (stage 10b): offline sandbox 5x5 with every tank on the heaviest models (Тур / Отаман,
// M3), CPU throttled 6x, 1280x720. Prints FPS, frame times, draw calls and triangles per frame and fails
// when the budget from CLAUDE.md breaks (<= 100 draw calls, <= 80k triangles, >= 30 FPS on average).
// Needs the game dev server: `pnpm dev`, then `node scripts/perf-check.mjs [http://localhost:5173] [--quality=low]
// [--shot=docs/x.png]` (a screenshot after the run). Also prints the JS heap and GPU texture / geometry counts.
import { gameUrl, launch } from './playwright.mjs';

const quality = (process.argv.find((a) => a.startsWith('--quality=')) ?? '--quality=low').split('=')[1];
const shot = process.argv.find((a) => a.startsWith('--shot='))?.slice(7);
const browser = await launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
// the settings store (localStorage) picks the preset before the battle starts
await page.addInitScript((q) => {
  try {
    const key = 'tanks.settings';
    const cur = JSON.parse(localStorage.getItem(key) ?? '{}');
    localStorage.setItem(key, JSON.stringify({ ...cur, graphics: { ...cur.graphics, quality: q } }));
  } catch {
    /* private mode */
  }
}, quality);
const cdp = await page.context().newCDPSession(page);
await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });
await page.goto(`${gameUrl()}/?offline&map=sandbox&seed=7&gear=tur,otaman`);
await page.waitForFunction(() => '__tanks' in window, null, { timeout: 60_000 });

const r = await page.evaluate(async () => {
  const renderer = window.__tanks.renderer;
  const gl = renderer.getContext();
  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  const gpu = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : 'unknown';
  await new Promise((res) => setTimeout(res, 3000)); // warm-up (shader compiles, auto quality)
  const frames = [];
  let calls = 0;
  let tris = 0;
  let last = performance.now();
  const end = last + 10_000;
  await new Promise((res) => {
    const tick = () => {
      const now = performance.now();
      frames.push(now - last);
      last = now;
      calls = Math.max(calls, renderer.info.render.calls);
      tris = Math.max(tris, renderer.info.render.triangles);
      if (now < end) requestAnimationFrame(tick);
      else res();
    };
    requestAnimationFrame(tick);
  });
  frames.sort((a, b) => a - b);
  const avg = frames.reduce((a, b) => a + b, 0) / frames.length;
  const heap = performance.memory ? performance.memory.usedJSHeapSize / 2 ** 20 : NaN;
  const { textures, geometries } = renderer.info.memory;
  return { gpu, fps: 1000 / avg, p95: frames[Math.floor(frames.length * 0.95)], calls, tris, heap, textures, geometries };
});
if (shot) await page.screenshot({ path: shot });
await browser.close();

console.log(`GPU: ${r.gpu}`);
console.log(`quality ${quality}, CPU x6: ${r.fps.toFixed(1)} FPS avg, p95 frame ${r.p95.toFixed(1)} ms, max ${r.calls} draw calls, max ${r.tris} triangles`);
console.log(`JS heap ${r.heap.toFixed(0)} MB, GPU textures ${r.textures}, geometries ${r.geometries}${shot ? `, screenshot ${shot}` : ''}`);
const fails = [];
if (r.calls > 100) fails.push(`draw calls ${r.calls} > 100`);
if (r.tris > 80_000) fails.push(`triangles ${r.tris} > 80k`);
if (r.fps < 30) fails.push(`FPS ${r.fps.toFixed(1)} < 30`);
if (fails.length) {
  console.error(`over budget: ${fails.join(', ')}`);
  process.exit(1);
}
console.log('within budget');
