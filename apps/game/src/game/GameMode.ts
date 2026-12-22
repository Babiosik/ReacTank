import type { BotSystem, MatchResult, QuickChatMessage, RewardMessage, MatchSettings, ScoreRow, TankInput, TankState, World } from '@tanks/shared';

/**
 * What the battle shell needs from a game mode. Offline runs the shared Match
 * locally; online predicts the own tank and mirrors the server for the rest.
 * Either way `world` is what gets drawn. A new round replaces `world` and
 * `player` (onNewRound tells the shell to rebuild the view).
 */
export interface GameMode {
  readonly online: boolean;
  readonly world: World;
  /** The tank the camera follows and the HUD describes. */
  readonly player: TankState;
  readonly seed: number;
  readonly settings: MatchSettings;
  /** Bot brains for the F3 overlay (offline only). */
  readonly bots: BotSystem | null;
  /** Team kills. */
  readonly score: readonly [number, number];
  /** MatchPhase. */
  readonly phase: number;
  /** The finished round while the results screen shows (else null). */
  readonly result: MatchResult | null;
  /** This account's reward for that round (online, signed in); null otherwise. */
  readonly reward: RewardMessage | null;
  /** Called with `world` whenever world.events holds events to show. */
  onEvents: (world: World) => void;
  /** A new round started: `world` / `player` are new objects. */
  onNewRound: () => void;
  /** The battle is gone for good (connection lost): message for the player. */
  onLost: (message: string) => void;
  /** A team quick chat phrase to show (own team only; the server / Match already rate limited it). */
  onQuickChat: (msg: QuickChatMessage) => void;

  /** One fixed 30 Hz tick with the local player's input. */
  step(input: Readonly<TankInput>): void;
  /**
   * Before each rendered frame. `alpha` is the fraction of the current tick;
   * the mode may write interpolated / predicted poses into `world`.
   * Returns the alpha the renderer should use for `world`.
   */
  frame(alpha: number, dtSec: number, nowMs: number): number;
  /** Garage change: hull / turret on the next respawn, the paint (cosmetic) at once. */
  setLoadout(hullId: string, weaponId: string, paintId?: string): void;
  /** Time left in the round (ms), or null without a time limit. */
  timeLeftMs(): number | null;
  /** Live scoreboard rows (may allocate: call it at UI rates, not per tick). */
  scoreboard(): readonly ScoreRow[];
  /** Ms until the next round while the results screen shows. */
  resultsLeftMs(): number;
  /** Results screen: switch to `team` from the next round (the server / Match may refuse: no seat). */
  requestTeam(team: number): void;
  /** Says team phrase `phrase` (index into config.quickChat.phrases). */
  quickChat(phrase: number): void;
  /** Control points: where to respawn (SPAWN_AUTO, SPAWN_BASE or a point index); checked at the respawn. */
  spawnChoice(point: number): void;
  /** Team for the next round as last confirmed (the current one unless a switch went through). */
  nextTeam(): number;
  /** One-line network status for the HUD (null offline). */
  netStatus(nowMs: number): string | null;
  /** Big centered message (connection lost…), or null. */
  banner(): string | null;
  /** Leave the battle (online: leaves the room). */
  dispose(): void;
}
