import { addBot, createBotSystem, type BotSystem } from './bots';
import type { BotProfile } from './config';
import { PLAYABLE_HULLS } from './config';
import { TEAM_BOTS, TEAM_DUMMY, TEAM_PLAYERS } from './constants';
import { teamSpawns } from './map';
import { teamSeats, type MatchSettings } from './mode/settings';
import { rngPick } from './rng';
import type { TankState, World } from './sim/types';
import { addTank } from './sim/world';

export interface MatchSetup {
  bots: BotSystem;
  /** The `P` tank. */
  player: TankState;
  /** Tanks a human can drive: `P` first, then the allied bots (`b`). */
  slots: TankState[];
}

/**
 * Fills a fresh world with the map's tanks, the same way offline and on the
 * server (so the same seed gives the same match): `P`, practice targets,
 * allied dummies, enemy bots, allied bots. Bot hulls / turrets come from
 * world.rng. `P` gets no bot here; the server adds one while no human drives it.
 */
export function setupMatch(world: World, profile: BotProfile): MatchSetup {
  const map = world.map;
  const player = addTank(world, { team: TEAM_PLAYERS, hullId: 'medium', weaponId: 'kotyhoroshko', spawn: map.playerSpawns[0]! });
  for (const spawn of map.targetSpawns) addTank(world, { team: TEAM_DUMMY, hullId: 'dummy', weaponId: 'kotyhoroshko', spawn });
  // Allied dummy (half HP) to try healing with Mavka.
  for (const spawn of map.allySpawns) {
    const ally = addTank(world, { team: TEAM_PLAYERS, hullId: 'dummy', weaponId: 'kotyhoroshko', spawn });
    ally.hp = ally.maxHp / 2;
  }
  const weaponIds = Object.keys(world.config.weapons);
  const bots = createBotSystem(world);
  const slots = [player];
  const spawnBot = (team: number, spawn: (typeof map.botSpawns)[number]): TankState => {
    const tank = addTank(world, { team, hullId: rngPick(world.rng, PLAYABLE_HULLS), weaponId: rngPick(world.rng, weaponIds), spawn });
    addBot(bots, tank, profile);
    return tank;
  };
  for (const spawn of map.botSpawns) spawnBot(TEAM_BOTS, spawn);
  for (const spawn of map.allyBotSpawns) slots.push(spawnBot(TEAM_PLAYERS, spawn));
  return { bots, player, slots };
}

export interface BattleSetup {
  bots: BotSystem;
  /** Seats per team, in spawn order. Every seat starts with a bot; a human takes one over. */
  seats: [TankState[], TankState[]];
}

/**
 * Team battle: `teamSeats` tanks per team at the team's spawns (team 0
 * first), each driven by a bot with a hull / turret from world.rng, then the
 * practice dummies the map has. Same seed + settings = same battle.
 */
export function setupBattle(world: World, settings: MatchSettings, profile: BotProfile): BattleSetup {
  const map = world.map;
  const weaponIds = Object.keys(world.config.weapons);
  const bots = createBotSystem(world);
  const seats: [TankState[], TankState[]] = [[], []];
  for (let team = 0; team < 2; team++) {
    const spawns = teamSpawns(map, team);
    const n = teamSeats(settings, team);
    for (let i = 0; i < n; i++) {
      const tank = addTank(world, { team, hullId: rngPick(world.rng, PLAYABLE_HULLS), weaponId: rngPick(world.rng, weaponIds), spawn: spawns[i]! });
      addBot(bots, tank, profile);
      seats[team]!.push(tank);
    }
  }
  for (const spawn of map.targetSpawns) addTank(world, { team: TEAM_DUMMY, hullId: 'dummy', weaponId: 'kotyhoroshko', spawn });
  for (const spawn of map.allySpawns) {
    const ally = addTank(world, { team: TEAM_PLAYERS, hullId: 'dummy', weaponId: 'kotyhoroshko', spawn });
    ally.hp = ally.maxHp / 2;
  }
  return { bots, seats };
}
