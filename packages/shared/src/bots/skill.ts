import { BOT_FEATURE_MODE, BOT_FEATURES, BOT_SKILL_PARAMS, type BotFeature, type BotSkillConfig, type BotSkillParam, type GameConfig } from '../config';
import { clamp } from '../math';
import { rngInt, rngNext, type Rng } from '../rng';

/**
 * Bot skill by rank (stage 15a). A bot's rank (botgear.ts) decides how well
 * it plays: continuous parameters (reaction, aim error, turret speed, sight,
 * memory, decision rate, corner cutting) improve with every rank along a
 * sawtooth, and behavior features open at their rankRequired. Aggression is
 * a character trait, not a skill: rolled per bot, independent of the rank.
 * Pure data in, plain numbers out (the brain reads only this).
 */
export interface BotProfile {
  /** Rank the skill was resolved for (1-based). */
  rank: number;
  /** Parameter progress 0..1 after the sawtooth (0 = novice values, 1 = expert values). */
  skill: number;
  /** 0 = cautious .. 1 = reckless (trait). */
  aggression: number;
  reactionMs: number;
  aimErrorRad: number;
  /** Fraction of the weapon's turret turn rate. */
  turretSpeed: number;
  sightRange: number;
  /** How long a lost target is remembered (0 without tracking), ms. */
  memoryMs: number;
  thinkHz: number;
  cornerCut: number;
  /** Retreat below this HP fraction (0 = never: retreat not open). */
  retreatHpRatio: number;
  /** Hold a discrete shot while the hull sways more than this, radians (0 = never waits). */
  maxSwayToFire: number;
  /** Bit i = BOT_FEATURES[i] is open. */
  features: number;
}

const FEATURE_BIT = Object.fromEntries(BOT_FEATURES.map((f, i) => [f, 1 << i])) as Record<BotFeature, number>;

export function hasFeature(p: Readonly<BotProfile>, f: BotFeature): boolean {
  return (p.features & FEATURE_BIT[f]) !== 0;
}

/** A feature that counts in battles of `mode` (mode features only in their own mode). */
export function featureInMode(f: BotFeature, mode: string): boolean {
  const m = BOT_FEATURE_MODE[f];
  return m === undefined || m === mode;
}

/** Features open at `rank` in battles of `mode`, in unlock order. */
export function featuresAt(skill: BotSkillConfig, rank: number, mode = 'tdm'): BotFeature[] {
  return BOT_FEATURES.filter((f) => skill.features[f] <= rank && featureInMode(f, mode));
}

/** Distinct ranks (> 1, <= ranks) where a feature of `mode` opens, ascending. */
export function unlockRanks(skill: BotSkillConfig, ranks: number, mode = 'tdm'): number[] {
  const set = new Set<number>();
  for (const f of BOT_FEATURES) {
    if (!featureInMode(f, mode)) continue;
    const r = skill.features[f];
    if (r > 1 && r <= ranks) set.add(r);
  }
  return [...set].sort((a, b) => a - b);
}

/**
 * Sawtooth parameter progress at `rank` (0..1). The raw progress rises
 * linearly with the rank; on each feature unlock `resetFraction` of what was
 * gained since the previous unlock is taken back. The result is scaled so the
 * top rank reaches 1: the trend always rises, the teeth stay small.
 */
export function skillProgress(skill: BotSkillConfig, rank: number, ranks: number, mode = 'tdm'): number {
  if (ranks <= 1) return 1;
  const t = (r: number) => (clamp(r, 1, ranks) - 1) / (ranks - 1);
  const f = skill.resetFraction;
  const unlocks = unlockRanks(skill, ranks, mode);
  const at = (r: number): number => {
    let s = t(r);
    let prev = 1;
    for (const u of unlocks) {
      if (u > r) break;
      s -= f * (t(u) - t(prev));
      prev = u;
    }
    return s;
  };
  const top = at(ranks);
  if (top <= 1e-6) return t(rank);
  return clamp(at(rank) / top, 0, 1);
}

/** Errors and delays shrink geometrically (halving the error matters as much at 8° as at 1°); the rest linearly. */
const GEOMETRIC: ReadonlySet<BotSkillParam> = new Set(['reactionMs', 'aimErrorRad']);

/** Value of a parameter at progress `p` (0 = novice, 1 = expert). */
export function skillParam(skill: BotSkillConfig, k: BotSkillParam, p: number): number {
  const r = skill.params[k];
  if (GEOMETRIC.has(k) && r.novice > 0 && r.expert > 0) return r.novice * Math.pow(r.expert / r.novice, p);
  return r.novice + (r.expert - r.novice) * p;
}

/** The profile of one bot: its rank's skill plus its aggression trait, in a battle of `mode`. */
export function resolveBotSkill(config: GameConfig, rank: number, aggression = 0.5, mode = 'tdm'): BotProfile {
  const skill = config.botSkill;
  const ranks = config.progression.ranks.length;
  const r = clamp(Math.round(rank), 1, ranks);
  const p = skillProgress(skill, r, ranks, mode);
  const a = clamp(aggression, 0, 1);
  let features = 0;
  for (const f of BOT_FEATURES) if (skill.features[f] <= r && featureInMode(f, mode)) features |= FEATURE_BIT[f];
  const out: BotProfile = {
    rank: r,
    skill: p,
    aggression: a,
    reactionMs: 0,
    aimErrorRad: 0,
    turretSpeed: 0,
    sightRange: 0,
    memoryMs: 0,
    thinkHz: 0,
    cornerCut: 0,
    retreatHpRatio: 0,
    maxSwayToFire: 0,
    features,
  };
  for (const k of BOT_SKILL_PARAMS) out[k] = skillParam(skill, k, p);
  // trait: aggressive bots chase longer, cautious ones give up sooner
  out.memoryMs = features & FEATURE_BIT.tracking ? out.memoryMs * (0.6 + 0.8 * a) : 0;
  if (features & FEATURE_BIT.retreat) out.retreatHpRatio = skill.retreatHp.cautious + (skill.retreatHp.reckless - skill.retreatHp.cautious) * a;
  if (features & FEATURE_BIT.lead) out.maxSwayToFire = skill.swayToFire;
  return out;
}

/**
 * Aggression of `n` bots of one team: one value per equal slice of 0..1
 * (stratified, so a team always has cautious and reckless bots), in a random
 * order. Everything from `rng` (world.rng).
 */
export function rollTeamAggression(rng: Rng, n: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push((i + rngNext(rng)) / n);
  for (let i = n - 1; i > 0; i--) {
    const j = rngInt(rng, i + 1);
    const tmp = out[i]!;
    out[i] = out[j]!;
    out[j] = tmp;
  }
  return out;
}
