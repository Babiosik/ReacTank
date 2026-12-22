import type { SynthDef } from './synth';

/**
 * Sound registry: every sound the game plays, as data. A sound is either
 * synthesized at load (`synth`) or loaded from a file (`file`, e.g.
 * 'sounds/cannon.ogg' under the game's public dir): swapping one for the other
 * is a change of this entry only. Weapons reference sounds by registry id
 * (`WeaponConfig.sound` / `chargeSound`), never the other way round.
 */
export type SoundBus = 'sfx' | 'engine' | 'ui';

export interface SoundDef {
  synth?: SynthDef;
  file?: string;
  bus: SoundBus;
  /** Base gain 0..1. */
  volume: number;
  /** Looping sound (continuous weapons, charge hum, engines). */
  loop?: boolean;
  /** Voice stealing: higher survives (0 ambient .. 3 must hear). */
  priority: number;
  /** Audible radius, meters (non-positional UI sounds ignore it). */
  range?: number;
  /** The same sound started again within this window is dropped (multi-barrel, bot spam). */
  spamMs?: number;
}

const S = <T extends Record<string, SoundDef>>(t: T) => t;

export const SOUNDS = S({
  // ------------------------------------------------------------ shots
  cannon: {
    bus: 'sfx', volume: 0.8, priority: 2, range: 110, spamMs: 30,
    synth: {
      layers: [
        { wave: 'noise', gain: 1, hold: 0.03, release: 0.35, lowpass: 2500, lowpassEnd: 300 },
        { wave: 'sine', gain: 0.9, freq: 140, freqEnd: 45, hold: 0.02, release: 0.25 },
      ],
    },
  },
  heavy_cannon: {
    bus: 'sfx', volume: 0.9, priority: 2, range: 130, spamMs: 30,
    synth: {
      seed: 2,
      layers: [
        { wave: 'noise', gain: 1, hold: 0.05, release: 0.5, lowpass: 1800, lowpassEnd: 200 },
        { wave: 'sine', gain: 1, freq: 110, freqEnd: 32, hold: 0.03, release: 0.4 },
      ],
    },
  },
  twin_shot: {
    bus: 'sfx', volume: 0.45, priority: 1, range: 90, spamMs: 45,
    synth: {
      seed: 3,
      layers: [
        { wave: 'square', gain: 0.6, freq: 600, freqEnd: 180, duty: 0.3, release: 0.09, lowpass: 3000 },
        { wave: 'noise', gain: 0.5, release: 0.06, lowpass: 5000, highpass: 600 },
      ],
    },
  },
  plasma: {
    bus: 'sfx', volume: 0.6, priority: 2, range: 100, spamMs: 30,
    synth: {
      seed: 4,
      layers: [
        { wave: 'saw', gain: 0.7, freq: 900, freqEnd: 220, vibratoHz: 30, vibratoDepth: 0.05, release: 0.25, lowpass: 2500 },
        { wave: 'sine', gain: 0.4, freq: 1400, freqEnd: 400, release: 0.15 },
      ],
    },
  },
  pierce_shot: {
    bus: 'sfx', volume: 0.9, priority: 3, range: 160, spamMs: 30,
    synth: {
      seed: 5,
      layers: [
        { wave: 'noise', gain: 0.7, release: 0.35, lowpass: 9000, lowpassEnd: 2000, highpass: 1500 },
        { wave: 'sine', gain: 0.8, freq: 1800, freqEnd: 120, release: 0.3 },
        { wave: 'saw', gain: 0.4, freq: 300, freqEnd: 60, release: 0.4, lowpass: 2000 },
      ],
    },
  },
  /** Charge hum: the client raises its pitch while the shot charges. */
  pierce_charge: {
    bus: 'sfx', volume: 0.5, priority: 2, range: 80, loop: true,
    synth: {
      seed: 6,
      loopSec: 1,
      layers: [
        { wave: 'saw', gain: 0.5, freq: 110, vibratoHz: 6, vibratoDepth: 0.02, lowpass: 900 },
        { wave: 'sine', gain: 0.5, freq: 220 },
        { wave: 'noise', gain: 0.1, lowpass: 600 },
      ],
    },
  },
  frost_loop: {
    bus: 'sfx', volume: 0.5, priority: 2, range: 70, loop: true,
    synth: {
      seed: 7,
      loopSec: 1.2,
      layers: [
        { wave: 'noise', gain: 0.8, lowpass: 3500, highpass: 800 },
        { wave: 'sine', gain: 0.15, freq: 1200, vibratoHz: 7, vibratoDepth: 0.03 },
      ],
    },
  },
  flame_loop: {
    bus: 'sfx', volume: 0.6, priority: 2, range: 70, loop: true,
    synth: {
      seed: 8,
      loopSec: 1.3,
      layers: [
        { wave: 'noise', gain: 1, lowpass: 700 },
        { wave: 'noise', gain: 0.3, freq: 40, lowpass: 2000 },
      ],
    },
  },
  heal_beam_loop: {
    bus: 'sfx', volume: 0.45, priority: 2, range: 70, loop: true,
    synth: {
      seed: 9,
      loopSec: 1,
      layers: [
        { wave: 'saw', gain: 0.5, freq: 180, vibratoHz: 9, vibratoDepth: 0.04, lowpass: 1200 },
        { wave: 'sine', gain: 0.4, freq: 360, vibratoHz: 9, vibratoDepth: 0.04 },
      ],
    },
  },

  // ------------------------------------------------------------ impacts
  hit: {
    bus: 'sfx', volume: 0.5, priority: 1, range: 80, spamMs: 25,
    synth: {
      seed: 10,
      layers: [
        { wave: 'noise', gain: 0.7, release: 0.12, lowpass: 4000, lowpassEnd: 800 },
        { wave: 'square', gain: 0.4, freq: 300, freqEnd: 120, release: 0.08, lowpass: 2000 },
      ],
    },
  },
  /** Hits on the local player: louder, heavier. */
  hit_me: {
    bus: 'sfx', volume: 0.85, priority: 3, spamMs: 40,
    synth: {
      seed: 11,
      layers: [
        { wave: 'sine', gain: 1, freq: 200, freqEnd: 60, release: 0.2 },
        { wave: 'noise', gain: 0.6, release: 0.15, lowpass: 3000, lowpassEnd: 500 },
      ],
    },
  },
  explosion: {
    bus: 'sfx', volume: 1, priority: 2, range: 140, spamMs: 30,
    synth: {
      seed: 12,
      layers: [
        { wave: 'noise', gain: 1, attack: 0.005, hold: 0.08, release: 0.9, lowpass: 1500, lowpassEnd: 120 },
        { wave: 'sine', gain: 1, freq: 80, freqEnd: 30, release: 0.7 },
        { wave: 'noise', gain: 0.3, freq: 60, release: 0.5, lowpass: 3000 },
      ],
    },
  },
  bounce: {
    bus: 'sfx', volume: 0.35, priority: 0, range: 70, spamMs: 30,
    synth: {
      seed: 13,
      layers: [
        { wave: 'triangle', gain: 0.6, freq: 1400, freqEnd: 700, release: 0.1 },
        { wave: 'noise', gain: 0.3, release: 0.04, highpass: 3000 },
      ],
    },
  },
  tank_destroyed: {
    bus: 'sfx', volume: 1, priority: 3, range: 170, spamMs: 20,
    synth: {
      seed: 14,
      layers: [
        { wave: 'noise', gain: 1, attack: 0.005, hold: 0.15, release: 1.4, lowpass: 2000, lowpassEnd: 80 },
        { wave: 'sine', gain: 1, freq: 60, freqEnd: 25, release: 1.2 },
        { wave: 'square', gain: 0.3, freq: 150, freqEnd: 40, release: 0.8, lowpass: 600 },
      ],
    },
  },
  respawn: {
    bus: 'sfx', volume: 0.4, priority: 1, range: 60, spamMs: 20,
    synth: {
      seed: 15,
      layers: [
        { wave: 'sine', gain: 0.6, freq: 300, freqEnd: 900, attack: 0.05, hold: 0.1, release: 0.3 },
        { wave: 'triangle', gain: 0.4, freq: 600, freqEnd: 1800, delay: 0.05, release: 0.3 },
      ],
    },
  },

  // ------------------------------------------------------------ supply drops (stage 12b)
  /** A drop box touches the ground: a soft wooden thud. */
  drop_land: {
    bus: 'sfx', volume: 0.45, priority: 1, range: 70, spamMs: 80,
    synth: {
      seed: 21,
      layers: [
        { wave: 'noise', gain: 0.5, freq: 400, hold: 0.02, release: 0.18, lowpass: 900 },
        { wave: 'sine', gain: 0.6, freq: 110, freqEnd: 60, hold: 0.03, release: 0.2 },
      ],
    },
  },
  /** A drop box picked up: a short glassy chime. */
  drop_pickup: {
    bus: 'sfx', volume: 0.5, priority: 2, range: 40, spamMs: 40,
    synth: {
      seed: 22,
      layers: [
        { wave: 'sine', gain: 0.5, freq: 1318, hold: 0.03, release: 0.12 },
        { wave: 'sine', gain: 0.45, freq: 1976, delay: 0.05, hold: 0.04, release: 0.2 },
        { wave: 'triangle', gain: 0.2, freq: 2637, delay: 0.05, release: 0.25 },
      ],
    },
  },
  /** «Скоро впаде скарб!»: a low two-tone horn, heard by everybody. */
  drop_announce: {
    bus: 'ui', volume: 0.5, priority: 3, spamMs: 1000,
    synth: {
      layers: [
        { wave: 'saw', gain: 0.35, freq: 330, hold: 0.18, release: 0.08, lowpass: 1800 },
        { wave: 'saw', gain: 0.4, freq: 494, delay: 0.24, hold: 0.3, release: 0.4, lowpass: 2200, vibratoHz: 5, vibratoDepth: 0.01 },
      ],
    },
  },

  // ------------------------------------------------------------ buff drops (stage 12c)
  /** A buff box picked up: a bright rising power-up arpeggio. */
  buff_pickup: {
    bus: 'sfx', volume: 0.5, priority: 2, range: 40, spamMs: 60,
    synth: {
      seed: 23,
      layers: [
        { wave: 'square', gain: 0.25, freq: 523, hold: 0.05, release: 0.06, lowpass: 3000 },
        { wave: 'square', gain: 0.25, freq: 659, delay: 0.07, hold: 0.05, release: 0.06, lowpass: 3000 },
        { wave: 'square', gain: 0.28, freq: 784, delay: 0.14, hold: 0.08, release: 0.2, lowpass: 3200 },
        { wave: 'sine', gain: 0.35, freq: 1046, delay: 0.14, hold: 0.06, release: 0.3 },
      ],
    },
  },
  /** The own buff ran out: a short falling blip (only the owner hears it). */
  buff_end: {
    bus: 'ui', volume: 0.4, priority: 2, spamMs: 150,
    synth: {
      layers: [
        { wave: 'triangle', gain: 0.45, freq: 880, freqEnd: 330, hold: 0.04, release: 0.22 },
        { wave: 'sine', gain: 0.25, freq: 440, freqEnd: 220, delay: 0.06, release: 0.2 },
      ],
    },
  },
  /** A medkit picked up: a soft airy swell with a warm chime. */
  heal: {
    bus: 'sfx', volume: 0.5, priority: 2, range: 40, spamMs: 60,
    synth: {
      seed: 24,
      layers: [
        { wave: 'noise', gain: 0.15, attack: 0.08, hold: 0.1, release: 0.25, lowpass: 2500 },
        { wave: 'sine', gain: 0.45, freq: 587, freqEnd: 880, attack: 0.04, hold: 0.12, release: 0.3 },
        { wave: 'sine', gain: 0.3, freq: 1175, delay: 0.1, hold: 0.06, release: 0.35 },
      ],
    },
  },

  // ------------------------------------------------------------ engine
  /** Engine idle hum: the client maps speed to pitch. */
  engine: {
    bus: 'engine', volume: 0.35, priority: 0, range: 45, loop: true,
    synth: {
      seed: 16,
      loopSec: 1,
      layers: [
        { wave: 'saw', gain: 0.7, freq: 55, lowpass: 300 },
        { wave: 'square', gain: 0.4, freq: 27.5, lowpass: 200 },
        { wave: 'noise', gain: 0.2, lowpass: 200 },
      ],
    },
  },

  // ------------------------------------------------------------ UI
  ui_click: {
    bus: 'ui', volume: 0.4, priority: 3, spamMs: 30,
    synth: { layers: [{ wave: 'square', gain: 0.4, freq: 1200, freqEnd: 900, hold: 0.005, release: 0.03, lowpass: 5000 }] },
  },
  kill_confirm: {
    bus: 'ui', volume: 0.45, priority: 3, spamMs: 60,
    synth: {
      layers: [
        { wave: 'square', gain: 0.5, freq: 880, hold: 0.04, release: 0.05, lowpass: 4000 },
        { wave: 'square', gain: 0.5, freq: 1320, delay: 0.07, hold: 0.05, release: 0.12, lowpass: 4000 },
      ],
    },
  },
  /** Own kill streak / first blood / ended streak callout: a short rising brass-like fanfare. */
  streak: {
    bus: 'ui', volume: 0.5, priority: 3, spamMs: 300,
    synth: {
      layers: [
        { wave: 'saw', gain: 0.35, freq: 440, hold: 0.06, release: 0.04, lowpass: 2600 },
        { wave: 'saw', gain: 0.35, freq: 587, delay: 0.08, hold: 0.06, release: 0.04, lowpass: 2600 },
        { wave: 'saw', gain: 0.4, freq: 880, delay: 0.16, hold: 0.18, release: 0.35, lowpass: 3200, vibratoHz: 6, vibratoDepth: 0.01 },
        { wave: 'noise', gain: 0.15, freq: 3000, delay: 0.16, hold: 0.02, release: 0.15, highpass: 2500 },
      ],
    },
  },
  /** Team quick chat phrase: a soft two-note radio blip. */
  quick_chat: {
    bus: 'ui', volume: 0.4, priority: 2, spamMs: 200,
    synth: {
      layers: [
        { wave: 'noise', gain: 0.12, freq: 4000, hold: 0.03, release: 0.04, highpass: 1800 },
        { wave: 'sine', gain: 0.5, freq: 1046, delay: 0.03, hold: 0.05, release: 0.05 },
        { wave: 'sine', gain: 0.5, freq: 1568, delay: 0.1, hold: 0.06, release: 0.12 },
      ],
    },
  },
  // ------------------------------------------------------------ capture the flag (stage 16a)
  /** Our team took the enemy flag: a quick bright upward call. */
  flag_take: {
    bus: 'ui', volume: 0.5, priority: 3, spamMs: 400,
    synth: {
      layers: [
        { wave: 'square', gain: 0.3, freq: 587, hold: 0.07, release: 0.05, lowpass: 2400 },
        { wave: 'square', gain: 0.35, freq: 880, delay: 0.09, hold: 0.12, release: 0.2, lowpass: 2800 },
      ],
    },
  },
  /** Our flag was taken: a low two-tone alarm. */
  flag_alarm: {
    bus: 'ui', volume: 0.55, priority: 3, spamMs: 400,
    synth: {
      layers: [
        { wave: 'saw', gain: 0.35, freq: 392, hold: 0.14, release: 0.04, lowpass: 1600 },
        { wave: 'saw', gain: 0.35, freq: 294, delay: 0.18, hold: 0.14, release: 0.04, lowpass: 1600 },
        { wave: 'saw', gain: 0.35, freq: 392, delay: 0.36, hold: 0.14, release: 0.2, lowpass: 1600 },
      ],
    },
  },
  /** A flag fell to the ground: a dull thud with a short falling tone. */
  flag_drop: {
    bus: 'ui', volume: 0.45, priority: 2, spamMs: 300,
    synth: {
      layers: [
        { wave: 'noise', gain: 0.3, freq: 600, hold: 0.04, release: 0.12, lowpass: 900 },
        { wave: 'triangle', gain: 0.4, freq: 330, freqEnd: 196, hold: 0.12, release: 0.15 },
      ],
    },
  },
  /** A flag went home: a soft chime. */
  flag_return: {
    bus: 'ui', volume: 0.45, priority: 2, spamMs: 300,
    synth: {
      layers: [
        { wave: 'sine', gain: 0.5, freq: 784, hold: 0.06, release: 0.1 },
        { wave: 'sine', gain: 0.5, freq: 1175, delay: 0.08, hold: 0.08, release: 0.3 },
      ],
    },
  },
  /** A capture: a short fanfare. */
  flag_capture: {
    bus: 'ui', volume: 0.55, priority: 3, spamMs: 500,
    synth: {
      layers: [
        { wave: 'triangle', gain: 0.6, freq: 523, hold: 0.08, release: 0.05 },
        { wave: 'triangle', gain: 0.6, freq: 784, delay: 0.1, hold: 0.08, release: 0.05 },
        { wave: 'triangle', gain: 0.7, freq: 1046, delay: 0.2, hold: 0.3, release: 0.45, vibratoHz: 5, vibratoDepth: 0.01 },
        { wave: 'noise', gain: 0.12, freq: 3000, delay: 0.2, hold: 0.02, release: 0.2, highpass: 2500 },
      ],
    },
  },
  // ------------------------------------------------------------ control points (stage 16b)
  /** Our team took a point: a bright rising triad. */
  point_capture: {
    bus: 'ui', volume: 0.5, priority: 3, spamMs: 400,
    synth: {
      layers: [
        { wave: 'triangle', gain: 0.55, freq: 659, hold: 0.07, release: 0.04 },
        { wave: 'triangle', gain: 0.55, freq: 831, delay: 0.08, hold: 0.07, release: 0.04 },
        { wave: 'triangle', gain: 0.6, freq: 988, delay: 0.16, hold: 0.2, release: 0.35 },
      ],
    },
  },
  /** We knocked the enemy off a point (neutralized): a short double tick. */
  point_neutral: {
    bus: 'ui', volume: 0.45, priority: 2, spamMs: 300,
    synth: {
      layers: [
        { wave: 'square', gain: 0.3, freq: 698, hold: 0.04, release: 0.05, lowpass: 2200 },
        { wave: 'square', gain: 0.3, freq: 698, delay: 0.09, hold: 0.04, release: 0.08, lowpass: 2200 },
      ],
    },
  },
  /** Our point was neutralized / taken: a falling two-tone. */
  point_lost: {
    bus: 'ui', volume: 0.5, priority: 3, spamMs: 400,
    synth: {
      layers: [
        { wave: 'saw', gain: 0.32, freq: 440, hold: 0.12, release: 0.04, lowpass: 1500 },
        { wave: 'saw', gain: 0.32, freq: 330, delay: 0.15, hold: 0.18, release: 0.25, lowpass: 1500 },
      ],
    },
  },
  round_win: {
    bus: 'ui', volume: 0.5, priority: 3,
    synth: {
      layers: [
        { wave: 'triangle', gain: 0.6, freq: 523, hold: 0.1, release: 0.1 },
        { wave: 'triangle', gain: 0.6, freq: 659, delay: 0.12, hold: 0.1, release: 0.1 },
        { wave: 'triangle', gain: 0.7, freq: 784, delay: 0.24, hold: 0.25, release: 0.4 },
      ],
    },
  },
  round_lose: {
    bus: 'ui', volume: 0.5, priority: 3,
    synth: {
      layers: [
        { wave: 'triangle', gain: 0.6, freq: 392, hold: 0.12, release: 0.1 },
        { wave: 'triangle', gain: 0.6, freq: 330, delay: 0.18, hold: 0.12, release: 0.1 },
        { wave: 'triangle', gain: 0.7, freq: 262, delay: 0.36, hold: 0.3, release: 0.5 },
      ],
    },
  },
  round_draw: {
    bus: 'ui', volume: 0.5, priority: 3,
    synth: {
      layers: [
        { wave: 'triangle', gain: 0.6, freq: 440, hold: 0.12, release: 0.1 },
        { wave: 'triangle', gain: 0.6, freq: 440, delay: 0.22, hold: 0.2, release: 0.4 },
      ],
    },
  },
});

export type SoundId = keyof typeof SOUNDS;
export const SOUND_IDS = Object.keys(SOUNDS) as [SoundId, ...SoundId[]];

export function soundDef(id: string): SoundDef | undefined {
  return (SOUNDS as Record<string, SoundDef>)[id];
}

/** Gameplay sounds the client plays by role (weapon sounds come from the weapon config). */
export const SFX = {
  hit: 'hit',
  hitMe: 'hit_me',
  explosion: 'explosion',
  bounce: 'bounce',
  destroyed: 'tank_destroyed',
  respawn: 'respawn',
  dropLand: 'drop_land',
  dropPickup: 'drop_pickup',
  dropAnnounce: 'drop_announce',
  buffPickup: 'buff_pickup',
  buffEnd: 'buff_end',
  heal: 'heal',
  engine: 'engine',
  click: 'ui_click',
  killConfirm: 'kill_confirm',
  streak: 'streak',
  quickChat: 'quick_chat',
  flagTake: 'flag_take',
  flagAlarm: 'flag_alarm',
  flagDrop: 'flag_drop',
  flagReturn: 'flag_return',
  flagCapture: 'flag_capture',
  pointCapture: 'point_capture',
  pointNeutral: 'point_neutral',
  pointLost: 'point_lost',
  win: 'round_win',
  lose: 'round_lose',
  draw: 'round_draw',
} as const satisfies Record<string, SoundId>;
