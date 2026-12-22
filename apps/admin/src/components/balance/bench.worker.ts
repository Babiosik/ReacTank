/// <reference lib="webworker" />
import { benchRank, type BenchOptions, type GameConfig } from '@tanks/shared';

/** Bot skill benchmark worker (Bots page): measures the ranks it is given, one message per rank. */
export interface BenchJob {
  config: GameConfig;
  ranks: number[];
  opts: Omit<BenchOptions, 'tweak'>;
}

self.onmessage = (e: MessageEvent<BenchJob>) => {
  const { config, ranks, opts } = e.data;
  for (const r of ranks) self.postMessage(benchRank(config, r, opts));
  self.postMessage('done');
};
