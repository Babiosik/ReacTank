'use client';

import type { BenchOptions, BenchPoint, GameConfig } from '@tanks/shared';
import type { BenchJob } from '@/components/balance/bench.worker';

/**
 * Runs the bot skill benchmark (shared runSkillBench, rank by rank) in Web
 * Workers so the panel stays responsive: ranks are dealt round-robin to up
 * to `hardwareConcurrency - 1` workers. Returns a cancel function.
 */
export function runBotBench(
  config: GameConfig,
  opts: Omit<BenchOptions, 'tweak' | 'ranks' | 'refRank'>,
  onPoint: (p: BenchPoint, done: number, total: number) => void,
  onDone: () => void,
): () => void {
  const n = config.progression.ranks.length;
  const ranks = Array.from({ length: n }, (_, i) => i + 1);
  const threads = Math.max(1, Math.min(n, (navigator.hardwareConcurrency || 4) - 1, 8));
  const workers: Worker[] = [];
  let done = 0;
  let finished = 0;
  for (let w = 0; w < threads; w++) {
    const worker = new Worker(new URL('../components/balance/bench.worker.ts', import.meta.url), { type: 'module' });
    workers.push(worker);
    worker.onmessage = (e: MessageEvent<BenchPoint | 'done'>) => {
      if (e.data === 'done') {
        worker.terminate();
        if (++finished === threads) onDone();
        return;
      }
      onPoint(e.data, ++done, n);
    };
    const job: BenchJob = { config, ranks: ranks.filter((_, i) => i % threads === w), opts: { ...opts, refRank: Math.ceil(n / 2) } };
    worker.postMessage(job);
  }
  return () => workers.forEach((w) => w.terminate());
}
