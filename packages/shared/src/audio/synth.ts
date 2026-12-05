import { createRng, rngNext } from '../rng';

/**
 * Tiny sfxr-style synthesizer: a sound is a few layers (oscillator or noise,
 * envelope, pitch slide, vibrato, one-pole filters) mixed into one buffer.
 * Pure and deterministic (own seeded rng), so the client renders every sound
 * once at load and the tests can check the output.
 */
export type Wave = 'sine' | 'square' | 'saw' | 'triangle' | 'noise';

export interface SynthLayer {
  wave: Wave;
  /** Start frequency, Hz. Noise: sample-and-hold rate (lower = rougher); omit for white noise. */
  freq?: number;
  /** End frequency, Hz (exponential slide over the layer). */
  freqEnd?: number;
  /** Envelope, seconds (ignored by loops: they sustain). */
  attack?: number;
  hold?: number;
  release?: number;
  /** Start offset inside the sound, seconds (one-shots). */
  delay?: number;
  gain: number;
  /** Square duty cycle 0..1. */
  duty?: number;
  vibratoHz?: number;
  /** Vibrato depth as a fraction of the frequency. */
  vibratoDepth?: number;
  /** One-pole low-pass cutoff, Hz (slides exponentially to lowpassEnd). */
  lowpass?: number;
  lowpassEnd?: number;
  /** One-pole high-pass cutoff, Hz. */
  highpass?: number;
}

export interface SynthDef {
  layers: SynthLayer[];
  seed?: number;
  /** Loop length, seconds: layers sustain and the tail is cross-faded into the head (no click on wrap). */
  loopSec?: number;
}

/** Fade applied at the very start of every layer (attack 0 must not click). */
const MIN_FADE = 0.002;
const LOOP_FADE = 0.08;
const PEAK = 0.95;

export function layerEnd(l: SynthLayer): number {
  return (l.delay ?? 0) + (l.attack ?? 0) + (l.hold ?? 0) + (l.release ?? 0.1);
}

/** Total length of a one-shot (or the loop length), seconds. */
export function synthDuration(def: SynthDef): number {
  if (def.loopSec) return def.loopSec;
  let end = 0;
  for (const l of def.layers) end = Math.max(end, layerEnd(l));
  return end;
}

function osc(wave: Wave, phase: number, duty: number): number {
  switch (wave) {
    case 'sine':
      return Math.sin(phase * Math.PI * 2);
    case 'square':
      return phase < duty ? 1 : -1;
    case 'saw':
      return phase * 2 - 1;
    case 'triangle':
      return phase < 0.5 ? phase * 4 - 1 : 3 - phase * 4;
    default:
      return 0;
  }
}

/** Renders the sound into a new buffer, normalized to a peak of 0.95. */
export function synthesize(def: SynthDef, sampleRate: number): Float32Array {
  const loop = def.loopSec !== undefined && def.loopSec > 0;
  const fadeN = loop ? Math.floor(Math.min(LOOP_FADE, def.loopSec! / 4) * sampleRate) : 0;
  const n = Math.max(1, Math.ceil(synthDuration(def) * sampleRate));
  const total = n + fadeN;
  const out = new Float32Array(total);
  const rng = createRng(def.seed ?? 1);

  for (const l of def.layers) {
    const start = loop ? 0 : Math.floor((l.delay ?? 0) * sampleRate);
    const attack = loop ? 0 : l.attack ?? 0;
    const hold = loop ? Infinity : l.hold ?? 0;
    const release = l.release ?? 0.1;
    const dur = loop ? def.loopSec! : attack + (l.hold ?? 0) + release;
    const f0 = l.freq ?? sampleRate;
    const f1 = l.freqEnd ?? f0;
    const lp0 = l.lowpass ?? 0;
    const lp1 = l.lowpassEnd ?? lp0;
    const hpA = l.highpass ? 1 - Math.exp((-2 * Math.PI * l.highpass) / sampleRate) : 0;
    const duty = l.duty ?? 0.5;
    let phase = 0;
    let vib = 0;
    let held = 0;
    let lp = 0;
    let hp = 0;
    const len = loop ? total : Math.min(total - start, Math.ceil(dur * sampleRate));
    for (let i = 0; i < len; i++) {
      const t = i / sampleRate;
      const k = loop ? 0 : Math.min(1, t / dur);
      // envelope
      let env: number;
      if (t < attack) env = t / attack;
      else if (t < attack + hold) env = 1;
      else env = Math.max(0, 1 - (t - attack - hold) / release);
      if (t < MIN_FADE && !loop) env *= t / MIN_FADE;
      // pitch
      let f = f1 === f0 ? f0 : f0 * Math.pow(f1 / f0, k);
      if (l.vibratoHz) {
        vib += l.vibratoHz / sampleRate;
        f *= 1 + Math.sin(vib * Math.PI * 2) * (l.vibratoDepth ?? 0);
      }
      phase += f / sampleRate;
      let s: number;
      if (l.wave === 'noise') {
        if (phase >= 1 || i === 0) {
          held = rngNext(rng) * 2 - 1;
          phase -= Math.floor(phase);
        }
        s = held;
      } else {
        phase -= Math.floor(phase);
        s = osc(l.wave, phase, duty);
      }
      if (lp0 > 0) {
        const fc = lp1 === lp0 ? lp0 : lp0 * Math.pow(lp1 / lp0, k);
        lp += (s - lp) * (1 - Math.exp((-2 * Math.PI * fc) / sampleRate));
        s = lp;
      }
      if (hpA > 0) {
        hp += (s - hp) * hpA;
        s -= hp;
      }
      out[start + i]! += s * env * l.gain;
    }
  }

  let buf = out;
  if (loop) {
    // The tail after n continues the waveform: blend it into the head, so sample n-1 -> 0 is seamless.
    for (let i = 0; i < fadeN; i++) {
      const w = i / fadeN;
      out[i] = out[i]! * w + out[n + i]! * (1 - w);
    }
    buf = out.subarray(0, n).slice();
  }
  let peak = 0;
  for (let i = 0; i < buf.length; i++) peak = Math.max(peak, Math.abs(buf[i]!));
  if (peak > 0) {
    const g = PEAK / peak;
    for (let i = 0; i < buf.length; i++) buf[i]! *= g;
  }
  return buf;
}
