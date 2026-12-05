import type { BotProfile } from '../config';
import { STEP_MS } from '../constants';
import type { TankState, World } from '../sim/types';
import { createBrain, drive, think, thinkInterval, type BotBrain } from './brain';
import { createNavGrid, type NavGrid } from './nav';

export * from './aim';
export * from './brain';
export * from './nav';

/**
 * Offline bots. A bot is a function that fills the same TankInput a player
 * fills; the simulation can't tell the difference. Pure and deterministic
 * (randomness only from world.rng), so stage 4 runs it on the server as is.
 */
export interface BotSystem {
  nav: NavGrid;
  bots: BotBrain[];
}

export function createBotSystem(world: World): BotSystem {
  return { nav: createNavGrid(world.map), bots: [] };
}

export function addBot(sys: BotSystem, tank: TankState, profile: BotProfile): BotBrain {
  const b = createBrain(tank, profile);
  sys.bots.push(b);
  return b;
}

/** Changes the difficulty of every bot (takes effect on its next think). */
export function setBotsProfile(sys: BotSystem, profile: BotProfile): void {
  for (let i = 0; i < sys.bots.length; i++) sys.bots[i]!.profile = profile;
}

/**
 * Call once per tick, right before stepWorld. Each bot thinks at its
 * profile's thinkHz, staggered by tank id so thinking spreads over ticks;
 * its input is refreshed every tick so steering and turret stay smooth.
 */
export function updateBots(sys: BotSystem, world: World): void {
  const bots = sys.bots;
  for (let i = 0; i < bots.length; i++) {
    const b = bots[i]!;
    const interval = thinkInterval(b.profile);
    if ((world.tick + b.tank.id) % interval === 0) think(world, sys.nav, b, interval * STEP_MS);
    drive(world, b);
  }
}
