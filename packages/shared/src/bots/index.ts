import { weaponHeals } from '../config';
import { STEP_MS } from '../constants';
import type { TankState, World } from '../sim/types';
import { createBrain, HEAL_CALL_MS, think, thinkInterval, type BotBrain } from './brain';
import { tankWeapon } from '../sim/gear';
import { drive } from './drive';
import { hasFeature, type BotProfile } from './skill';
import { createNavGrid, type NavGrid } from './nav';

export * from './aim';
export * from './brain';
export * from './drive';
export * from './nav';
export * from './skill';
export * from './tactics';
export * from './objective';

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

/**
 * An ally asked for healing (quick chat): every bot of that team whose weapon
 * heals (onHit data) and who has the support feature makes the caller its preferred patient for HEAL_CALL_MS.
 * Returns how many healers answered.
 */
export function requestHealing(sys: BotSystem, world: World, caller: TankState): number {
  let n = 0;
  for (const b of sys.bots) {
    if (b.tank === caller || b.tank.team !== caller.team || !weaponHeals(tankWeapon(world, b.tank)) || !hasFeature(b.profile, 'support')) continue;
    b.caller = caller;
    b.callMs = HEAL_CALL_MS;
    n++;
  }
  return n;
}
