/** Simulation runs at a fixed rate on both client and (later) server. */
export const TICK_RATE = 30;
export const DT = 1 / TICK_RATE;
export const STEP_MS = 1000 / TICK_RATE;

/** Teams are equal: humans and bots can be on either one. */
export const TEAM_BLUE = 0;
export const TEAM_RED = 1;
/** Static practice targets: enemies of everyone. */
export const TEAM_DUMMY = 99;

export const MAX_PROJECTILES = 128;
export const MAX_EVENTS_PER_TICK = 128;

/** Default height of `^` plateau cells in ASCII test maps, meters. */
export const PLATEAU_HEIGHT = 2;
/** Walls rise this far above the highest floor next to them. */
export const WALL_HEIGHT = 2.6;
/** Hulls can't climb ground more than this above them (cliffs block, ramps don't). */
export const CLIMB_HEIGHT = 1;
/** Falling off a ledge, m/s^2. */
export const GRAVITY = 20;
