import type { GameConfig } from '../config';
import type { MapData } from '../maps/format';
import { STEP_MS } from '../constants';
import type { MatchSettings } from '../mode/settings';
import type { RankUp } from '../progression/economy';

/**
 * Bumped on any wire-format change, and on sim/config changes that make an
 * old client mispredict (new weapon fields, shell flight); client and server must match.
 * 2: autoAimYaw / autoAimPitchDown / groundHug, stage 4.5 balance.
 * 3: battles (settings, teams, round phase in snapshots, scoreboard / round end), garage on respawn.
 * 4: balance hot reload: config in Welcome, ConfigUpdate message.
 * 6: player score (scoring weights in the config, score / loadout / shots in scoreboard rows and results).
 * 7: mouse aim (absolute turret target angle in the input packet).
 * 8: turret rename (new ids in the config / garage messages, `description` field, EventType.Pierce).
 * 9: ramps & physicality.
 * 10: progression (rank in scoreboard rows / results, Reward message, item rankRequired / price in the config).
 * 11: modifications M0..M3 (item `mods` in the config, levels in snapshots / welcome / scoreboard / results).
 * 12: paints (config `paints`, `paintId` in join options / loadout message / welcome tanks / scoreboard rows).
 * 13: blue / red teams + spawn zones (`protectMs` in snapshots, Team / TeamChoice messages, `guestId` in join
 *     options, `teams` in the lobby metadata).
 * 14: seven hulls with new ids (NetIds hull table), hull `turretMountX` / `turretMountHeight` in the config.
 * 15: kill streaks (packed streak in the Kill event value, `longestStreak` in scoreboard rows, config `streaks`).
 * 16: team quick chat (QuickChat / QuickChatEvent messages, config `quickChat`).
 * 17: first win of the day (`firstWin` / `lastWinBonusAt` in RewardMessage, progress `lastWinBonusAt`,
 *     config `progression.firstWinMultiplier` / `dayTimeZone`).
 * 18: bots as players (bot ranks / gear / nicknames).
 * 19: rank rewards (`rankUps` in RewardMessage, config rank `crystals`).
 * 20: supply drops (snapshot drop list, Drop* events, config `drops`, `boxCrystals` in RewardMessage).
 * 21: buff drops (per-tank buff slots in the snapshot, exact own speed buff, config drop `buff` / `heal` / `symbol`).
 * 22: maps as data (stage 13a): the map file + its admin version in Welcome, `mapVersion` in match results.
 * 23: map format 2 (stage 14: cliffs, holes, procedural houses, open edges, killZ), config `fallCreditMs`.
 * 24: bot skill by rank (stage 15a): no `botDifficulty` (settings, room metadata `botRank`), config `botSkill` instead of `botProfiles`.
 */
export const PROTOCOL_VERSION = 26;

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
  /** C→S { hullId, weaponId, paintId? }: garage change. */
  Loadout: 2,
  /** C→S { t }: client ping; the server echoes it back as Pong. */
  Ping: 3,
  // 4: was Difficulty (now a battle setting).
  /** C→S TeamMessage: team for the next round (results screen only); answered with TeamChoice. */
  Team: 5,
  /** C→S QuickChatRequest: a team phrase (rate limited on the server); allies get QuickChatEvent. */
  QuickChat: 6,
  /** C→S SpawnChoiceRequest: where to respawn in control points (checked at the respawn). */
  SpawnChoice: 7,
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
  /** S→C RewardMessage: XP / crystals this client's account earned in the round that just ended. */
  Reward: 17,
  /** S→C TeamMessage: the team this client will be on next round (answer to Team). */
  TeamChoice: 18,
  /** S→C QuickChatMessage: an ally's (or the own) quick chat phrase. */
  QuickChatEvent: 19,
} as const;

/** C→S: control points respawn place: SPAWN_AUTO (-1), SPAWN_BASE (-2) or a point index. */
export interface SpawnChoiceRequest {
  point: number;
}

/** C→S: index into GameConfig.quickChat.phrases. */
export interface QuickChatRequest {
  phrase: number;
}

/** S→C (own team only): who said which phrase. */
export interface QuickChatMessage {
  tankId: number;
  phrase: number;
}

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
  /** Paint (cosmetic); validated against the account like the loadout. */
  paintId?: string;
  /** Game token from the admin panel (signed-in player); absent = guest. */
  token?: string;
  /** Random id of a guest browser (localStorage): rejoining the same round returns to the old team. */
  guestId?: string;
}

/** Team switch request / answer (0 blue, 1 red). */
export interface TeamMessage {
  team: number;
}

/** Room metadata: what the lobby list shows. */
export interface BattleMetadata {
  protocol: number;
  name: string;
  mapId: string;
  mode: string;
  killLimit: number | null;
  /** Capture the flag limit (stage 16a; absent from older servers = none). */
  captureLimit?: number | null;
  /** Control points score limit (stage 16b). */
  pointLimit?: number | null;
  timeLimitMs: number | null;
  /** Rank bots are rolled around (the creator's); each bot plays by its own rank. */
  botRank: number;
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
  /** Per team [blue, red]: humans and seats (join dialog). */
  teams: [{ humans: number; seats: number }, { humans: number; seats: number }];
}

export interface WelcomeTank {
  id: number;
  team: number;
  hullId: string;
  weaponId: string;
  hullLevel: number;
  weaponLevel: number;
  /** Cosmetic paint (never in snapshots; changes arrive with the scoreboard). */
  paintId: string;
}

export interface WelcomeMessage {
  protocol: number;
  settings: MatchSettings;
  mapId: string;
  /** The battle's map file (published maps may be unknown to the client). */
  map: MapData;
  /** Admin version of `map` (0 = built-in). */
  mapVersion: number;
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
  /** Paint change (cosmetic, applied at once). */
  paintId?: string;
}

/** Round reward of a signed-in player (the admin credits the same numbers). */
export interface RewardMessage {
  xp: number;
  crystals: number;
  /** Account totals after the reward. */
  totalXp: number;
  totalCrystals: number;
  /** Includes the first-win-of-the-day multiplier (the server's prediction; the admin credits authoritatively). */
  firstWin?: boolean;
  /** Epoch ms of the account's last first-win bonus after this round (lobby badge). */
  lastWinBonusAt?: number | null;
  /** Supply drop crystals picked up this round (stage 12b; in totalCrystals, not in `crystals`). */
  boxCrystals?: number;
  /** Promotions this round brought, with their crystals (already in totalCrystals, not in `crystals`). */
  rankUps?: RankUp[];
}

export interface PingMessage {
  t: number;
}

export interface ScoreRow {
  tankId: number;
  name: string;
  team: number;
  bot: boolean;
  /** Progression rank (1-based), 0 = none. */
  rank: number;
  /** Current loadout (the one on the field now) and its modification levels. */
  hullId: string;
  weaponId: string;
  hullLevel: number;
  weaponLevel: number;
  /** Cosmetic paint of the tank. */
  paintId: string;
  score: number;
  kills: number;
  deaths: number;
  damage: number;
  healing: number;
  shots: number;
  hits: number;
  /** Longest kill streak this round. */
  longestStreak: number;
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
