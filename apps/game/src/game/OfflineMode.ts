import {
  Match,
  MatchPhase,
  STEP_MS,
  ticksLeft,
  type BotSystem,
  type JoinLoadout,
  type MatchResult,
  type MatchSettings,
  type ScoreRow,
  type TankInput,
  type TankState,
  type World,
} from '@tanks/shared';
import type { GameMode } from './GameMode';

const LOCAL_ID = 'local';

function randomSeed(): number {
  return ((Math.random() * 0xfffffffe) >>> 0) + 1;
}

/** The whole battle runs in the browser, on the same Match (rules, rounds, stats) as the server. */
export class OfflineMode implements GameMode {
  readonly online = false;
  onEvents: (world: World) => void = () => {};
  onNewRound: () => void = () => {};
  onLost: (message: string) => void = () => {};
  private match: Match;

  constructor(settings: MatchSettings, join: JoinLoadout, seed = randomSeed()) {
    this.match = new Match({ settings, seed });
    if (!this.match.join(LOCAL_ID, join)) throw new Error('No seat for the local player');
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
      this.onNewRound();
    }
  }

  frame(alpha: number): number {
    return alpha;
  }

  setLoadout(hullId: string, weaponId: string): void {
    this.match.requestLoadout(LOCAL_ID, hullId, weaponId);
  }

  timeLeftMs(): number | null {
    const m = this.match;
    if (m.settings.timeLimitMs === undefined) return null;
    return ticksLeft(m.state, m.settings, m.world.tick) * STEP_MS;
  }

  scoreboard(): readonly ScoreRow[] {
    return this.match.scoreboard();
  }

  resultsLeftMs(): number {
    return this.match.state.phase === MatchPhase.Results ? this.match.resultsLeft * STEP_MS : 0;
  }

  netStatus(): string | null {
    return null;
  }

  banner(): string | null {
    return null;
  }

  dispose(): void {}
}
