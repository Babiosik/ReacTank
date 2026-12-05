/**
 * One-shot voice allocation (pure bookkeeping; the client owns the audio
 * nodes, one per slot). Rules:
 *  - at most `size` sounds at once;
 *  - a free (finished) slot is used first;
 *  - otherwise the weakest playing voice is stolen, weakest = lowest
 *    priority, then lowest gain, then oldest, but only if the new sound is
 *    stronger than it (a quiet far shot never cuts a loud near one);
 *  - the same sound started again within its `spamMs` is dropped.
 */
export const MAX_VOICES = 16;

export interface VoiceSlot {
  soundId: string;
  priority: number;
  /** Effective gain at start (volume x distance attenuation). */
  gain: number;
  startMs: number;
  endMs: number;
}

export class VoicePool {
  readonly slots: VoiceSlot[] = [];

  constructor(readonly size = MAX_VOICES) {
    for (let i = 0; i < size; i++) this.slots.push({ soundId: '', priority: 0, gain: 0, startMs: -1e9, endMs: -1e9 });
  }

  /**
   * Reserves a slot for a sound of `durationMs`; returns its index, or -1 when
   * the sound should not play (spam or every voice is stronger).
   */
  acquire(soundId: string, priority: number, gain: number, nowMs: number, durationMs: number, spamMs = 0): number {
    let free = -1;
    let weakest = -1;
    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i]!;
      const playing = s.endMs > nowMs;
      if (!playing) {
        if (free < 0) free = i;
        continue;
      }
      if (spamMs > 0 && s.soundId === soundId && nowMs - s.startMs < spamMs) return -1;
      if (weakest < 0 || weaker(s, this.slots[weakest]!)) weakest = i;
    }
    let idx = free;
    if (idx < 0) {
      const w = this.slots[weakest]!;
      if (priority < w.priority || (priority === w.priority && gain <= w.gain)) return -1;
      idx = weakest;
    }
    const s = this.slots[idx]!;
    s.soundId = soundId;
    s.priority = priority;
    s.gain = gain;
    s.startMs = nowMs;
    s.endMs = nowMs + durationMs;
    return idx;
  }

  /** Number of voices still playing at `nowMs`. */
  active(nowMs: number): number {
    let n = 0;
    for (const s of this.slots) if (s.endMs > nowMs) n++;
    return n;
  }

  clear(): void {
    for (const s of this.slots) s.endMs = -1e9;
  }
}

function weaker(a: VoiceSlot, b: VoiceSlot): boolean {
  if (a.priority !== b.priority) return a.priority < b.priority;
  if (a.gain !== b.gain) return a.gain < b.gain;
  return a.startMs < b.startMs;
}
