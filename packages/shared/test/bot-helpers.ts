import { resolveBotSkill, type BotProfile, type GameConfig } from '../src';

/**
 * Bot skill for tests by the old difficulty names (stage 15a): easy = a rank 1
 * novice, normal = rank 20 (everything up to support open), hard = the top rank.
 */
export const SKILL_RANK: Record<string, number> = { easy: 1, normal: 20, hard: 99 };

export function botProfile(cfg: GameConfig, level: string | number, aggression = 0.5): BotProfile {
  const rank = typeof level === 'number' ? level : SKILL_RANK[level]!;
  return resolveBotSkill(cfg, Math.min(rank, cfg.progression.ranks.length), aggression);
}
