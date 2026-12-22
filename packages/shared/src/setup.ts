import { addBot, createBotSystem, resolveBotSkill, type BotSystem } from './bots';
import { PLAYABLE_HULLS } from './config';
import { TEAM_BLUE, TEAM_DUMMY } from './constants';
import type { Spawn } from './map';
import type { MapDef } from './maps';
import { teamSeats, type MatchSettings } from './mode/settings';
import { rngPick } from './rng';
import { pickSpawn } from './sim/spawn';
import type { TankState, World } from './sim/types';
import { addTank } from './sim/world';

const spawnTmp: Spawn = { x: 0, y: 0, angle: 0 };

/** Adds a team tank at a point of its zone (pickSpawn: free, out of enemy sight). */
function addTeamTank(world: World, team: number, hullId: string, weaponId: string): TankState {
  const hull = world.res.hulls[hullId]![0]!;
  if (!pickSpawn(world, team, hull.radius, null, spawnTmp)) throw new Error(`Map has no spawn zone for team ${team}`);
  return addTank(world, { team, hullId, weaponId, spawn: spawnTmp });
}

function addDummies(world: World): void {
  for (const spawn of world.map.targetSpawns) addTank(world, { team: TEAM_DUMMY, hullId: 'dummy', weaponId: 'kotyhoroshko', spawn });
  // Allied dummy (half HP) to try healing with Mavka.
  for (const spawn of world.map.allySpawns) {
    const ally = addTank(world, { team: TEAM_BLUE, hullId: 'dummy', weaponId: 'kotyhoroshko', spawn });
    ally.hp = ally.maxHp / 2;
  }
}

export interface BattleSetup {
  bots: BotSystem;
  /** Seats per team. Every seat starts with a bot; a human takes one over. */
  seats: [TankState[], TankState[]];
}

/**
 * Team battle: `teamSeats` tanks per team in the team's zone (blue first,
 * points from pickSpawn), each driven by a bot with a hull / turret from
 * world.rng, then the practice dummies the map has. Same seed + settings =
 * same battle. Bots start with the rank 1 skill; Match gives each the skill
 * of its own rank once the bot identities are rolled.
 */
export function setupBattle(world: World, settings: MatchSettings, def?: MapDef): BattleSetup {
  const profile = resolveBotSkill(world.config, 1);
  const weaponIds = Object.keys(world.config.weapons);
  const bots = createBotSystem(world);
  const seats: [TankState[], TankState[]] = [[], []];
  for (let team = 0; team < 2; team++) {
    const n = teamSeats(settings, team, def);
    for (let i = 0; i < n; i++) {
      const tank = addTeamTank(world, team, rngPick(world.rng, PLAYABLE_HULLS), rngPick(world.rng, weaponIds));
      addBot(bots, tank, profile);
      seats[team]!.push(tank);
    }
  }
  addDummies(world);
  return { bots, seats };
}
