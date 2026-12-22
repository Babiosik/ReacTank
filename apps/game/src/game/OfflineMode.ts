import {
  createDefaultConfig,
  Match,
  MatchPhase,
  rankForXp,
  STEP_MS,
  ticksLeft,
  type BotSystem,
  type JoinLoadout,
  type MatchResult,
  type MatchSettings,
  type QuickChatMessage,
  type ScoreRow,
  type TankInput,
  type TankState,
  type World,
} from '@tanks/shared';
import type { GameMode } from './GameMode';

const LOCAL_ID = 'local';

export interface OfflineOptions {
  /**
   * Map editor test drive / 3D preview (stage 13b): take tanks out of play
   * for the whole battle — 'bots' = every tank but mine (driving alone),
   * 'all' = mine too (free camera, no tank).
   */
  bench?: 'bots' | 'all';
  /** Shown over the battle the whole time (e.g. «Test drive of a draft»). */
  banner?: string;
}

function randomSeed(): number {
  return ((Math.random() * 0xfffffffe) >>> 0) + 1;
}

/** The whole battle runs in the browser, on the same Match (rules, rounds, stats) as the server. */
export class OfflineMode implements GameMode {
  readonly online = false;
  onEvents: (world: World) => void = () => {};
  onNewRound: () => void = () => {};
  onLost: (message: string) => void = () => {};
  onQuickChat: (msg: QuickChatMessage) => void = () => {};
  private match: Match;

  constructor(settings: MatchSettings, join: JoinLoadout, seed = randomSeed(), private readonly opts: OfflineOptions = {}) {
    // offline the local player is the creator: bots are rolled around their rank (unrestricted sandbox = 1)
    const creatorRank = join.progress ? rankForXp(createDefaultConfig().progression, join.progress.xp) : 1;
    this.match = new Match({ settings: { ...settings, creatorRank }, seed });
    if (!this.match.join(LOCAL_ID, join)) throw new Error('No seat for the local player');
    this.bench();
  }

  /** Benched tanks are dead for good this round: invisible (never alive on screen), no respawn. */
  private bench(): void {
    const mode = this.opts.bench;
    if (!mode) return;
    const me = this.player;
    for (const t of this.match.world.tanks) {
      if (mode === 'bots' && t === me) continue;
      t.alive = false;
      t.respawnMs = Infinity;
    }
  }

  get world(): World {
    return this.match.world;
  }

  get player(): TankState {
    return this.match.players.get(LOCAL_ID)!.tank;
  }

  get seed(): number {
    return this.match.seed;
  }

  get settings(): MatchSettings {
    return this.match.settings;
  }

  get bots(): BotSystem {
    return this.match.bots;
  }

  get score(): readonly [number, number] {
    return this.match.state.score;
  }

  get phase(): number {
    return this.match.state.phase;
  }

  /** Offline rounds never pay (no progression without the server). */
  readonly reward = null;

  get result(): MatchResult | null {
    return this.match.result;
  }

  step(input: Readonly<TankInput>): void {
    const m = this.match;
    m.setLocalInput(LOCAL_ID, input);
    m.step();
    this.onEvents(m.world);
    if (m.restartDue()) {
      this.match = m.nextRound(randomSeed());
      this.bench();
      this.onNewRound();
    }
  }

  frame(alpha: number): number {
    return alpha;
  }

  setLoadout(hullId: string, weaponId: string, paintId?: string): void {
    this.match.requestLoadout(LOCAL_ID, hullId, weaponId);
    if (paintId) this.match.requestPaint(LOCAL_ID, paintId);
  }

  timeLeftMs(): number | null {
    const m = this.match;
    if (m.settings.timeLimitMs === undefined) return null;
    return ticksLeft(m.state, m.settings, m.world.tick) * STEP_MS;
  }

  scoreboard(): readonly ScoreRow[] {
    return this.match.scoreboard();
  }

  requestTeam(team: number): void {
    this.match.requestTeam(LOCAL_ID, team);
  }

  /** Offline the local player is the only human: allied bots only react (heal requests). */
  quickChat(phrase: number): void {
    const msg = this.match.quickChat(LOCAL_ID, phrase);
    if (msg) this.onQuickChat(msg);
  }

  spawnChoice(point: number): void {
    this.match.spawnChoice(LOCAL_ID, point);
  }

  nextTeam(): number {
    const p = this.match.players.get(LOCAL_ID)!;
    return this.match.plannedTeam(p);
  }

  resultsLeftMs(): number {
    return this.match.state.phase === MatchPhase.Results ? this.match.resultsLeft * STEP_MS : 0;
  }

  netStatus(): string | null {
    return null;
  }

  banner(): string | null {
    return this.opts.banner ?? null;
  }

  dispose(): void {}
}
