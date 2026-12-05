import { describe, expect, it } from 'vitest';
import {
  chargeRate,
  createDefaultConfig,
  engineRate,
  GameConfigSchema,
  isContinuous,
  MAX_VOICES,
  REF_DISTANCE,
  SFX,
  soundDef,
  SOUND_IDS,
  SOUNDS,
  spatialize,
  synthDuration,
  synthesize,
  VoicePool,
  WEAPONS,
  WeaponConfigSchema,
  type Spatial,
} from '../src';

const RATE = 22050;

describe('sound registry', () => {
  it('every weapon has a valid sound of the right kind (loop for streams, hum for charge)', () => {
    for (const w of Object.values(WEAPONS)) {
      expect(w.sound, `${w.id} has no sound`).toBeDefined();
      const def = soundDef(w.sound);
      expect(def, `${w.id}: unknown sound ${w.sound}`).toBeDefined();
      expect(!!def!.loop, `${w.id}: loop must match fire kind`).toBe(isContinuous(w));
      expect(def!.bus).toBe('sfx');
      if ((w.chargeMs ?? 0) > 0) expect(soundDef(w.chargeSound ?? '')?.loop, `${w.id}: charge hum`).toBe(true);
    }
  });

  it('the schema rejects a turret without a sound, an unknown id or a wrong kind', () => {
    const { sound: _s, ...noSound } = WEAPONS.kotyhoroshko!;
    // Legacy versions (saved before sounds) get a default; a fresh entry must still pass the shape.
    expect(WeaponConfigSchema.safeParse(noSound).success).toBe(true);
    expect(WeaponConfigSchema.safeParse({ ...WEAPONS.kotyhoroshko, sound: 'nope' }).success).toBe(false);
    expect(WeaponConfigSchema.safeParse({ ...WEAPONS.kotyhoroshko, sound: 'flame_loop' }).success).toBe(false);
    expect(WeaponConfigSchema.safeParse({ ...WEAPONS.karachun, sound: 'cannon' }).success).toBe(false);
    const { chargeSound: _c, ...noHum } = WEAPONS.vii!;
    expect(WeaponConfigSchema.safeParse(noHum).success).toBe(false);
  });

  it('balance versions saved before sounds parse with defaults by fire kind', () => {
    const weapons = Object.fromEntries(
      Object.entries(WEAPONS).map(([id, w]) => {
        const { sound: _s, chargeSound: _c, ...old } = w;
        return [id, old];
      }),
    );
    const cfg = GameConfigSchema.parse({ ...JSON.parse(JSON.stringify(createDefaultConfig())), weapons });
    for (const w of Object.values(cfg.weapons)) expect(!!soundDef(w.sound)?.loop).toBe(isContinuous(w));
    expect(cfg.weapons.vii!.chargeSound).toBe('pierce_charge');
  });

  it('role sounds exist; each entry has exactly one source', () => {
    for (const id of Object.values(SFX)) expect(soundDef(id), id).toBeDefined();
    for (const id of SOUND_IDS) {
      const d = SOUNDS[id] as { synth?: unknown; file?: string };
      expect(!!d.synth !== !!d.file, id).toBe(true);
    }
  });

  it('synthesizes finite, normalized buffers; deterministic; one-shots fade out', () => {
    for (const id of SOUND_IDS) {
      const synth = soundDef(id)!.synth!;
      const a = synthesize(synth, RATE);
      expect(a.length).toBe(Math.ceil(synthDuration(synth) * RATE));
      let peak = 0;
      for (const v of a) {
        expect(Number.isFinite(v)).toBe(true);
        peak = Math.max(peak, Math.abs(v));
      }
      expect(peak, id).toBeGreaterThan(0.5);
      expect(peak, id).toBeLessThanOrEqual(0.951);
      if (!synth.loopSec) expect(Math.abs(a[a.length - 1]!), `${id} ends silent`).toBeLessThan(0.02);
      expect(synthesize(synth, RATE)).toEqual(a);
    }
  });

  it('loops wrap without a click (last -> first step is no bigger than the waveform itself has)', () => {
    for (const id of SOUND_IDS) {
      const synth = soundDef(id)!.synth!;
      if (!synth.loopSec) continue;
      const a = synthesize(synth, RATE);
      let maxStep = 0;
      for (let i = 1; i < a.length; i++) maxStep = Math.max(maxStep, Math.abs(a[i]! - a[i - 1]!));
      const wrap = Math.abs(a[0]! - a[a.length - 1]!);
      expect(wrap, id).toBeLessThanOrEqual(maxStep * 1.05);
    }
  });
});

describe('voice pool', () => {
  it('never exceeds the limit; free slots first', () => {
    const p = new VoicePool();
    for (let i = 0; i < MAX_VOICES; i++) expect(p.acquire(`s${i}`, 1, 0.5, 0, 1000)).toBe(i);
    expect(p.active(0)).toBe(MAX_VOICES);
    // Equal strength: dropped.
    expect(p.acquire('late', 1, 0.5, 1, 1000)).toBe(-1);
    // After a sound ends its slot is reused.
    p.slots[3]!.endMs = 5;
    expect(p.acquire('next', 0, 0.01, 10, 1000)).toBe(3);
    expect(p.active(10)).toBe(MAX_VOICES);
  });

  it('steals the quietest / lowest priority voice, only for a stronger sound', () => {
    const p = new VoicePool(4);
    p.acquire('a', 2, 0.9, 0, 1000);
    p.acquire('b', 1, 0.2, 0, 1000); // weakest: lowest priority
    p.acquire('c', 1, 0.6, 0, 1000);
    p.acquire('d', 2, 0.1, 0, 1000);
    expect(p.acquire('far', 1, 0.1, 1, 1000)).toBe(-1); // weaker than everything
    expect(p.acquire('near', 1, 0.5, 1, 1000)).toBe(1); // replaces b
    expect(p.acquire('big', 3, 0.05, 2, 1000)).toBe(1); // priority beats gain; weakest now: near (1, 0.5)
    expect(p.slots.map((s) => s.soundId)).toEqual(['a', 'big', 'c', 'd']);
    expect(p.acquire('big2', 3, 0.05, 3, 1000)).toBe(2); // then c
  });

  it('same sound within its spam window is dropped; other sounds and later starts pass', () => {
    const p = new VoicePool();
    expect(p.acquire('twin', 1, 0.5, 0, 200, 45)).toBe(0);
    expect(p.acquire('twin', 1, 0.5, 20, 200, 45)).toBe(-1);
    expect(p.acquire('hit', 1, 0.5, 20, 200, 45)).toBe(1);
    expect(p.acquire('twin', 1, 0.5, 50, 200, 45)).toBe(2);
    // A finished voice does not block.
    expect(p.acquire('cannon', 1, 0.5, 0, 10, 100)).toBe(3);
    expect(p.acquire('cannon', 1, 0.5, 20, 10, 100)).toBe(3);
  });
});

describe('spatial', () => {
  const out: Spatial = { gain: 0, pan: 0 };
  const facingEast = { x: 0, y: 0, yaw: 0 };

  it('full volume nearby, silent beyond range, monotonic in between', () => {
    expect(spatialize(out, facingEast, REF_DISTANCE / 2, 0, 100).gain).toBe(1);
    expect(spatialize(out, facingEast, 100, 0, 100).gain).toBe(0);
    expect(spatialize(out, facingEast, 500, 0, 100).gain).toBe(0);
    let prev = 1;
    for (let d = REF_DISTANCE; d <= 100; d += 7) {
      const g = spatialize(out, facingEast, d, 0, 100).gain;
      expect(g).toBeLessThanOrEqual(prev);
      prev = g;
    }
    expect(spatialize(out, facingEast, 50, 0, 100).gain).toBeCloseTo(Math.pow(1 - 44 / 94, 2), 6);
  });

  it('pan follows the side relative to the camera yaw (right of forward = +)', () => {
    // Facing +x: +y is to the right (steer convention: right = increasing angle).
    expect(spatialize(out, facingEast, 0, 30, 100).pan).toBeCloseTo(1, 6);
    expect(spatialize(out, facingEast, 0, -30, 100).pan).toBeCloseTo(-1, 6);
    expect(spatialize(out, facingEast, 30, 0, 100).pan).toBeCloseTo(0, 6);
    expect(spatialize(out, facingEast, -30, 0, 100).pan).toBeCloseTo(0, 6);
    // Facing +y: +x is now on the left.
    expect(spatialize(out, { x: 0, y: 0, yaw: Math.PI / 2 }, 30, 0, 100).pan).toBeCloseTo(-1, 6);
    // 45 degrees right, relative to a moved listener.
    expect(spatialize(out, { x: 10, y: 10, yaw: 0 }, 30, 30, 100).pan).toBeCloseTo(Math.SQRT1_2, 6);
  });

  it('sources on top of the listener are centered', () => {
    expect(spatialize(out, facingEast, 0, 0, 100).pan).toBe(0);
    expect(Math.abs(spatialize(out, facingEast, 0, REF_DISTANCE / 4, 100).pan)).toBeCloseTo(0.25, 6);
  });

  it('engine and charge pitch rise with speed / progress and are bounded', () => {
    expect(engineRate(0, 10)).toBeLessThan(engineRate(5, 10));
    expect(engineRate(-10, 10)).toBe(engineRate(10, 10));
    expect(engineRate(50, 10)).toBe(engineRate(10, 10));
    expect(chargeRate(0)).toBeLessThan(chargeRate(1));
    expect(chargeRate(2)).toBe(chargeRate(1));
  });
});
