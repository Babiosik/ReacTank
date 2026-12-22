import type { GameConfig } from '../config';
import type { GameEvent } from '../sim/types';

/**
 * Supply drop texts (stage 12b), pure. Event payload: sourceId = drop type
 * index + 1, value = crystals (announce: inside; pickup: credited). Only
 * announced types (the treasure) get a kill feed row; a 1-crystal box is a
 * sound and a «+1» over the own tank.
 */

/** Drop type config of an event's type index (undefined: unknown / hot-reloaded away). */
export function dropTypeOf(config: GameConfig, e: Pick<GameEvent, 'sourceId'>) {
  const id = Object.keys(config.drops.types)[e.sourceId - 1];
  return id === undefined ? undefined : config.drops.types[id];
}

/** «Скоро впаде скарб!» for an announced drop; '' when the type is not announced. */
export function dropAnnounceText(config: GameConfig, e: Pick<GameEvent, 'sourceId'>): string {
  const t = dropTypeOf(config, e);
  return t?.announce ? `Скоро впаде ${t.name.toLowerCase()}!` : '';
}

/** Kill feed text after the taker's name: «підібрав скарб (+100)»; '' for types without a row. */
export function dropPickupText(config: GameConfig, e: Pick<GameEvent, 'sourceId' | 'value'>): string {
  const t = dropTypeOf(config, e);
  if (!t?.announce) return '';
  return `підібрав ${t.name.toLowerCase()}${e.value > 0 ? ` (+${e.value})` : ''}`;
}

/**
 * «+1» over the own tank when the viewer's account got crystals, «+N» HP for
 * a medkit (stage 12c: the event value is the HP restored); '' otherwise.
 */
export function dropFloatText(e: Pick<GameEvent, 'type' | 'tankId' | 'value' | 'sourceId'>, viewerId: number, config?: GameConfig): string {
  if (e.tankId !== viewerId || e.value <= 0) return '';
  if (config && dropTypeOf(config, e)?.content.heal) return `+${Math.round(e.value)} HP`;
  return `+${e.value}`;
}

/** Float style: 'heal' for a medkit, else 'crystal'. */
export function dropFloatKind(config: GameConfig, e: Pick<GameEvent, 'sourceId'>): 'heal' | 'crystal' {
  return dropTypeOf(config, e)?.content.heal ? 'heal' : 'crystal';
}
