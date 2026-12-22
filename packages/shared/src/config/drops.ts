import type { BuffConfig, DropsConfig, DropSymbol, DropTypeConfig } from './types';

/**
 * Built-in supply drops (stage 12b; buffs and the medkit stage 12c).
 * Frequencies are tuned with the economy simulator (progression/economy.ts,
 * test/economy.test.ts): boxes bring a player ~10 % of all crystals, the
 * treasure lands about once per 2.5 h of a battle. The regular timer picks by
 * weight: a crystal still lands every ~25 s (8 of 12 at a mean 16.7 s), some
 * buff / medkit every ~50 s. Ids are fixed (the snapshot sends the type by
 * key index; new ids only append).
 */
/** A regular buff box (stage 12c): no crystals, lies 30 s. */
function buffDrop(id: string, name: string, buff: BuffConfig | undefined, color: number, symbol: DropSymbol): DropTypeConfig {
  return {
    id,
    name,
    content: buff ? { crystals: 0, buff } : { crystals: 0 },
    event: false,
    weight: 1,
    announceMs: 3000,
    announce: false,
    fallMs: 5000,
    lifeMs: 30_000,
    size: 0.9,
    color,
    glow: false,
    symbol,
  };
}

export const DEFAULT_DROPS: DropsConfig = {
  enabled: true,
  intervalMs: 16_667,
  eventIntervalMs: 9_000_000,
  maxActive: 6,
  clearance: 2,
  types: {
    crystal: {
      id: 'crystal',
      name: 'Кристал',
      content: { crystals: 1 },
      event: false,
      weight: 8,
      announceMs: 3000,
      announce: false,
      fallMs: 5000,
      lifeMs: 45_000,
      size: 0.8,
      color: 0x3fa9f5,
      glow: false,
      symbol: 'none',
    },
    treasure: {
      id: 'treasure',
      name: 'Скарб',
      content: { crystals: 100 },
      event: true,
      weight: 1,
      announceMs: 10_000,
      announce: true,
      fallMs: 12_000,
      lifeMs: 120_000,
      size: 1.5,
      color: 0xffc23a,
      glow: true,
      symbol: 'none',
    },
    power: buffDrop('power', 'Сила', { stat: 'damage', multiplier: 1.5, durationMs: 15_000 }, 0xe8423a, 'power'),
    armor: buffDrop('armor', 'Броня', { stat: 'armor', multiplier: 0.5, durationMs: 15_000 }, 0x3d74ff, 'shield'),
    speed: buffDrop('speed', 'Швидкість', { stat: 'speed', multiplier: 1.35, durationMs: 15_000 }, 0xffd21f, 'speed'),
    medkit: { ...buffDrop('medkit', 'Аптечка', undefined, 0x3fd35c, 'cross'), content: { crystals: 0, heal: { fraction: 0.5 } } },
  },
};

/** Drop type ids in key order: the wire index of a type (NetDrop.type). */
export function dropTypeIds(drops: DropsConfig): string[] {
  return Object.keys(drops.types);
}
