import { describe, expect, it } from 'vitest';
import {
  buildPatternAtlas,
  canBuy,
  DEFAULT_PAINTS,
  migrateOwnPatterns12,
  migratePaintPatterns12,
  createDefaultConfig,
  createRng,
  defaultMatchSettings,
  defaultPaint,
  emptyProgress,
  fillConfigDefaults,
  GUEST_PROGRESS,
  itemState,
  Match,
  ownedPaint,
  ownsItem,
  PAINT_PATTERNS,
  parseGameConfig,
  PATTERN_ATLAS_SIZE,
  PATTERN_CELL,
  PATTERN_PAD,
  PATTERN_TILE,
  patternAt,
  patternTile,
  rankForXp,
  rollBotPaint,
  type GameConfig,
  type PlayerProgress,
} from '../src';

const config = createDefaultConfig();
const settings = defaultMatchSettings({ mapId: 'sandbox', killLimit: undefined });
const xpOfRank = (rank: number) => config.progression.ranks[rank - 1]!.xp;

describe('paint data', () => {
  it('the built-in config has 21 paints, one free at rank 1, all valid', () => {
    const ids = Object.keys(config.paints);
    expect(ids.length).toBe(21);
    expect(parseGameConfig(config).ok).toBe(true);
    expect(Object.values(config.paints).filter((p) => p.rankRequired === 1 && p.price === 0).map((p) => p.id)).toEqual(['steppe']);
    expect(Object.values(config.paints).filter((p) => p.pattern !== 'none').length).toBeGreaterThanOrEqual(6);
  });

  it('validation: colors, pattern, rank, a free default paint, fixed ids', () => {
    const bad = (mutate: (c: GameConfig) => void) => {
      const c = createDefaultConfig();
      mutate(c);
      return parseGameConfig(c);
    };
    expect(bad((c) => (c.paints.kalyna!.primary = 0x1000000)).ok).toBe(false);
    expect(bad((c) => (c.paints.kalyna!.primary = -1)).ok).toBe(false);
    expect(bad((c) => ((c.paints.kalyna as { pattern: string }).pattern = 'tartan')).ok).toBe(false);
    expect(bad((c) => (c.paints.kalyna!.rankRequired = 99)).ok).toBe(false);
    expect(bad((c) => (c.paints.kalyna!.patternScale = 0)).ok).toBe(false);
    expect(bad((c) => (c.paints.steppe!.price = 10)).ok).toBe(false); // no free paint left
    const renamed = bad((c) => {
      const { kalyna, ...rest } = c.paints;
      c.paints = { ...rest, viburnum: { ...kalyna!, id: 'viburnum' } };
    });
    expect(renamed.ok).toBe(false);
    // a recolor / new price is fine
    expect(bad((c) => Object.assign(c.paints.kalyna!, { primary: 0x123456, price: 5, pattern: 'camo' })).ok).toBe(true);
  });

  it('balance versions saved before paints get the built-in ones', () => {
    const { paints: _drop, ...old } = createDefaultConfig();
    const r = parseGameConfig(old);
    expect(r.ok).toBe(true);
    if (r.ok) expect(Object.keys(r.config.paints)).toEqual(Object.keys(config.paints));
    expect((fillConfigDefaults(old) as GameConfig).paints.vyshyvanka!.name).toBe('Вишиванка');
  });
  it('versions saved with the 12 stage 9c paints get the stage 11 ones appended, edits kept', () => {
    const old = createDefaultConfig();
    const keep = Object.keys(old.paints).slice(0, 12);
    old.paints = Object.fromEntries(keep.map((k) => [k, old.paints[k]!]));
    old.paints.kalyna!.price = 7;
    const r = parseGameConfig(old);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(Object.keys(r.config.paints)).toEqual(Object.keys(config.paints));
      expect(r.config.paints.kalyna!.price).toBe(7);
      expect(r.config.paints.hrim!.pattern).toBe('hrim');
    }
  });
});

describe('paint ownership', () => {
  it('guests have the default paint only; locked / buyable by rank', () => {
    expect(ownsItem(config, null, 'paint', 'steppe')).toBe(true);
    expect(ownsItem(config, GUEST_PROGRESS, 'paint', 'kalyna')).toBe(false);
    expect(itemState(config, GUEST_PROGRESS, 'paint', 'kalyna')).toBe('locked');
    expect(itemState(config, { ...emptyProgress(), xp: xpOfRank(6) }, 'paint', 'kalyna')).toBe('buy');
    expect(defaultPaint(config, null)).toBe('steppe');
    expect(ownsItem(config, null, 'paint', 'nope')).toBe(false);
  });

  it('buying: rank, crystals, already owned; old progress without `paints` still works', () => {
    const p: PlayerProgress = { ...emptyProgress(), xp: xpOfRank(6), crystals: 240 };
    expect(canBuy(config, p, 'paint', 'kalyna')).toEqual({ ok: false, reason: 'crystals' });
    expect(canBuy(config, { ...p, crystals: 250 }, 'paint', 'kalyna')).toEqual({ ok: true, price: 250 });
    expect(canBuy(config, { ...p, crystals: 5000 }, 'paint', 'vyshyvanka')).toEqual({ ok: false, reason: 'rank' });
    expect(canBuy(config, p, 'paint', 'steppe')).toEqual({ ok: false, reason: 'owned' });
    expect(canBuy(config, p, 'paint', 'tartan')).toEqual({ ok: false, reason: 'unknown' });
    const bought: PlayerProgress = { ...p, paints: ['kalyna'] };
    expect(ownsItem(config, bought, 'paint', 'kalyna')).toBe(true);
    expect(canBuy(config, { ...bought, crystals: 500 }, 'paint', 'kalyna')).toEqual({ ok: false, reason: 'owned' });
    const legacy = { xp: 0, crystals: 0, hulls: [], weapons: [] } as PlayerProgress;
    expect(ownedPaint(config, legacy, 'kalyna')).toBe('steppe');
  });

  it('picking: an owned paint is kept, anything else falls back to the default', () => {
    const p: PlayerProgress = { ...emptyProgress(), xp: xpOfRank(6), paints: ['vyshyvanka'] };
    expect(ownedPaint(config, p, 'vyshyvanka')).toBe('vyshyvanka');
    expect(ownedPaint(config, p, 'kalyna')).toBe('steppe');
    expect(ownedPaint(config, p, 42)).toBe('steppe');
    expect(ownedPaint(config, p, undefined)).toBe('steppe');
  });
});

describe('Match: paints travel with the roster, never with the sim', () => {
  it('join / garage: owned paint in the scoreboard and Welcome; a forged one becomes the default', () => {
    const m = new Match({ settings, seed: 1 });
    const progress: PlayerProgress = { ...emptyProgress(), xp: xpOfRank(6), paints: ['vyshyvanka'] };
    const a = m.join('a', { accountId: 1, progress, paintId: 'vyshyvanka' })!;
    const g = m.join('g', { progress: GUEST_PROGRESS, paintId: 'kupala' })!;
    const row = (id: number) => m.scoreboard().find((r) => r.tankId === id)!;
    expect(row(a.tank.id).paintId).toBe('vyshyvanka');
    expect(row(g.tank.id).paintId).toBe('steppe');
    expect(m.welcome(a).tanks.find((t) => t.id === g.tank.id)!.paintId).toBe('steppe');
    const v = m.statsVersion;
    m.requestPaint('a', 'kupala'); // not owned
    expect(row(a.tank.id).paintId).toBe('steppe');
    expect(m.statsVersion).toBeGreaterThan(v);
    m.requestPaint('a', 'vyshyvanka');
    expect(m.paintOf(a.tank.id)).toBe('vyshyvanka');
    // carried into the next round
    const next = m.nextRound(2);
    expect(next.paintOf(next.players.get('a')!.tank.id)).toBe('vyshyvanka');
  });

  it('unrestricted players (offline sandbox) may pick any known paint', () => {
    const m = new Match({ settings, seed: 1 });
    const p = m.join('x', { paintId: 'kupala' })!;
    expect(m.paintOf(p.tank.id)).toBe('kupala');
    m.requestPaint('x', 'tartan');
    expect(m.paintOf(p.tank.id)).toBe('steppe');
  });

  it('bots wear paints open at their rank; same seed = same paints', () => {
    const m = new Match({ settings: { ...settings, botsPerTeam: 5 }, seed: 4 });
    m.join('a', { accountId: 1, progress: { ...emptyProgress(), xp: 0 } });
    const bots = m.scoreboard().filter((r) => r.bot);
    for (const r of bots) expect(config.paints[r.paintId]!.rankRequired).toBeLessThanOrEqual(1 + config.progression.botGear.rankSpread);
    const again = new Match({ settings: { ...settings, botsPerTeam: 5 }, seed: 4 });
    again.join('a', { accountId: 1, progress: { ...emptyProgress(), xp: 0 } });
    expect(again.scoreboard().filter((r) => r.bot).map((r) => r.paintId)).toEqual(bots.map((r) => r.paintId));
    const rng = createRng(9);
    for (let i = 0; i < 50; i++) expect(config.paints[rollBotPaint(config, 3, rng)]!.rankRequired).toBeLessThanOrEqual(3);
  });

  it('a paint never changes stats: different paints / recolored config = the same simulation', () => {
    const run = (paintId: string, cfg: GameConfig) => {
      const m = new Match({ settings: { ...settings, botsPerTeam: 3 }, seed: 11, config: cfg });
      m.join('x', { paintId, hullId: 'velet', weaponId: 'perun' });
      for (let i = 0; i < 300; i++) m.step();
      const tanks = m.world.tanks.map((t) => [t.x, t.y, t.angle, t.turretAngle, t.hp, t.maxHp, t.alive, t.hullId, t.weaponId]);
      const stats = m.scoreboard().map(({ paintId: _p, ...r }) => r);
      return { tanks, stats, rng: m.world.rng };
    };
    const recolored = createDefaultConfig();
    for (const p of Object.values(recolored.paints)) Object.assign(p, { primary: 0xff00ff, pattern: 'stripes', price: 1, rankRequired: 1 });
    const base = run('steppe', config);
    expect(run('kupala', config)).toEqual(base);
    expect(run('vyshyvanka', recolored)).toEqual(base);
  });
});

describe('pattern atlas', () => {
  it('deterministic, tileable masks; one atlas cell per pattern', () => {
    expect(buildPatternAtlas()).toEqual(buildPatternAtlas());
    expect(PATTERN_ATLAS_SIZE).toBeLessThanOrEqual(1024);
    const cells = new Set(PAINT_PATTERNS.map((p) => `${patternTile(p).col},${patternTile(p).row}`));
    expect(cells.size).toBe(PAINT_PATTERNS.length);
    for (const p of PAINT_PATTERNS) {
      const used = new Set<number>();
      for (let y = 0; y < PATTERN_TILE; y += 3) {
        for (let x = 0; x < PATTERN_TILE; x += 3) {
          const c = patternAt(p, x, y);
          used.add(c);
          expect(patternAt(p, x + PATTERN_TILE, y - PATTERN_TILE)).toBe(c);
        }
      }
      if (p === 'none') expect([...used]).toEqual([0]);
      else expect(used.size).toBeGreaterThanOrEqual(2);
    }
  });

  it('each cell = the tile with a wrapped border (mipmaps never read the neighbour cell)', () => {
    const a = buildPatternAtlas();
    const at = (p: (typeof PAINT_PATTERNS)[number], cx: number, cy: number) => {
      const { col, row } = patternTile(p);
      const o = ((row * PATTERN_CELL + cy) * PATTERN_ATLAS_SIZE + col * PATTERN_CELL + cx) * 4;
      return a[o] ? 0 : a[o + 1] ? 1 : 2;
    };
    for (const p of ['steppe', 'kalyna', 'digital'] as const) {
      for (let i = 0; i < PATTERN_CELL; i += 7) {
        expect(at(p, i, 0)).toBe(patternAt(p, i - PATTERN_PAD, -PATTERN_PAD));
        expect(at(p, 0, i)).toBe(at(p, PATTERN_TILE, i)); // left border = the tile's right edge
        expect(at(p, i, PATTERN_PAD)).toBe(patternAt(p, i - PATTERN_PAD, 0));
      }
    }
  });

  it('Stable Diffusion masks are blobs, not 4 px columns (build.mjs read RGBA as RGB before stage 12)', () => {
    for (const p of PAINT_PATTERNS.filter((x) => x !== 'none')) {
      let same = 0;
      for (let y = 0; y < PATTERN_TILE; y++) for (let x = 0; x < PATTERN_TILE; x++) if (patternAt(p, x, y) === patternAt(p, x + 1, y)) same++;
      expect(same / PATTERN_TILE ** 2, p).toBeGreaterThan(0.7);
    }
  });

  it('every atlas pixel is exactly one of the three colors', () => {
    const a = buildPatternAtlas();
    for (let i = 0; i < a.length; i += 4 * 97) {
      expect(a[i]! + a[i + 1]! + a[i + 2]!).toBe(255);
      expect(a[i + 3]).toBe(255);
    }
  });
});

describe('stage 12 paint patterns', () => {
  it('Калина, Козацька ніч, Соняшник have patterns now; stored plain versions migrate (edited colors kept)', () => {
    for (const id of ['kalyna', 'kozatska_nich', 'sonyashnyk']) expect(DEFAULT_PAINTS[id]!.pattern).not.toBe('none');
    const old = createDefaultConfig() as unknown as { paints: Record<string, Record<string, unknown>> };
    Object.assign(old.paints.kalyna!, { pattern: 'none', patternScale: 0.5, primary: 0xa02a26, secondary: 0x5e1a18, accent: 0x3e6a30 });
    Object.assign(old.paints.sonyashnyk!, { pattern: 'none', primary: 0x123456 });
    const m = migratePaintPatterns12(old);
    expect(m.paints.kalyna).toMatchObject({ pattern: 'kalyna', patternScale: DEFAULT_PAINTS.kalyna!.patternScale, primary: DEFAULT_PAINTS.kalyna!.primary });
    expect(m.paints.sonyashnyk).toMatchObject({ pattern: 'sunflower', primary: 0x123456 });
    expect(old.paints.kalyna!.pattern).toBe('none'); // input untouched
    expect(migratePaintPatterns12(m)).toBe(m); // idempotent
    expect(parseGameConfig(m).ok).toBe(true);
  });

  it('paints on borrowed stripy variants move to their own patterns, edited colors kept', () => {
    const old = createDefaultConfig() as unknown as { paints: Record<string, Record<string, unknown>> };
    Object.assign(old.paints.hrim!, { pattern: 'tiger_3', primary: 0x3a2e4a, secondary: 0x1c1626, accent: 0xe0b040 });
    Object.assign(old.paints.kovyla!, { pattern: 'steppe_3', primary: 0x123456 });
    Object.assign(old.paints.burevii!, { pattern: 'tiger' }); // picked by hand: left alone
    const m = migrateOwnPatterns12(old);
    expect(m.paints.hrim).toMatchObject({ pattern: 'hrim', primary: DEFAULT_PAINTS.hrim!.primary });
    expect(m.paints.kovyla).toMatchObject({ pattern: 'kovyla', primary: 0x123456 });
    expect(m.paints.burevii!.pattern).toBe('tiger');
    expect(migrateOwnPatterns12(m)).toBe(m);
    expect(parseGameConfig(m).ok).toBe(true);
  });
});
