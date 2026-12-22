import { describe, expect, it } from 'vitest';
import {
  addBot,
  addTank,
  benchRank,
  BOT_FEATURES,
  createBotSystem,
  createDefaultConfig,
  createRng,
  createWorld,
  curveShape,
  defaultMatchSettings,
  featuresAt,
  hasFeature,
  Match,
  orderMoveTo,
  parseMap,
  PLAYABLE_HULLS,
  resolveBotSkill,
  rollTeamAggression,
  skillProgress,
  stepWorld,
  TEAM_BLUE,
  TICK_RATE,
  unlockRanks,
  updateBots,
  type BenchPoint,
} from '../src';

const cfg = createDefaultConfig();
const N = cfg.progression.ranks.length;

describe('bot skill by rank (stage 15a)', () => {
  it('opens features at their ranks, in the table order', () => {
    expect(featuresAt(cfg.botSkill, 1)).toEqual([]);
    expect(featuresAt(cfg.botSkill, 3)).toEqual([]);
    expect(featuresAt(cfg.botSkill, 4)).toEqual(['tracking']);
    expect(featuresAt(cfg.botSkill, 13)).toEqual(['tracking', 'distance', 'ramming', 'retreat']);
    expect(featuresAt(cfg.botSkill, N)).toEqual(BOT_FEATURES.filter((f) => !f.startsWith('ctf') && !f.startsWith('cp')));
    expect(featuresAt(cfg.botSkill, N, 'ctf')).toEqual(BOT_FEATURES.filter((f) => !f.startsWith('cp')));
    expect(featuresAt(cfg.botSkill, N, 'cp')).toEqual(BOT_FEATURES.filter((f) => !f.startsWith('ctf')));
    expect(featuresAt(cfg.botSkill, 4, 'cp')).toEqual(['tracking', 'cpValue']);
    // mode features (stage 16a) open only in their mode, and don't add sawtooth teeth to team deathmatch
    expect(featuresAt(cfg.botSkill, 3, 'ctf')).toEqual(['ctfRecover']);
    expect(hasFeature(resolveBotSkill(cfg, N), 'ctfDefend')).toBe(false);
    expect(hasFeature(resolveBotSkill(cfg, N, 0.5, 'ctf'), 'ctfDefend')).toBe(true);
    const want: Record<string, number> = { tracking: 4, distance: 8, ramming: 11, retreat: 13, buffs: 15, lead: 17, support: 19, targeting: 21, grouping: 23, dodge: 25, cover: 27, charge: 29, flank: 31,
      ctfRecover: 3, ctfDefend: 6, ctfIntercept: 10, ctfEscort: 16, ctfRoute: 20, cpValue: 4, cpRetake: 8, cpDefend: 12, cpSpread: 16, cpCover: 22 };
    expect(cfg.botSkill.features).toEqual(want);
    // most features open after the first third of the ranks
    expect(BOT_FEATURES.filter((f) => cfg.botSkill.features[f] > N / 3).length).toBeGreaterThan(BOT_FEATURES.length / 2);
    for (const f of BOT_FEATURES) {
      const r = cfg.botSkill.features[f];
      const mode = f.startsWith('ctf') ? 'ctf' : f.startsWith('cp') ? 'cp' : 'tdm';
      expect(hasFeature(resolveBotSkill(cfg, r - 1, 0.5, mode), f)).toBe(false);
      expect(hasFeature(resolveBotSkill(cfg, r, 0.5, mode), f)).toBe(true);
    }
  });

  it('parameters improve from novice to expert; feature-bound ones need their feature', () => {
    const lo = resolveBotSkill(cfg, 1);
    const hi = resolveBotSkill(cfg, N);
    expect(lo.skill).toBe(0);
    expect(hi.skill).toBe(1);
    expect(lo.reactionMs).toBeCloseTo(cfg.botSkill.params.reactionMs.novice);
    expect(hi.reactionMs).toBeCloseTo(cfg.botSkill.params.reactionMs.expert);
    expect(hi.aimErrorRad).toBeLessThan(lo.aimErrorRad);
    expect(hi.turretSpeed).toBeGreaterThan(lo.turretSpeed);
    expect(hi.sightRange).toBeGreaterThan(lo.sightRange);
    expect(hi.thinkHz).toBeGreaterThan(lo.thinkHz);
    expect(hi.cornerCut).toBeLessThan(lo.cornerCut);
    // a novice: forgets a target out of sight, never retreats, fires regardless of sway
    expect([lo.memoryMs, lo.retreatHpRatio, lo.maxSwayToFire]).toEqual([0, 0, 0]);
    expect(hi.memoryMs).toBeGreaterThan(0);
    expect(hi.retreatHpRatio).toBeGreaterThan(0);
    expect(hi.maxSwayToFire).toBe(cfg.botSkill.swayToFire);
  });

  it('sawtooth: a partial reset on every unlock, the trend keeps rising', () => {
    const p = (r: number, c = cfg) => skillProgress(c.botSkill, r, N);
    const unlocks = unlockRanks(cfg.botSkill, N);
    const step = 1 / (N - 1);
    let prevUnlock = 1;
    for (const u of unlocks) {
      // the step onto an unlock is smaller than an ordinary step (part of the last gain is taken back)
      expect(p(u) - p(u - 1)).toBeLessThan(p(u - 1) - p(u - 2 >= 1 ? u - 2 : 1) + 1e-9 || step);
      // ...yet every feature starts higher than the previous one did
      expect(p(u)).toBeGreaterThan(p(prevUnlock));
      prevUnlock = u;
    }
    // between unlocks it rises every rank; over any 4 ranks it rises
    for (let r = 2; r <= N; r++) if (!unlocks.includes(r)) expect(p(r)).toBeGreaterThan(p(r - 1));
    for (let r = 1; r + 4 <= N; r++) expect(p(r + 4)).toBeGreaterThan(p(r));
    // no reset = straight line; a full reset still ends at 1
    const none = createDefaultConfig();
    none.botSkill.resetFraction = 0;
    for (let r = 1; r <= N; r++) expect(p(r, none)).toBeCloseTo((r - 1) * step);
    const big = createDefaultConfig();
    big.botSkill.resetFraction = 0.9;
    expect(p(N, big)).toBeCloseTo(1);
    expect(p(8, big)).toBeLessThan(p(7, big)); // a big reset really is a tooth
  });

  it('the skill of a rank does not depend on the aggression trait (except memory / retreat)', () => {
    const a = resolveBotSkill(cfg, 20, 0);
    const b = resolveBotSkill(cfg, 20, 1);
    expect([a.reactionMs, a.aimErrorRad, a.features]).toEqual([b.reactionMs, b.aimErrorRad, b.features]);
    expect(b.memoryMs).toBeGreaterThan(a.memoryMs); // reckless bots chase longer
    expect(b.retreatHpRatio).toBeLessThan(a.retreatHpRatio); // ...and retreat later
  });
});

describe('aggression trait', () => {
  it('a team gets one value per equal slice of 0..1, shuffled, same seed = same values', () => {
    const v = rollTeamAggression(createRng(5), 5);
    const sorted = [...v].sort((a, b) => a - b);
    sorted.forEach((x, i) => {
      expect(x).toBeGreaterThanOrEqual(i / 5);
      expect(x).toBeLessThan((i + 1) / 5);
    });
    expect(rollTeamAggression(createRng(5), 5)).toEqual(v);
    expect(rollTeamAggression(createRng(6), 5)).not.toEqual(v);
  });

  it('Match: every team spreads out evenly, deterministic by seed, kept for the battle', () => {
    const settings = defaultMatchSettings({ mapId: 'sandbox', killLimit: undefined });
    const m = new Match({ settings, seed: 77 });
    for (const team of [0, 1]) {
      const v = m.bots.bots.filter((b) => b.tank.team === team).map((b) => b.profile.aggression).sort((a, b) => a - b);
      expect(v.length).toBe(5);
      v.forEach((x, i) => expect(Math.floor(x * 5)).toBe(i));
    }
    const again = new Match({ settings, seed: 77 });
    expect(again.bots.bots.map((b) => b.profile.aggression)).toEqual(m.bots.bots.map((b) => b.profile.aggression));
    // each bot plays by its own rank
    for (const b of m.bots.bots) expect(b.profile.rank).toBe(m.botIdentity(b.tank.id)!.rank);
    // next round: same identities, same aggression
    const next = m.nextRound(78);
    expect(next.bots.bots.map((b) => b.profile.aggression)).toEqual(m.bots.bots.map((b) => b.profile.aggression));
  });

  it('botSkillRank (admin dev switch) overrides the skill, not the rank shown', () => {
    const m = new Match({ settings: defaultMatchSettings({ mapId: 'sandbox', killLimit: undefined, creatorRank: 3, botSkillRank: 30 }), seed: 4 });
    for (const b of m.bots.bots) {
      expect(b.profile.rank).toBe(30);
      expect(m.botIdentity(b.tank.id)!.rank).toBeLessThanOrEqual(5);
    }
  });
});

// Three corridors joined by sharp U-turns: novices cut the corners and snag.
const TIGHT = [
  '##############',
  '#............#',
  '#............#',
  '##########...#',
  '#............#',
  '#............#',
  '#...##########',
  '#............#',
  '#............#',
  '##########...#',
  '#............#',
  '#............#',
  '##############',
];

describe('novice (ranks 1-3) drives like a beginner, never stuck for good', () => {
  for (const id of PLAYABLE_HULLS) {
    it(`${id}: snags corners but always gets through, never stands still for long`, () => {
      for (const seed of [1, 2]) {
        const w = createWorld(createDefaultConfig(), parseMap(TIGHT, 4), seed);
        const sys = createBotSystem(w);
        const t = addTank(w, { team: TEAM_BLUE, hullId: id, weaponId: 'kotyhoroshko', spawn: { x: 6, y: 6, angle: 0 } });
        const bot = addBot(sys, t, resolveBotSkill(w.config, 1 + (seed % 3)));
        orderMoveTo(bot, 28, 44);
        const limit = 100 * TICK_RATE;
        let ticks = 0;
        let still = 0;
        let maxStill = 0;
        let rx = t.x;
        let ry = t.y;
        while (ticks < limit && Math.hypot(t.x - 28, t.y - 44) >= 2.5) {
          updateBots(sys, w);
          stepWorld(w);
          ticks++;
          if (ticks % TICK_RATE === 0) {
            still = Math.hypot(t.x - rx, t.y - ry) < 0.5 ? still + 1 : 0;
            maxStill = Math.max(maxStill, still);
            rx = t.x;
            ry = t.y;
          }
        }
        expect(ticks, `${id} seed ${seed} did not get through`).toBeLessThan(limit);
        expect(maxStill, `${id} seed ${seed} stood still`).toBeLessThanOrEqual(4);
      }
    });
  }
});

describe('benchmark', () => {
  it('effective difficulty rises with the rank on the default config (within noise)', () => {
    const ranks = [1, 7, 13, 19, 25, 32];
    const points: BenchPoint[] = ranks.map((r) => benchRank(cfg, r, { battles: 10, battleMs: 75_000, seed: 11 }));
    console.log(points.map((p) => `${p.rank}:${p.score.toFixed(1)}`).join(' '));
    const { maxDrop } = curveShape(points);
    expect(maxDrop).toBeLessThan(3);
    expect(points[points.length - 1]!.score - points[0]!.score).toBeGreaterThan(8);
    // a rank 1 novice clearly loses to the reference (rank 16) team
    expect(points[0]!.score).toBeLessThan(45);
  }, 120_000);
});
