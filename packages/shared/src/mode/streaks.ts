import type { StreaksConfig } from '../config';

/**
 * Kill streaks: kills in a row without dying, per tank, counted by Match from
 * the Kill events (server and offline share it). The result rides in the Kill
 * event's `value` (already on the wire), packed by packStreak:
 *   bits 0..7  the killer's streak after this kill (0 = kill not credited)
 *   bits 8..15 the victim's streak this kill ended (0 when not credited)
 *   bit 16     first blood (the round's first credited kill)
 * Integers below 2^24 are exact in the event's f32.
 */
export interface KillStreak {
  streak: number;
  ended: number;
  firstBlood: boolean;
}

const MAX = 255;

export function packStreak(streak: number, ended: number, firstBlood: boolean): number {
  return Math.min(streak, MAX) | (Math.min(ended, MAX) << 8) | (firstBlood ? 1 << 16 : 0);
}

export function unpackStreak(value: number, out: KillStreak = { streak: 0, ended: 0, firstBlood: false }): KillStreak {
  const v = value > 0 ? Math.round(value) : 0;
  out.streak = v & MAX;
  out.ended = (v >> 8) & MAX;
  out.firstBlood = (v & (1 << 16)) !== 0;
  return out;
}

/** Per-tank streak counter of one round (a new Match = a new tracker). No allocation per kill. */
export class StreakTracker {
  private readonly streak: number[] = [];
  private bloodDrawn = false;

  streakOf(tankId: number): number {
    return this.streak[tankId] ?? 0;
  }

  /**
   * A tank died. `killerId` is the tank credited with the kill, or -1 (self-kill,
   * team kill, dummy target...): the victim's streak resets either way.
   * Returns the packed Kill event value.
   */
  onKill(victimId: number, killerId: number): number {
    const ended = this.streakOf(victimId);
    this.streak[victimId] = 0;
    if (killerId < 0 || killerId === victimId) return 0;
    const streak = this.streakOf(killerId) + 1;
    this.streak[killerId] = streak;
    const first = !this.bloodDrawn;
    this.bloodDrawn = true;
    return packStreak(streak, ended, first);
  }
}

/** Callout text of a streak milestone (exact threshold), or '' between them. */
export function streakTierText(config: StreaksConfig, streak: number): string {
  for (const t of config.tiers) if (t.kills === streak) return t.text;
  return '';
}

/** True when a packed Kill value has a callout (no allocation). */
export function hasStreakCallout(config: StreaksConfig, value: number): boolean {
  const k = unpackStreak(value, scratch);
  return (k.streak > 0 && streakTierText(config, k.streak) !== '') || k.ended >= config.endedMin || k.firstBlood;
}

const scratch: KillStreak = { streak: 0, ended: 0, firstBlood: false };

/**
 * What a kill is worth announcing (milestone, ended streak, first blood),
 * joined with " · "; '' for an ordinary kill. Allocates only on a callout.
 */
export function streakCallout(config: StreaksConfig, k: Readonly<KillStreak>): string {
  const tier = k.streak > 0 ? streakTierText(config, k.streak) : '';
  const ended = k.ended >= config.endedMin ? config.ended : '';
  const first = k.firstBlood ? config.firstBlood : '';
  if (!ended && !first) return tier;
  return [tier, ended, first].filter(Boolean).join(' · ');
}
