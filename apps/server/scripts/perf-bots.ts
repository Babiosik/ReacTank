/**
 * Bot cost per tick (stage 15b): 10 bots of one rank on the sandbox, drops on
 * (like a server battle), 4 seeds x 2 min of game time, sim + bots.
 *
 *   pnpm --filter @tanks/server perf:bots 32
 *   OFF=cover,flank pnpm --filter @tanks/server perf:bots 32   # with features switched off
 */
import { BOT_FEATURES, createDefaultConfig, defaultMatchSettings, Match, MAPS, resolveBotSkill, STEP_MS } from '@tanks/shared';

const off = (process.env.OFF ?? '').split(',').filter(Boolean);
const offMask = off.reduce((m, f) => m | (1 << BOT_FEATURES.indexOf(f as never)), 0);

const config = createDefaultConfig();
const map = MAPS.sandbox!;
const rank = Number(process.argv[2] ?? 32);
let total = 0;
let ticks = 0;
for (let seed = 1; seed <= 4; seed++) {
  const settings = defaultMatchSettings({ mapId: map.id, botsPerTeam: 5, killLimit: 999, timeLimitMs: undefined, creatorRank: rank });
  const m = new Match({ settings, seed, config, map, drops: true });
  for (const b of m.bots.bots) {
    b.profile = resolveBotSkill(config, rank, m.botIdentity(b.tank.id)!.aggression);
    b.profile.features &= ~offMask;
  }
  const step = () => {
    m.step();
    m.takeEvents();
  };
  for (let i = 0; i < 300; i++) step(); // warm-up: spawn, first contact
  const n = Math.round(120_000 / STEP_MS);
  const t0 = performance.now();
  for (let i = 0; i < n; i++) step();
  total += performance.now() - t0;
  ticks += n;
}
console.log(`10 bots, rank ${rank}${off.length ? ` (off: ${off.join(', ')})` : ''}: ${(total / ticks).toFixed(4)} ms/tick`);
