import { addBot, setBotsProfile, updateBots, type BotSystem } from '../bots';
import { createDefaultConfig, PLAYABLE_HULLS, type GameConfig } from '../config';
import { TEAM_DUMMY } from '../constants';
import { parseMap } from '../map';
import { MAPS } from '../maps';
import { createMatchState, MatchPhase, MODES, NO_WINNER, RESULTS_TICKS, type MatchState, type ModeRules } from '../mode/rules';
import type { MatchSettings } from '../mode/settings';
import { compareByScore } from '../mode/scoring';
import {
  configVersion,
  createParticipant,
  durationMs,
  roundedStats,
  trackLoadout,
  type LoadoutStats,
  type MatchResult,
  type ParticipantStats,
} from '../mode/stats';
import { setupBattle } from '../setup';
import { createInput, EventType, type StatsHook, type TankInput, type TankState, type World } from '../sim/types';
import { applyConfig, createWorld, respawnTank, setInput, stepWorld } from '../sim/world';
import { ByteWriter } from './bytes';
import { copyEvent, createNetEvent, encodeEvents, type NetEvent } from './events';
import { PoseHistory } from './history';
import { copyInputFrame, createInputFrame, createInputPacket, decodeInputPacket, type InputFrame } from './input';
import { PROTOCOL_VERSION, SNAPSHOT_INTERVAL_TICKS, type ScoreRow, type WelcomeMessage } from './protocol';
import { encodeSnapshot, encodeSnapshotBody, NetIds, type SnapshotHeader } from './snapshot';

/** Inputs buffered per player (jitter buffer); older ones are dropped beyond this. */
const QUEUE_CAP = 8;
/** A backlog above this for BACKLOG_TICKS in a row gets trimmed by one input (keeps latency low). */
const BACKLOG_MAX = 2;
const BACKLOG_TICKS = 15;
/** Input packet rate limit: token bucket, refilled per tick. */
const TOKENS_PER_TICK = 40 / 30;
const TOKEN_BURST = 12;
/** Window for the upload loss estimate, ticks. */
const LOSS_WINDOW = 30;
/** Quantized positions cover +-163 m. */
const MAX_MAP_SIZE = 160;

export interface MatchOptions {
  /** Validated settings (see parseMatchSettings). */
  settings: MatchSettings;
  seed: number;
  /** Validated balance (parseGameConfig); default: the built-in one. */
  config?: GameConfig;
  /** Admin version of `config` (0 = built-in). */
  configVersion?: number;
}

export interface JoinLoadout {
  hullId?: string;
  weaponId?: string;
  /** Display name (trimmed / sanitized by the caller). */
  name?: string;
  /** Preferred team; falls back to the other one when it has no bot seat left. */
  team?: number;
  /** Admin account (verified by the server), null / undefined = guest. */
  accountId?: number | null;
}

/** Display name of a bot seat. */
function botName(tank: TankState): string {
  return `Бот ${tank.id}`;
}

/** A human in the room: their tank, input jitter buffer and link stats. */
export class NetPlayer {
  connected = true;
  /** Offline player: input comes from setLocalInput, not packets. */
  local = false;
  /** Last input seq applied to the tank (acked in snapshots). */
  ackSeq = 0;
  /** Highest seq ever queued; older / repeated seqs are ignored. */
  lastQueuedSeq = 0;
  /** viewTick of the input being applied (lag compensation); -1 = unknown. */
  viewTick = -1;

  readonly queue: InputFrame[] = [];
  readonly queueView = new Float64Array(QUEUE_CAP);
  qHead = 0;
  qLen = 0;
  backlogTicks = 0;
  tokens = TOKEN_BURST;

  // link stats
  uploadLoss = 0;
  packetsInWindow = 0;
  newestAtWindowStart = 0;
  lossPrimed = false;
  starvedTicks = 0;
  droppedInputs = 0;
  rejectedPackets = 0;

  /** Last garage choice (carried into the next round). */
  hullId = '';
  weaponId = '';

  constructor(
    readonly id: string,
    public tank: TankState,
    readonly name: string,
    readonly stats: ParticipantStats,
  ) {
    for (let i = 0; i < QUEUE_CAP; i++) this.queue.push(createInputFrame());
  }

  /** Forget buffered inputs (new connection: the client restarts its seq at 1). */
  resetInputs(): void {
    this.qHead = 0;
    this.qLen = 0;
    this.ackSeq = 0;
    this.lastQueuedSeq = 0;
    this.newestAtWindowStart = 0;
    this.lossPrimed = false;
    this.packetsInWindow = 0;
    this.viewTick = -1;
  }
}

const idle: TankInput = createInput();

/**
 * One round of a battle, transport-agnostic: world + bots, team seats,
 * mode rules (score, end of round, results phase), participant stats,
 * input buffering / validation, lag compensation, snapshot and event
 * encoding. The Colyseus room only moves bytes and calls step() at 30 Hz;
 * offline play drives the same class with local input, so tests, server and
 * offline share one code path. A restart is a new Match (nextRound).
 */
export class Match implements StatsHook {
  readonly settings: MatchSettings;
  readonly rules: ModeRules;
  readonly state: MatchState;
  readonly world: World;
  readonly bots: BotSystem;
  readonly ids: NetIds;
  readonly seed: number;
  /** Seats per team (spawn order). */
  readonly seats: [TankState[], TankState[]];
  /** Every seat, team 0 first. */
  readonly slots: TankState[];
  readonly players = new Map<string, NetPlayer>();
  readonly history: PoseHistory;
  /** Everyone who held a seat this round, including those who left. */
  readonly participants: ParticipantStats[] = [];
  /** Bumps whenever the scoreboard changes in a way worth sending (kills, joins…). */
  statsVersion = 0;
  /** Admin version of the balance in effect (0 = built-in). */
  configVersion: number;
  /** Set when the round ends. */
  result: MatchResult | null = null;
  /** Ticks of the results screen left. */
  resultsLeft = 0;

  private readonly byTank = new Map<TankState, NetPlayer>();
  /** By tank id: the tank, and the stats record of whoever drives it now. */
  private readonly tankById: (TankState | undefined)[] = [];
  private readonly owner: (ParticipantStats | undefined)[] = [];
  /** By tank id: the loadout segment of the current owner (counters go to both). */
  private readonly segment: (LoadoutStats | undefined)[] = [];
  /** By tank id: last shot credited as a hit (one hit per shot, however many tanks it touched). */
  private readonly lastHitShot: number[] = [];
  private readonly botStats = new Map<TankState, ParticipantStats>();
  private readonly packet = createInputPacket();
  private readonly bodyWriter = new ByteWriter(2048);
  private readonly outWriter = new ByteWriter(2048);
  private readonly eventWriter = new ByteWriter(2048);
  private readonly events: NetEvent[] = [];
  private eventCount = 0;
  private body: Uint8Array = new Uint8Array(0);
  private bodyTick = -1;
  private readonly header: SnapshotHeader = { tick: 0, players: 0, slots: 0, score0: 0, score1: 0, uploadLoss: 0, phase: 0 };

  constructor(opts: MatchOptions) {
    const config = opts.config ?? createDefaultConfig();
    this.configVersion = opts.configVersion ?? 0;
    this.settings = opts.settings;
    this.rules = MODES[opts.settings.mode];
    this.seed = opts.seed >>> 0;
    const def = MAPS[this.settings.mapId];
    if (!def) throw new Error(`Unknown map '${this.settings.mapId}'`);
    const map = parseMap(def.rows, def.cellSize);
    if (map.width * map.cellSize > MAX_MAP_SIZE || map.height * map.cellSize > MAX_MAP_SIZE) {
      throw new Error(`Map '${def.id}' is larger than the ${MAX_MAP_SIZE} m the snapshot format covers`);
    }
    this.world = createWorld(config, map, this.seed);
    const setup = setupBattle(this.world, this.settings, this.profile());
    this.bots = setup.bots;
    this.seats = setup.seats;
    this.slots = [...setup.seats[0], ...setup.seats[1]];
    this.state = createMatchState(this.world.tick);
    for (const t of this.world.tanks) this.tankById[t.id] = t;
    for (const t of this.slots) {
      const st = createParticipant(`bot:${t.id}`, botName(t), t.team, true, t.id, 0);
      this.botStats.set(t, st);
      this.participants.push(st);
      this.owner[t.id] = st;
      this.segment[t.id] = trackLoadout(st, t.hullId, t.weaponId, 0);
      this.lastHitShot[t.id] = -1;
    }
    this.world.stats = this;
    this.ids = new NetIds(config);
    this.history = new PoseHistory(this.world.tanks.length);
    this.history.viewTickOf = (t) => this.byTank.get(t)?.viewTick ?? -1;
    this.world.lagComp = this.history;
    this.history.record(this.world);
  }

  get mapId(): string {
    return this.settings.mapId;
  }

  get difficulty(): string {
    return this.settings.botDifficulty;
  }

  /** Team kills. */
  get score(): readonly [number, number] {
    return this.state.score;
  }

  private profile() {
    return this.world.config.botProfiles[this.settings.botDifficulty]!;
  }

  get playerCount(): number {
    return this.players.size;
  }

  /** Humans on a team. */
  humansOn(team: number): number {
    let n = 0;
    for (const p of this.players.values()) if (p.tank.team === team) n++;
    return n;
  }

  private freeSeat(team: number): TankState | undefined {
    return this.seats[team]?.find((t) => !this.byTank.has(t));
  }

  /** True if there is a free seat for another human (on any team). */
  hasFreeSlot(): boolean {
    return !!(this.freeSeat(0) ?? this.freeSeat(1));
  }

  /** The team a newcomer gets: the preferred one if it has a seat, else the one with fewer humans. */
  pickTeam(preferred?: number): number {
    if ((preferred === 0 || preferred === 1) && this.freeSeat(preferred)) return preferred;
    const order = this.humansOn(1) < this.humansOn(0) ? [1, 0] : [0, 1];
    for (const team of order) if (this.freeSeat(team)) return team;
    return -1;
  }

  /**
   * Seats a human in a bot's seat (the bot steps aside) and spawns the tank
   * fresh at its spawn with the chosen loadout. Returns null when every seat
   * is taken.
   */
  join(id: string, opts: JoinLoadout = {}): NetPlayer | null {
    const existing = this.players.get(id);
    if (existing) return existing;
    const team = this.pickTeam(opts.team);
    const tank = team >= 0 ? this.freeSeat(team) : undefined;
    if (!tank) return null;
    const bots = this.bots.bots;
    const bi = bots.findIndex((b) => b.tank === tank);
    if (bi >= 0) bots.splice(bi, 1);
    setInput(tank, idle);
    const tick = this.world.tick;
    this.botStats.get(tank)!.leftTick = tick;
    let st = this.participants.find((x) => x.id === id);
    if (st && st.team === team) {
      st.tankId = tank.id;
      st.leftTick = -1;
    } else {
      st = createParticipant(id, opts.name || 'Гравець', team, false, tank.id, tick, opts.accountId ?? null);
      this.participants.push(st);
    }
    this.owner[tank.id] = st;
    const p = new NetPlayer(id, tank, st.name, st);
    this.players.set(id, p);
    this.byTank.set(tank, p);
    if (!this.requestLoadout(id, opts.hullId ?? tank.hullId, opts.weaponId ?? tank.weaponId)) {
      p.hullId = tank.hullId;
      p.weaponId = tank.weaponId;
    }
    respawnTank(this.world, tank);
    this.segment[tank.id] = trackLoadout(st, tank.hullId, tank.weaponId, tick);
    this.statsVersion++;
    return p;
  }

  /** The human is gone for good: the bot takes the seat back. */
  leave(id: string): void {
    const p = this.players.get(id);
    if (!p) return;
    this.players.delete(id);
    this.byTank.delete(p.tank);
    p.stats.leftTick = this.world.tick;
    p.tank.nextHullId = p.tank.nextWeaponId = '';
    const botSt = this.botStats.get(p.tank)!;
    botSt.leftTick = -1;
    this.owner[p.tank.id] = botSt;
    this.segment[p.tank.id] = trackLoadout(botSt, p.tank.hullId, p.tank.weaponId, this.world.tick);
    setInput(p.tank, idle);
    addBot(this.bots, p.tank, this.profile());
    this.statsVersion++;
  }

  /** Dropped connection (waiting for a reconnect): the tank idles meanwhile. */
  setConnected(id: string, connected: boolean): void {
    const p = this.players.get(id);
    if (!p) return;
    p.connected = connected;
    p.resetInputs();
    if (!connected) setInput(p.tank, idle);
  }

  /**
   * Garage change: queued on the tank, applied when it next respawns (see
   * respawnTank). Unknown or non-playable ids are ignored.
   */
  requestLoadout(id: string, hullId: unknown, weaponId: unknown): boolean {
    const p = this.players.get(id);
    if (!p) return false;
    if (typeof hullId !== 'string' || typeof weaponId !== 'string') return false;
    if (!(PLAYABLE_HULLS as readonly string[]).includes(hullId) || !this.world.config.weapons[weaponId]) return false;
    p.hullId = hullId;
    p.weaponId = weaponId;
    const t = p.tank;
    t.nextHullId = hullId === t.hullId ? '' : hullId;
    t.nextWeaponId = weaponId === t.weaponId ? '' : weaponId;
    return true;
  }

  /** Local (offline) input: applied on the next step, no packets involved. */
  setLocalInput(id: string, input: Readonly<TankInput>): void {
    const p = this.players.get(id);
    if (!p) return;
    p.local = true;
    if (this.state.phase === MatchPhase.Playing) setInput(p.tank, input);
  }

  /**
   * The next round: same settings, new seed, scores and stats from zero;
   * every human keeps their team and garage choice.
   */
  nextRound(seed: number): Match {
    const next = new Match({ settings: this.settings, seed, config: this.world.config, configVersion: this.configVersion });
    for (const p of this.players.values()) {
      const np = next.join(p.id, {
        name: p.name,
        team: p.tank.team,
        hullId: p.hullId,
        weaponId: p.weaponId,
        accountId: p.stats.accountId,
      });
      if (np && !p.connected) next.setConnected(p.id, false);
    }
    return next;
  }

  /** True once the results screen is over and the room should call nextRound. */
  restartDue(): boolean {
    return this.state.phase === MatchPhase.Results && this.resultsLeft <= 0;
  }

  // StatsHook: called by the sim during stepWorld.
  damage(sourceId: number, target: TankState, amount: number): void {
    if (this.state.phase !== MatchPhase.Playing || target.team === TEAM_DUMMY) return;
    // Only HP really removed from an enemy counts: never yourself, an ally or a static target.
    const src = this.tankById[sourceId];
    if (!src || src === target || src.team === target.team || target.isStatic || amount <= 0) return;
    const o = this.owner[sourceId];
    if (o) {
      o.damage += amount;
      o.score += amount * this.world.config.scoring.damage;
      this.statsVersion++;
    }
    const s = this.segment[sourceId];
    if (s) s.damage += amount;
  }

  heal(sourceId: number, target: TankState, amount: number): void {
    if (this.state.phase !== MatchPhase.Playing || target.team === TEAM_DUMMY) return;
    // Only HP really restored on an ally counts (healing a full tank gives amount 0);
    // the half-HP practice dummy on the map is static and earns nothing.
    const src = this.tankById[sourceId];
    if (!src || src === target || src.team !== target.team || target.isStatic || amount <= 0) return;
    const o = this.owner[sourceId];
    if (o) {
      o.healing += amount;
      o.score += amount * this.world.config.scoring.heal;
      this.statsVersion++;
    }
    const s = this.segment[sourceId];
    if (s) s.healing += amount;
  }

  shot(sourceId: number): void {
    if (this.state.phase !== MatchPhase.Playing) return;
    const o = this.owner[sourceId];
    if (o) o.shots++;
    const s = this.segment[sourceId];
    if (s) s.shots++;
  }

  hit(sourceId: number, target: TankState, shot: number): void {
    if (this.state.phase !== MatchPhase.Playing || target.team === TEAM_DUMMY) return;
    if (this.lastHitShot[sourceId] === shot) return;
    this.lastHitShot[sourceId] = shot;
    const o = this.owner[sourceId];
    if (o) o.hits++;
    const s = this.segment[sourceId];
    if (s) s.hits++;
  }

  /** Live table: everyone seated now, team 0 first, ranked by score (compareByScore). */
  scoreboard(): ScoreRow[] {
    const rows: ScoreRow[] = [];
    for (const t of this.slots) {
      const st = this.owner[t.id]!;
      rows.push({
        tankId: t.id, name: st.name, team: t.team, bot: st.bot, hullId: t.hullId, weaponId: t.weaponId,
        score: Math.round(st.score), kills: st.kills, deaths: st.deaths, damage: Math.round(st.damage),
        healing: Math.round(st.healing), shots: st.shots, hits: st.hits,
      });
    }
    return rows.sort((a, b) => a.team - b.team || compareByScore(a, b));
  }

  private endRound(winner: number): void {
    const s = this.state;
    s.phase = MatchPhase.Results;
    s.endTick = this.world.tick;
    s.winner = winner;
    this.resultsLeft = RESULTS_TICKS;
    for (const t of this.world.tanks) setInput(t, idle);
    const ticks = s.endTick - s.startTick;
    this.result = {
      settings: this.settings,
      seed: this.seed,
      configVersion: configVersion(this.world.config),
      balanceVersion: this.configVersion,
      startTick: s.startTick,
      endTick: s.endTick,
      durationTicks: ticks,
      durationMs: durationMs(ticks),
      winner,
      score: [s.score[0], s.score[1]],
      participants: this.participants.map(roundedStats),
    };
    this.statsVersion++;
  }

  /** A respawn applies a queued garage change: a new loadout segment (allocates, but only on an actual change). */
  private onRespawn(tankId: number): void {
    const t = this.tankById[tankId];
    const o = this.owner[tankId];
    if (!t || !o) return;
    const seg = this.segment[tankId];
    if (seg && seg.hullId === t.hullId && seg.weaponId === t.weaponId) return;
    this.segment[tankId] = trackLoadout(o, t.hullId, t.weaponId, this.world.tick);
  }

  private onKill(victimId: number, killerId: number): void {
    const victim = this.tankById[victimId];
    if (!victim || victim.team === TEAM_DUMMY) return;
    const vo = this.owner[victimId];
    if (vo) vo.deaths++;
    const vs = this.segment[victimId];
    if (vs) vs.deaths++;
    const killer = killerId === victimId ? undefined : this.tankById[killerId];
    const scorer = this.rules.killScorer(killer ? killer.team : -1, victim.team);
    if (scorer >= 0) {
      this.state.score[scorer]!++;
      const ko = this.owner[killerId];
      if (ko) {
        ko.kills++;
        if (!victim.isStatic) ko.score += this.world.config.scoring.kill;
      }
      const ks = this.segment[killerId];
      if (ks) ks.kills++;
    }
    this.statsVersion++;
  }

  /**
   * Validates and buffers an input packet. Rejected: unknown player, rate
   * limit exceeded, malformed packet. Seqs at or below the last queued one
   * (redundant copies) are skipped.
   */
  receiveInput(id: string, bytes: Uint8Array): boolean {
    const p = this.players.get(id);
    if (!p || !p.connected) return false;
    if (p.tokens < 1) {
      p.rejectedPackets++;
      return false;
    }
    p.tokens -= 1;
    const pkt = this.packet;
    if (!decodeInputPacket(bytes, pkt)) {
      p.rejectedPackets++;
      return false;
    }
    if (!p.lossPrimed) {
      // First packet on this connection: the loss window starts here, not at seq 0.
      p.lossPrimed = true;
      p.newestAtWindowStart = Math.max(p.lastQueuedSeq, pkt.frames[pkt.count - 1]!.seq - 1);
    }
    p.packetsInWindow++;
    for (let i = 0; i < pkt.count; i++) {
      const f = pkt.frames[i]!;
      if (f.seq <= p.lastQueuedSeq) continue;
      if (p.qLen === QUEUE_CAP) {
        p.qHead = (p.qHead + 1) % QUEUE_CAP;
        p.qLen--;
        p.droppedInputs++;
      }
      const slot = (p.qHead + p.qLen) % QUEUE_CAP;
      copyInputFrame(f, p.queue[slot]!);
      p.queueView[slot] = pkt.viewTick;
      p.qLen++;
      p.lastQueuedSeq = f.seq;
    }
    return true;
  }

  /** One input per tick per player, in seq order; an empty buffer repeats the last input. */
  private consumeInput(p: NetPlayer): void {
    p.tokens = Math.min(TOKEN_BURST, p.tokens + TOKENS_PER_TICK);
    const tank = p.tank;
    if (!p.connected) return;
    if (p.qLen === 0) {
      p.starvedTicks++;
      tank.input.centerTurret = false;
      return;
    }
    p.backlogTicks = p.qLen > BACKLOG_MAX ? p.backlogTicks + 1 : 0;
    if (p.backlogTicks > BACKLOG_TICKS) {
      p.backlogTicks = 0;
      p.qHead = (p.qHead + 1) % QUEUE_CAP;
      p.qLen--;
      p.droppedInputs++;
    }
    const f = p.queue[p.qHead]!;
    p.viewTick = p.queueView[p.qHead]!;
    p.qHead = (p.qHead + 1) % QUEUE_CAP;
    p.qLen--;
    setInput(tank, f);
    p.ackSeq = f.seq;
  }

  private updateLoss(p: NetPlayer): void {
    if (this.world.tick % LOSS_WINDOW !== 0) return;
    const expected = p.lastQueuedSeq - p.newestAtWindowStart;
    if (expected >= LOSS_WINDOW / 2) {
      p.uploadLoss = Math.max(0, Math.min(100, (1 - p.packetsInWindow / expected) * 100));
    }
    p.newestAtWindowStart = p.lastQueuedSeq;
    p.packetsInWindow = 0;
  }

  /** Advances the match by one 30 Hz tick. */
  step(): void {
    const world = this.world;
    const playing = this.state.phase === MatchPhase.Playing;
    for (const p of this.players.values()) {
      if (!p.local) this.consumeInput(p);
      if (!playing) setInput(p.tank, idle);
    }
    if (playing) updateBots(this.bots, world);
    else this.resultsLeft--;
    stepWorld(world);
    this.history.record(world);
    for (const p of this.players.values()) this.updateLoss(p);

    for (let i = 0; i < world.eventCount; i++) {
      const e = world.events[i]!;
      if (playing && e.type === EventType.Kill) this.onKill(e.tankId, e.sourceId);
      else if (playing && e.type === EventType.Respawn) this.onRespawn(e.tankId);
      if (this.eventCount >= 255) continue;
      if (this.events.length <= this.eventCount) this.events.push(createNetEvent());
      copyEvent(e, world.tick, this.events[this.eventCount++]!);
    }
    if (playing) {
      const winner = this.rules.checkEnd(this.state, this.settings, world.tick);
      if (winner !== NO_WINNER) this.endRound(winner);
    }
  }

  /** True on ticks that send a snapshot (every SNAPSHOT_INTERVAL_TICKS). */
  snapshotDue(): boolean {
    return this.world.tick % SNAPSHOT_INTERVAL_TICKS === 0;
  }

  /** Snapshot for one client (a view into a reused buffer: send it before the next call). */
  snapshotFor(p: NetPlayer | null): Uint8Array {
    const world = this.world;
    if (this.bodyTick !== world.tick) {
      encodeSnapshotBody(this.bodyWriter, world, this.ids);
      this.body = this.bodyWriter.view8();
      this.bodyTick = world.tick;
    }
    const h = this.header;
    h.tick = world.tick;
    h.players = this.players.size;
    h.slots = this.slots.length;
    h.score0 = this.state.score[0];
    h.score1 = this.state.score[1];
    h.phase = this.state.phase;
    h.uploadLoss = p ? p.uploadLoss : 0;
    return encodeSnapshot(this.outWriter, h, p ? p.tank : null, p ? p.ackSeq : 0, this.body);
  }

  /** Events since the last call (null if none), then clears them. */
  takeEvents(): Uint8Array | null {
    const bytes = encodeEvents(this.eventWriter, this.events, this.eventCount, this.ids);
    this.eventCount = 0;
    return bytes;
  }

  welcome(p: NetPlayer): WelcomeMessage {
    return {
      protocol: PROTOCOL_VERSION,
      settings: this.settings,
      mapId: this.mapId,
      seed: this.seed,
      tick: this.world.tick,
      startTick: this.state.startTick,
      tankId: p.tank.id,
      tanks: this.world.tanks.map((t) => ({ id: t.id, team: t.team, hullId: t.hullId, weaponId: t.weaponId })),
      slotCount: this.slots.length,
      config: this.world.config,
      configVersion: this.configVersion,
    };
  }

  /**
   * Balance hot reload, called between two ticks with a validated config
   * (parseGameConfig against the current one: same ids). Returns the first
   * tick simulated with it; clients switch at that tick (ConfigUpdateMessage).
   */
  applyConfig(config: GameConfig, version: number): number {
    applyConfig(this.world, config);
    setBotsProfile(this.bots, this.profile());
    this.ids.config = config;
    this.configVersion = version;
    return this.world.tick + 1;
  }
}
