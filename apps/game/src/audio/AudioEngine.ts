import {
  MAX_VOICES,
  SFX,
  soundDef,
  SOUND_IDS,
  spatialize,
  synthesize,
  VoicePool,
  type Listener,
  type SoundBus,
  type SoundDef,
  type Spatial,
} from '@tanks/shared';
import type { AudioSettings } from '@tanks/shared';
import { settings } from '../app/settings';

/** Synthesized buffers are rendered at this rate (lo-fi on purpose: less CPU and memory). */
const SYNTH_RATE = 22050;
/** Looping channels (engines, streams, charge hums), separate from the one-shot pool. */
export const LOOP_CHANNELS = 8;
/** Smoothing time constant for loop gain / pan / pitch changes, seconds (no clicks). */
const LOOP_TAU = 0.05;
/** A released loop channel is reusable after its fade-out. */
const LOOP_RELEASE_MS = 250;
const SILENT = 0.003;

interface Voice {
  gain: GainNode;
  pan: StereoPannerNode;
  src: AudioBufferSourceNode | null;
  bus: SoundBus | '';
}

interface LoopChannel extends Voice {
  soundId: string;
  key: number;
  used: boolean;
  releasedAt: number;
  g: number;
  p: number;
  r: number;
}

const BUSES: readonly SoundBus[] = ['sfx', 'engine', 'ui'];

function isTyping(t: EventTarget | null): boolean {
  return t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement;
}

/**
 * All game audio. The AudioContext is created on the first click / key press
 * (browser autoplay rules), then every sound of the registry is synthesized
 * (or fetched, for `file` entries) once. One-shots go through a fixed pool of
 * MAX_VOICES gain -> pan chains (VoicePool decides who plays); loops use
 * LOOP_CHANNELS persistent looping sources whose gain / pan / pitch follow the
 * game each frame. Only the one-shot source node is created per play (Web
 * Audio sources are single-use by design).
 */
export class AudioEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private readonly buses = new Map<SoundBus, GainNode>();
  private readonly buffers = new Map<string, AudioBuffer>();
  private readonly pool = new VoicePool(MAX_VOICES);
  private readonly voices: Voice[] = [];
  private readonly loops: LoopChannel[] = [];
  private readonly sp: Spatial = { gain: 0, pan: 0 };
  readonly listener: Listener = { x: 0, y: 0, yaw: 0 };
  private readonly listeners = new Set<() => void>();

  /** Volumes live in the player settings (menu sliders, M, the account copy). */
  get settings(): Readonly<AudioSettings> {
    return settings.current.audio;
  }

  constructor() {
    settings.subscribe(() => {
      this.applyVolumes();
      for (const fn of this.listeners) fn();
    });
    window.addEventListener('pointerdown', this.unlock, true);
    window.addEventListener('keydown', this.unlock, true);
    window.addEventListener('keydown', this.onKey);
    // UI click for every button (lobby, garage, battle menu).
    window.addEventListener('click', (e) => {
      if ((e.target as Element | null)?.closest?.('button')) this.playUi(SFX.click);
    });
  }

  get ready(): boolean {
    return this.ctx !== null;
  }

  /** Settings changed (sliders / M): UI subscribes to stay in sync. */
  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  set(patch: Partial<AudioSettings>): void {
    settings.update({ audio: patch });
  }

  toggleMute(): void {
    this.set({ muted: !this.settings.muted });
  }

  private readonly onKey = (e: KeyboardEvent): void => {
    if (e.code === 'KeyM' && !e.repeat && !isTyping(e.target)) this.toggleMute();
  };

  private readonly unlock = (): void => {
    if (this.ctx) return;
    let ctx: AudioContext;
    try {
      ctx = new AudioContext({ latencyHint: 'interactive' });
    } catch {
      return; // no Web Audio: the game stays silent
    }
    window.removeEventListener('pointerdown', this.unlock, true);
    window.removeEventListener('keydown', this.unlock, true);
    this.ctx = ctx;
    const master = (this.master = ctx.createGain());
    master.connect(ctx.destination);
    for (const b of BUSES) {
      const g = ctx.createGain();
      g.connect(master);
      this.buses.set(b, g);
    }
    for (let i = 0; i < MAX_VOICES; i++) this.voices.push(this.makeVoice(ctx));
    for (let i = 0; i < LOOP_CHANNELS; i++) {
      const v = this.makeVoice(ctx);
      v.gain.gain.value = 0;
      this.loops.push({ ...v, soundId: '', key: -1, used: false, releasedAt: -1e9, g: 0, p: 0, r: 1 });
    }
    this.applyVolumes();
    this.loadSounds(ctx);
  };

  private makeVoice(ctx: AudioContext): Voice {
    const gain = ctx.createGain();
    const pan = ctx.createStereoPanner();
    gain.connect(pan);
    return { gain, pan, src: null, bus: '' };
  }

  /** Synthesizes one sound per task, so loading never blocks a frame for long. */
  private loadSounds(ctx: AudioContext): void {
    let i = 0;
    const next = (): void => {
      if (i >= SOUND_IDS.length) return;
      const id = SOUND_IDS[i++]!;
      const def = soundDef(id)!;
      if (def.file) {
        fetch(`${import.meta.env.BASE_URL}${def.file}`)
          .then((r) => r.arrayBuffer())
          .then((b) => ctx.decodeAudioData(b))
          .then((buf) => this.buffers.set(id, buf))
          .catch(() => console.warn(`sound ${id}: cannot load ${def.file}`));
      } else if (def.synth) {
        const data = synthesize(def.synth, SYNTH_RATE);
        const buf = ctx.createBuffer(1, data.length, SYNTH_RATE);
        buf.copyToChannel(data as Float32Array<ArrayBuffer>, 0);
        this.buffers.set(id, buf);
      }
      setTimeout(next, 0);
    };
    next();
  }

  private applyVolumes(): void {
    const ctx = this.ctx;
    if (!ctx || !this.master) return;
    const s = this.settings;
    this.master.gain.setTargetAtTime(s.muted ? 0 : s.master, ctx.currentTime, 0.02);
    this.buses.get('sfx')!.gain.value = s.sfx;
    this.buses.get('engine')!.gain.value = s.engine;
    this.buses.get('ui')!.gain.value = s.ui;
    // A muted context costs no CPU at all.
    if (s.muted) setTimeout(() => this.settings.muted && void ctx.suspend(), 60);
    else void ctx.resume();
  }

  private route(v: Voice, bus: SoundBus): void {
    if (v.bus === bus) return;
    if (v.bus) v.pan.disconnect();
    v.pan.connect(this.buses.get(bus)!);
    v.bus = bus;
  }

  private canPlay(): boolean {
    return this.ctx !== null && !this.settings.muted && this.ctx.state === 'running';
  }

  // ---------------------------------------------------------------- one-shots

  /** Positional one-shot at sim (x, y). */
  play(id: string, x: number, y: number, gainMul = 1): void {
    if (!this.canPlay()) return;
    const def = soundDef(id);
    if (!def) return;
    const s = spatialize(this.sp, this.listener, x, y, def.range ?? 80);
    this.start(id, def, s.gain * gainMul, s.pan);
  }

  /** Non-positional (UI, hits on the local player). */
  playUi(id: string, gainMul = 1): void {
    if (!this.canPlay()) return;
    const def = soundDef(id);
    if (def) this.start(id, def, gainMul, 0);
  }

  private start(id: string, def: SoundDef, gain: number, pan: number): void {
    const buf = this.buffers.get(id);
    const g = gain * def.volume;
    if (!buf || g < SILENT) return;
    const idx = this.pool.acquire(id, def.priority, g, performance.now(), buf.duration * 1000, def.spamMs);
    if (idx < 0) return;
    const v = this.voices[idx]!;
    if (v.src) {
      v.src.onended = null;
      v.src.stop();
      v.src.disconnect();
    }
    this.route(v, def.bus);
    const src = this.ctx!.createBufferSource();
    src.buffer = buf;
    src.connect(v.gain);
    v.gain.gain.value = g;
    v.pan.pan.value = pan;
    src.start();
    v.src = src;
  }

  // ---------------------------------------------------------------- loops

  /** Call once per frame before loop(); channels not claimed by endLoops() fade out. */
  beginLoops(): void {
    for (const c of this.loops) c.used = false;
  }

  /**
   * Keeps a looping sound playing for `key` (e.g. tankId * 4 + kind) this
   * frame. Positional when `x` is a number; `rate` = playback rate (pitch).
   * Returns false when no channel is free (the caller drops the sound).
   */
  loop(key: number, id: string, x: number | null, y: number, gainMul: number, rate = 1): boolean {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return false;
    const def = soundDef(id);
    const buf = this.buffers.get(id);
    if (!def || !buf) return false;
    let gain = gainMul * def.volume;
    let pan = 0;
    if (x !== null) {
      const s = spatialize(this.sp, this.listener, x, y, def.range ?? 60);
      gain *= s.gain;
      pan = s.pan;
    }
    let c: LoopChannel | undefined;
    for (const l of this.loops) if (!l.used && l.key === key && l.soundId === id) c = l;
    if (!c) {
      if (gain < SILENT) return false;
      const now = performance.now();
      for (const l of this.loops) {
        if (!l.used && (l.key === -1 || now - l.releasedAt > LOOP_RELEASE_MS) && l.g === 0) {
          c = l;
          break;
        }
      }
      if (!c) return false;
      if (c.soundId !== id) {
        if (c.src) {
          c.src.stop();
          c.src.disconnect();
        }
        this.route(c, def.bus);
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.loop = true;
        src.connect(c.gain);
        c.gain.gain.value = 0;
        src.start(0, ((key * 0.37) % 1) * buf.duration); // engines must not phase together
        c.src = src;
        c.soundId = id;
        c.r = 1;
      }
      c.key = key;
    }
    c.used = true;
    this.target(c, gain, pan, rate);
    return true;
  }

  /** Fades out every channel not claimed this frame. */
  endLoops(): void {
    const now = performance.now();
    for (const c of this.loops) {
      if (c.used || c.g === 0) continue;
      this.target(c, 0, c.p, c.r);
      c.g = 0;
      c.releasedAt = now;
    }
  }

  /** Silences all loops at once (leaving the battle / menu). */
  stopLoops(): void {
    this.beginLoops();
    this.endLoops();
  }

  private target(c: LoopChannel, gain: number, pan: number, rate: number): void {
    const t = this.ctx!.currentTime;
    if (Math.abs(gain - c.g) > 0.004 || (gain === 0) !== (c.g === 0)) {
      c.gain.gain.setTargetAtTime(gain, t, LOOP_TAU);
      c.g = gain;
    }
    if (Math.abs(pan - c.p) > 0.02) {
      c.pan.pan.setTargetAtTime(pan, t, LOOP_TAU);
      c.p = pan;
    }
    if (c.src && Math.abs(rate - c.r) > 0.005) {
      c.src.playbackRate.setTargetAtTime(rate, t, LOOP_TAU);
      c.r = rate;
    }
  }

  /** Voices playing now (debug). */
  activeVoices(): number {
    return this.pool.active(performance.now());
  }
}

/** The one engine of the page (lobby clicks and battles share it). */
export const audio = new AudioEngine();
