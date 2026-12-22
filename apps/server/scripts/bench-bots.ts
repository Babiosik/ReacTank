/**
 * Bot skill benchmark (stage 15a): effective difficulty by rank.
 *
 *   pnpm bench:bots                       # the curve of the built-in config
 *   pnpm bench:bots --battles 10 --ms 120000
 *   pnpm bench:bots --reset 0,0.25,0.5,0.75   # tune botSkill.resetFraction
 *   pnpm bench:bots --svg ../../docs/bot-skill-curve.svg --png ../../docs/bot-skill-curve.png
 *
 * Ranks run in parallel worker threads; every number is deterministic
 * (runSkillBench in packages/shared/src/bots/bench.ts).
 */
import { availableParallelism } from 'node:os';
import { writeFileSync } from 'node:fs';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { benchRank, createDefaultConfig, curveShape, type BenchOptions, type BenchPoint, type GameConfig } from '@tanks/shared';

interface Job {
  config: GameConfig;
  ranks: number[];
  opts: BenchOptions;
}

if (!isMainThread) {
  const job = workerData as Job;
  for (const r of job.ranks) parentPort!.postMessage(benchRank(job.config, r, job.opts));
} else {
  await main();
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function curve(config: GameConfig, opts: BenchOptions): Promise<BenchPoint[]> {
  const n = config.progression.ranks.length;
  const ranks = Array.from({ length: n }, (_, i) => i + 1);
  const threads = Math.max(1, Math.min(availableParallelism() - 1, n));
  const points: BenchPoint[] = [];
  await Promise.all(
    Array.from({ length: threads }, (_, w) => {
      const mine = ranks.filter((_, i) => i % threads === w);
      return new Promise<void>((resolve, reject) => {
        const worker = new Worker(new URL(import.meta.url), { workerData: { config, ranks: mine, opts } satisfies Job, execArgv: ['--import', 'tsx'] });
        worker.on('message', (p: BenchPoint) => {
          points.push(p);
          process.stdout.write(`\r${points.length}/${n} ranks`);
        });
        worker.on('error', reject);
        worker.on('exit', () => resolve());
      });
    }),
  );
  process.stdout.write('\n');
  return points.sort((a, b) => a.rank - b.rank);
}

function unlocks(config: GameConfig): { rank: number; features: string[] }[] {
  const by = new Map<number, string[]>();
  for (const [f, r] of Object.entries(config.botSkill.features)) if (r > 1) by.set(r, [...(by.get(r) ?? []), f]);
  return [...by.entries()].sort((a, b) => a[0] - b[0]).map(([rank, features]) => ({ rank, features }));
}

/** A plain SVG line chart (light, for docs / the report). */
function svgChart(points: BenchPoint[], marks: { rank: number; features: string[] }[], title: string): string {
  const W = 900, H = 420, L = 50, R = 20, T = 40, B = 90;
  const n = points.length;
  const lo = Math.floor(Math.min(...points.map((p) => p.score), 45) / 5) * 5;
  const hi = Math.ceil(Math.max(...points.map((p) => p.score), 55) / 5) * 5;
  const x = (r: number) => L + ((r - 1) / Math.max(1, n - 1)) * (W - L - R);
  const y = (s: number) => T + (1 - (s - lo) / (hi - lo)) * (H - T - B);
  const out: string[] = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" font-family="system-ui, sans-serif" font-size="11">`);
  out.push(`<rect width="${W}" height="${H}" fill="#fff"/>`);
  out.push(`<text x="${L}" y="22" font-size="14" font-weight="600" fill="#222">${title}</text>`);
  for (let s = lo; s <= hi; s += 5) {
    out.push(`<line x1="${L}" x2="${W - R}" y1="${y(s)}" y2="${y(s)}" stroke="${s === 50 ? '#999' : '#eee'}" ${s === 50 ? 'stroke-dasharray="4 3"' : ''}/>`);
    out.push(`<text x="${L - 6}" y="${y(s) + 4}" text-anchor="end" fill="#666">${s}</text>`);
  }
  for (const m of marks) {
    out.push(`<line x1="${x(m.rank)}" x2="${x(m.rank)}" y1="${T}" y2="${H - B}" stroke="#c9d6f0"/>`);
    out.push(`<text transform="translate(${x(m.rank) + 3},${H - B + 8}) rotate(60)" fill="#4a6aa5">${m.features.join(', ')}</text>`);
  }
  for (const p of points) out.push(`<text x="${x(p.rank)}" y="${H - B + 4}" text-anchor="middle" fill="#888" font-size="9">${p.rank % 4 === 1 || p.rank === n ? p.rank : ''}</text>`);
  out.push(`<polyline fill="none" stroke="#2a6fdb" stroke-width="2" points="${points.map((p) => `${x(p.rank)},${y(p.score)}`).join(' ')}"/>`);
  for (const p of points) out.push(`<circle cx="${x(p.rank)}" cy="${y(p.score)}" r="3" fill="#2a6fdb"/>`);
  out.push(`<text x="${W - R}" y="${H - 8}" text-anchor="end" fill="#666">rank → · 50 = as strong as the reference team</text>`);
  out.push('</svg>');
  return out.join('\n');
}

async function main(): Promise<void> {
  const opts: BenchOptions = { battles: Number(arg('battles') ?? 6), battleMs: Number(arg('ms') ?? 90_000), seed: Number(arg('seed') ?? 1) };
  const resets = arg('reset')?.split(',').map(Number);
  const base = createDefaultConfig();
  const t0 = performance.now();
  const runs: { reset: number; points: BenchPoint[] }[] = [];
  for (const reset of resets ?? [base.botSkill.resetFraction]) {
    const config = structuredClone(base);
    config.botSkill.resetFraction = reset;
    const points = await curve(config, opts);
    const shape = curveShape(points);
    runs.push({ reset, points });
    console.log(`resetFraction ${reset}: maxDrop ${shape.maxDrop.toFixed(2)} maxJump ${shape.maxJump.toFixed(2)}`);
    console.log(points.map((p) => `${p.rank}:${p.score.toFixed(1)}`).join(' '));
  }
  console.log(`done in ${((performance.now() - t0) / 1000).toFixed(0)} s`);
  const best = runs.reduce((a, b) => (curveShape(b.points).maxDrop < curveShape(a.points).maxDrop ? b : a));
  const json = arg('out');
  if (json) writeFileSync(json, JSON.stringify({ resetFraction: best.reset, points: best.points }, null, 2));
  const svgPath = arg('svg');
  const pngPath = arg('png');
  if (svgPath || pngPath) {
    const config = structuredClone(base);
    config.botSkill.resetFraction = best.reset;
    const svg = svgChart(best.points, unlocks(config), `Bot effective difficulty by rank (resetFraction ${best.reset}, ref rank ${Math.ceil(config.progression.ranks.length / 2)})`);
    if (svgPath) writeFileSync(svgPath, svg);
    if (pngPath) {
      const { default: sharp } = await import('sharp');
      await sharp(Buffer.from(svg)).png().toFile(pngPath);
    }
  }
}
