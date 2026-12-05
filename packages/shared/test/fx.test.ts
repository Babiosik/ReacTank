import { describe, expect, it } from 'vitest';
import {
  CameraShake,
  createDefaultConfig,
  EventType,
  FX_BUDGET,
  fxCount,
  hitMarkerFor,
  lighten,
  lowHpVignette,
  mixHex,
  SlotPool,
  smokeRate,
  statusColors,
  type GameEvent,
} from '../src';

function ev(over: Partial<GameEvent>): GameEvent {
  return { type: EventType.Hit, x: 0, y: 0, z: 0, x2: 0, y2: 0, z2: 0, tankId: 2, sourceId: 1, value: 10, weaponId: 'kotyhoroshko', ...over };
}

describe('SlotPool', () => {
  it('hands out free slots, then recycles the oldest when full', () => {
    const p = new SlotPool(3);
    expect([p.acquire(), p.acquire(), p.acquire()]).toEqual([0, 1, 2]);
    expect(p.active).toBe(3);
    // overflow: oldest (0) first, then 1
    expect(p.acquire()).toBe(0);
    expect(p.acquire()).toBe(1);
    expect(p.active).toBe(3);
    expect(p.acquire()).toBe(2);
  });

  it('reuses released slots before stealing', () => {
    const p = new SlotPool(4);
    for (let i = 0; i < 4; i++) p.acquire();
    p.release(2);
    expect(p.active).toBe(3);
    expect(p.isBusy(2)).toBe(false);
    expect(p.acquire()).toBe(2);
    p.release(2);
    p.release(2); // double release is harmless
    expect(p.active).toBe(3);
    p.clear();
    expect(p.active).toBe(0);
    expect(p.acquire()).toBe(0);
  });
});

describe('fx budget', () => {
  it('scales counts by preset, low is the leanest', () => {
    const avg = (scale: number) => {
      let s = 0;
      for (let i = 0; i < 100; i++) s += fxCount(20, scale, i / 100);
      return s / 100;
    };
    expect(avg(FX_BUDGET.low.scale)).toBeCloseTo(7, 0);
    expect(avg(FX_BUDGET.ultra.scale)).toBeCloseTo(20, 0);
    expect(FX_BUDGET.low.scale).toBeLessThan(FX_BUDGET.medium.scale);
    expect(FX_BUDGET.medium.scale).toBeLessThan(FX_BUDGET.high.scale);
  });

  it('a burst never vanishes entirely, empty stays empty', () => {
    expect(fxCount(1, 0.35, 0)).toBe(1);
    expect(fxCount(0, 1, 0.9)).toBe(0);
    expect(fxCount(5, 0, 0.9)).toBe(0);
  });
});

describe('hit markers', () => {
  it('only confirmed hits / kills by the viewer count', () => {
    expect(hitMarkerFor(ev({}), 1)).toBe('hit');
    expect(hitMarkerFor(ev({ type: EventType.Kill, value: 0 }), 1)).toBe('kill');
    // someone else's hit, a hit on me, my own muzzle flash / pierce / explosion
    expect(hitMarkerFor(ev({ sourceId: 3 }), 1)).toBeNull();
    expect(hitMarkerFor(ev({ tankId: 1 }), 1)).toBeNull();
    expect(hitMarkerFor(ev({ type: EventType.Fire, tankId: -1 }), 1)).toBeNull();
    expect(hitMarkerFor(ev({ type: EventType.Pierce, tankId: -1 }), 1)).toBeNull();
    expect(hitMarkerFor(ev({ type: EventType.Explode, tankId: 2, value: 4 }), 1)).toBeNull();
    expect(hitMarkerFor(ev({ value: 0 }), 1)).toBeNull();
  });
});

describe('feel', () => {
  it('shake builds up near explosions, decays, and can be turned off', () => {
    const s = new CameraShake();
    s.explosion(100, 4);
    expect(s.trauma).toBe(0);
    s.explosion(2, 4);
    const near = s.trauma;
    expect(near).toBeGreaterThan(0);
    s.update(0.1);
    expect(s.trauma).toBeLessThan(near);
    s.update(10);
    expect(s.trauma).toBe(0);
    expect(s.offset(0)).toBe(0);
    s.enabled = false;
    s.hitMe(50, 100);
    expect(s.trauma).toBe(0);
  });

  it('vignette and smoke start below their HP thresholds', () => {
    expect(lowHpVignette(0.8, true)).toBe(0);
    expect(lowHpVignette(0.1, true)).toBeGreaterThan(0.5);
    expect(lowHpVignette(0.1, false)).toBe(0);
    expect(smokeRate(0.5)).toBe(0);
    expect(smokeRate(0.05)).toBeGreaterThan(smokeRate(0.25));
  });

  it('colours come from weapon data', () => {
    expect(mixHex(0x000000, 0xffffff, 0.5)).toBe(0x808080);
    expect(lighten(0xff0000, 1)).toBe(0xffffff);
    const cfg = createDefaultConfig();
    const c = statusColors(cfg, { burn: 0, slow: 0 });
    const burner = Object.values(cfg.weapons).find((w) => w.onHit.some((e) => 'burn' in e))!;
    const freezer = Object.values(cfg.weapons).find((w) => w.onHit.some((e) => 'slow' in e))!;
    expect(c.burn).toBe(burner.color);
    expect(c.slow).toBe(freezer.color);
  });
});
