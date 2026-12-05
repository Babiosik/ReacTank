import type { GameConfig } from '../config';
import { STEP_MS } from '../constants';
import type { MatchSettings } from '../mode/settings';

/**
 * Bumped on any wire-format change, and on sim/config changes that make an
 * old client mispredict (new weapon fields, shell flight); client and server must match.
 * 2: autoAimYaw / autoAimPitchDown / groundHug, stage 4.5 balance.
 * 3: battles (settings, teams, round phase in snapshots, scoreboard / round end), garage on respawn.
 * 4: balance hot reload: config in Welcome, ConfigUpdate message.
 * 6: player score (scoring weights in the config, score / loadout / shots in scoreboard rows and results).
 * 7: mouse aim (absolute turret target angle in the input packet).
 * 8: turret rename (new ids in the config / garage messages, `description` field, EventType.Pierce).
 */
export const PROTOCOL_VERSION = 8;

/** One battle = one room of this type. */
export const ROOM_NAME = 'battle';
/** Colyseus lobby room: the realtime list of battles. */
export const LOBBY_ROOM = 'lobby';
export const DEFAULT_PORT = 2567;

/**
 * Colyseus message types. Binary messages (sendBytes) carry our own format;
 * the rest are small JSON-ish objects.
 */
export const NetMsg = {
  /** C→S bytes: input packet (see input.ts). */
  Input: 1,
  /** C→S { hullId, weaponId }: garage change. */
  Loadout: 2,
  /** C→S { t }: client ping; the server echoes it back as Pong. */
  Ping: 3,
  // 4: was Difficulty (now a battle setting).
  /** S→C WelcomeMessage: sent on join and on reconnect. */
  Welcome: 10,
  /** S→C bytes: snapshot (see snapshot.ts). */
  Snapshot: 11,
  /** S→C bytes: events of the last ticks (see events.ts). */
  Events: 12,
  /** S→C { t }: echo of Ping. */
  Pong: 13,
  /** S→C ScoreboardMessage: live table (on change, throttled). */
  Scoreboard: 14,
  /** S→C MatchResult: the round is over (results screen). A new round starts with a new Welcome. */
  RoundEnd: 15,
  /** S→C ConfigUpdateMessage: new balance, in effect from `tick` on (hot reload). */
  Config: 16,
} as const;

/** The server sends a snapshot every N ticks (30 Hz sim -> 15 Hz snapshots). */
export const SNAPSHOT_INTERVAL_TICKS = 2;
/** Remote tanks / shells are drawn this far in the past, between two snapshots. */
export const INTERP_DELAY_MS = 100;
export const INTERP_DELAY_TICKS = INTERP_DELAY_MS / STEP_MS;
/** Hitscan lag compensation never rewinds further than this. */
export const MAX_REWIND_MS = 300;
export const MAX_REWIND_TICKS = Math.round(MAX_REWIND_MS / STEP_MS);
/** Each input packet repeats the last N inputs, so a lost packet costs nothing. */
export const INPUT_REDUNDANCY = 3;
/** Hard cap on inputs per packet (validation). */
export const MAX_INPUTS_PER_PACKET = 4;
/** How long a dropped player's tank waits for a reconnect before a bot takes it back. */
export const RECONNECT_SECONDS = 20;

/** Options of `create` / `joinById`. `settings` (and the dev-only `seed`) only matter on create. */
export interface JoinOptions {
  protocol?: number;
  settings?: unknown;
  seed?: number;
  name?: string;
  team?: number;
  hullId?: string;
  weaponId?: string;
  /** Game token from the admin panel (signed-in player); absent = guest. */
  token?: string;
}

/** Room metadata: what the lobby list shows. */
export interface BattleMetadata {
  protocol: number;
  name: string;
  mapId: string;
  mode: string;
  killLimit: number | null;
  timeLimitMs: number | null;
  botDifficulty: string;
  botsPerTeam: number;
  score: [number, number];
  /** 0 playing, 1 results. */
  phase: number;
  /** Time left at `updatedAt` (ms, null without a time limit). */
  timeLeftMs: number | null;
  /** Server wall clock of this metadata (ms); the list counts timeLeftMs down from it. */
  updatedAt: number;
  humans: number;
  seats: number;
}

export interface WelcomeTank {
  id: number;
  team: number;
  hullId: string;
  weaponId: string;
}

export interface WelcomeMessage {
  protocol: number;
  settings: MatchSettings;
  mapId: string;
  seed: number;
  tick: number;
  /** Tick the round started at (time limit counts from here). */
  startTick: number;
  /** The tank this client drives. */
  tankId: number;
  /** Every tank of the match in world order (ids, teams and loadouts). */
  tanks: WelcomeTank[];
  /** Tanks a player can take (P + allied bots). */
  slotCount: number;
  /** Balance the server simulates with (the client must predict with the same one). */
  config: GameConfig;
  /** Admin version of `config` (0 = the built-in default). */
  configVersion: number;
}

/**
 * Balance hot reload. The server applied `config` between ticks: tick `tick`
 * is the first one simulated with it. A client switches its mirror world and
 * predictor when the first snapshot with tick >= `tick` arrives (messages are
 * ordered, so this one always comes first), so prediction replays inputs
 * from exactly the server's state with exactly the server's numbers.
 */
export interface ConfigUpdateMessage {
  version: number;
  tick: number;
  config: GameConfig;
}

export interface LoadoutMessage {
  hullId: string;
  weaponId: string;
}

export interface PingMessage {
  t: number;
}

export interface ScoreRow {
  tankId: number;
  name: string;
  team: number;
  bot: boolean;
  /** Current loadout (the one on the field now). */
  hullId: string;
  weaponId: string;
  score: number;
  kills: number;
  deaths: number;
  damage: number;
  healing: number;
  shots: number;
  hits: number;
}

/** One battle in the game server's `GET /api/status` (admin overview). */
export interface BattleStatus {
  roomId: string;
  settings: MatchSettings;
  score: [number, number];
  /** 0 playing, 1 results. */
  phase: number;
  timeLeftMs: number | null;
  configVersion: number;
  /** Server tick cost, ms (average over the last ~10 s, and the worst one). */
  tickMsAvg: number;
  tickMsMax: number;
  /** Size of the last snapshot sent, bytes. */
  snapshotBytes: number;
  bots: number;
  players: { name: string; team: number; hullId: string; weaponId: string; kills: number; deaths: number; connected: boolean }[];
}

/** Game server `GET /api/status` (admin token required). */
export interface ServerStatus {
  protocol: number;
  configVersion: number;
  uptimeS: number;
  battles: BattleStatus[];
}

export interface ScoreboardMessage {
  rows: ScoreRow[];
}
