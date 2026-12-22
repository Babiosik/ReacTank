import {
  Match,
  defaultMatchSettings,
  type TankInput,
} from '../src';
import { SKILL_RANK } from './bot-helpers';

// Helpers shared by net.test.ts and net-client.test.ts.

/** Bots of every seat play with the skill of `skill` (old difficulty names, see SKILL_RANK). */
export function battle(mapId: string, seed: number, skill: 'easy' | 'normal' | 'hard' = 'normal'): Match {
  return new Match({ settings: defaultMatchSettings({ mapId, botSkillRank: Math.min(SKILL_RANK[skill]!, 32), killLimit: undefined }), seed });
}

/** Scripted driving: forward, turns, turret, reverse, stops; deterministic per tick. */
export function scriptInput(tick: number, out: TankInput, variant = 0): TankInput {
  const phase = Math.floor(tick / 45 + variant) % 8;
  out.throttle = [1, 1, 1, 0, -1, 1, 0.5, 0][phase]!;
  out.steer = [0, 0.6, -1, 0, 0.4, 0, -0.3, 0][phase]!;
  out.turret = [0, 0, 1, -1, 0, 0.5, 0, 0][phase]!;
  out.centerTurret = tick % 97 === 0;
  out.fire = tick % 23 < 3;
  out.aimTurret = phase >= 6;
  out.aimAngle = tick * 0.05 - 2;
  return out;
}
