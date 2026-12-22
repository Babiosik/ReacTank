import type { ProgressionConfig } from '../config';
import { rankForXp } from '../progression';

/**
 * The controls hint opens by itself at battle / round start only for the first
 * rank (Новобранець; guests and offline without an account have 0 XP).
 * Everyone else opens it with F1.
 */
export function helpOnStart(p: ProgressionConfig, xp: number): boolean {
  return rankForXp(p, xp) <= 1;
}
