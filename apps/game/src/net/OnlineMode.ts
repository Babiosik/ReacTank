import { Client, type Room } from '@colyseus/sdk';
import {
  ByteWriter,
  ClockSync,
  applyConfig,
  createMirrorWorld,
  createNetEvent,
  createSnapshot,
  decodeEvents,
  decodeSnapshot,
  peekSnapshotTick,
  encodeInputPacket,
  EventQueue,
  EventType,
  INPUT_REDUNDANCY,
  INTERP_DELAY_TICKS,
  MatchPhase,
  NetIds,
  RESULTS_MS,
  NetMsg,
  Predictor,
  PROTOCOL_VERSION,
  ROOM_NAME,
  setNetPose,
  SNAPSHOT_INTERVAL_TICKS,
  SnapshotBuffer,
  STEP_MS,
  type ConfigUpdateMessage,
  type GameConfig,
  type InputFrame,
  type JoinOptions,
  type MatchResult,
  type MatchSettings,
  type NetEvent,
  type RewardMessage,
  type TeamMessage,
  type QuickChatMessage,
  type QuickChatRequest,
  type SpawnChoiceRequest,
  type ScoreboardMessage,
  type ScoreRow,
  type Pose,
  type TankInput,
  type TankState,
  type WelcomeMessage,
  type World,
  pivotX,
  pivotY,
  tankWeapon,
} from '@tanks/shared';
import { account } from '../app/account';
import type { GameMode } from '../game/GameMode';

/** Colyseus close code for a leave the client asked for. */
const CONSENTED = 4000;
const STATS_WINDOW_MS = 3000;

type LinkState = 'connected' | 'reconnecting' | 'lost';

/**
 * Online play against the authoritative server: the own tank is predicted
 * locally and reconciled on every snapshot; everything else is drawn ~100 ms
 * in the past, interpolated between snapshots. Own shots get instant
 * cosmetic effects; damage only ever comes from the server.
 */
/** Where to connect: create a battle, or join one from the lobby list. */
export type BattleTarget = { create: MatchSettings; seed?: number } | { roomId: string };

export class OnlineMode implements GameMode {
  readonly online = true;
  readonly bots = null;
  readonly score: [number, number] = [0, 0];
  phase: number = MatchPhase.Playing;
  result: MatchResult | null = null;
  reward: RewardMessage | null = null;
  onEvents: (world: World) => void = () => {};
  onNewRound: () => void = () => {};
  onLost: (message: string) => void = () => {};
  onQuickChat: (msg: QuickChatMessage) => void = () => {};

  private readonly ids: NetIds;
  /** Balance of the server's match (Welcome / ConfigUpdate); the mirror world runs on it. */
  private config: GameConfig;
  /** Hot reload waiting for its first snapshot (see ConfigUpdateMessage). */
  private pendingConfig: ConfigUpdateMessage | null = null;
  private configVersion: number;
  private welcome: WelcomeMessage;
  private _world: World;
  private _player: TankState;
  private predictor: Predictor;
  private rows: ScoreRow[] = [];
  private resultAt = 0;
  /** Team for the next round confirmed by the server (TeamChoice), -1 = unchanged. */
  private plannedTeam = -1;
  private readonly buffer = new SnapshotBuffer();
  private readonly clock = new ClockSync();
  private readonly queue = new EventQueue();
  private readonly snap = createSnapshot();
  private readonly decoded: NetEvent[] = [];
  private readonly local = createNetEvent();
  private readonly writer = new ByteWriter(256);
  private readonly frames: InputFrame[] = [];
  private readonly pose: Pose = { x: 0, y: 0, z: 0, angle: 0, turretAngle: 0, pitch: 0, roll: 0 };
  private renderTick = 0;
  private link: LinkState = 'connected';
  private lostMessage = '';

  // link stats
  private rtt = -1;
  private lastSnapTick = -1;
  private snapsReceived = 0;
  private snapsMissed = 0;
  private downLoss = 0;
  private statsAt = 0;
  private players = 0;
  private slots = 0;
  private uploadLoss = 0;

  // instant cosmetics for the own weapon
  private cooldownMs = 0;
  private chargeLeftMs = 0;
  private fireHeld = false;

  private readonly pingTimer: ReturnType<typeof setInterval>;

  /** Creates or joins a battle and resolves once the server's welcome arrived. */
  static async connect(url: string, target: BattleTarget, options: JoinOptions): Promise<OnlineMode> {
    const client = new Client(url);
    const opts: JoinOptions = { ...options, protocol: PROTOCOL_VERSION };
    const room =
      'create' in target
        ? await client.create(ROOM_NAME, { ...opts, settings: target.create, seed: target.seed })
        : await client.joinById(target.roomId, opts);
    const welcome = await new Promise<WelcomeMessage>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('No welcome from the server')), 5000);
      room.onMessage(NetMsg.Welcome, (w: WelcomeMessage) => {
        clearTimeout(timer);
        resolve(w);
      });
    });
    return new OnlineMode(room, welcome);
  }

  private constructor(
    private readonly room: Room,
    welcome: WelcomeMessage,
  ) {
    const config = welcome.config;
    this.config = config;
    this.configVersion = welcome.configVersion;
    this.welcome = welcome;
    this.ids = new NetIds(config);
    this._world = createMirrorWorld(config, welcome);
    this._player = this._world.tanks.find((t) => t.id === welcome.tankId)!;
    this.predictor = new Predictor(createMirrorWorld(config, welcome), welcome.tankId);
    this.slots = welcome.slotCount;

    room.onMessage(NetMsg.Welcome, (w: WelcomeMessage) => this.onWelcome(w));
    room.onMessage(NetMsg.Scoreboard, (m: ScoreboardMessage) => (this.rows = m.rows));
    room.onMessage(NetMsg.TeamChoice, (m: TeamMessage) => (this.plannedTeam = m.team));
    room.onMessage(NetMsg.RoundEnd, (r: MatchResult) => {
      this.result = r;
      this.plannedTeam = -1;
      this.reward = null;
      this.resultAt = performance.now();
    });
    room.onMessage(NetMsg.Reward, (m: RewardMessage) => {
      this.reward = m;
      account.applyReward(m);
    });
    room.onMessage(NetMsg.Snapshot, (bytes: Uint8Array) => this.onSnapshot(bytes));
    room.onMessage(NetMsg.Config, (m: ConfigUpdateMessage) => this.onConfig(m));
    room.onMessage(NetMsg.Events, (bytes: Uint8Array) => this.onEventsMessage(bytes));
    room.onMessage(NetMsg.QuickChatEvent, (m: QuickChatMessage) => this.onQuickChat(m));
    room.onMessage(NetMsg.Pong, (m: { t: number }) => {
      const sample = performance.now() - m.t;
      this.rtt = this.rtt < 0 ? sample : this.rtt + (sample - this.rtt) * 0.25;
    });
    room.onDrop(() => (this.link = 'reconnecting'));
    room.onReconnect(() => (this.link = 'connected'));
    room.onLeave((code: number) => {
      this.link = 'lost';
      if (code === CONSENTED) return;
      this.lostMessage = 'Зʼєднання з сервером втрачено';
      this.onLost(this.lostMessage);
    });
    this.pingTimer = setInterval(() => {
      if (this.link === 'connected') this.room.send(NetMsg.Ping, { t: performance.now() });
    }, 1000);
  }

  get world(): World {
    return this._world;
  }

  get player(): TankState {
    return this._player;
  }

  get seed(): number {
    return this.welcome.seed;
  }

  get settings(): MatchSettings {
    return this.welcome.settings;
  }

  private onWelcome(w: WelcomeMessage): void {
    const prev = this.welcome;
    this.welcome = w;
    this.pendingConfig = null;
    if (w.configVersion !== this.configVersion) {
      // Published while we were away (reconnect) or between rounds.
      this.switchConfig(w.config, w.configVersion);
      applyConfig(this.predictor.world, w.config);
    }
    if (w.seed !== prev.seed || w.startTick !== prev.startTick || w.tankId !== prev.tankId) {
      // A new round: a fresh world (ticks start over), same room.
      this._world = createMirrorWorld(this.config, w);
      this._player = this._world.tanks.find((t) => t.id === w.tankId)!;
      this.predictor = new Predictor(createMirrorWorld(this.config, w), w.tankId);
      this.slots = w.slotCount;
      this.score[0] = this.score[1] = 0;
      this.phase = MatchPhase.Playing;
      this.result = null;
      this.reward = null;
      this.cooldownMs = this.chargeLeftMs = 0;
      this.onNewRound();
    }
    // Reconnected or new round: start the streams over.
    this.buffer.clear();
    this.queue.clear();
    this.lastSnapTick = -1;
    this.link = 'connected';
  }

  /** Hot reload: in effect from server tick m.tick; the predictor switches on the same snapshot. */
  private onConfig(m: ConfigUpdateMessage): void {
    this.pendingConfig = m;
    this.predictor.scheduleConfig(m.config, m.tick);
  }

  /** New balance for decoding and the mirror world (the predictor switches itself). */
  private switchConfig(config: GameConfig, version: number): void {
    this.config = config;
    this.configVersion = version;
    this.ids.config = config;
    applyConfig(this._world, config);
  }

  private onSnapshot(bytes: Uint8Array): void {
    const s = this.snap;
    const pending = this.pendingConfig;
    // Switch before decoding: energy is encoded relative to the new energyMax.
    if (pending && peekSnapshotTick(bytes) >= pending.tick) {
      this.pendingConfig = null;
      this.switchConfig(pending.config, pending.version);
    }
    if (!decodeSnapshot(bytes, this.ids, s)) return;
    if (this.lastSnapTick >= 0) {
      const gap = Math.round((s.tick - this.lastSnapTick) / SNAPSHOT_INTERVAL_TICKS) - 1;
      if (gap > 0) this.snapsMissed += gap;
    }
    this.lastSnapTick = Math.max(this.lastSnapTick, s.tick);
    this.snapsReceived++;
    this.clock.observe(s.tick, performance.now());
    if (!this.buffer.push(s)) return;
    this.predictor.reconcile(s);
    this.score[0] = s.score[0];
    this.score[1] = s.score[1];
    this.phase = s.phase;
    this.players = s.players;
    this.slots = s.slots;
    this.uploadLoss = s.uploadLoss;
  }

  private onEventsMessage(bytes: Uint8Array): void {
    const n = decodeEvents(bytes, this.ids, this.decoded);
    for (let i = 0; i < n; i++) this.queue.push(this.decoded[i]!);
  }

  step(input: Readonly<TankInput>): void {
    this.predictor.step(input);
    this.cosmetics(input);
    if (this.link !== 'connected') return;
    const n = this.predictor.recent(INPUT_REDUNDANCY, this.frames);
    this.room.sendBytes(NetMsg.Input, encodeInputPacket(this.writer, this.frames, n, this.renderTick));
  }

  /** Muzzle flash / recoil / charge glow right away, ahead of the server. */
  private cosmetics(input: Readonly<TankInput>): void {
    const t = this.predictor.tank;
    const w = tankWeapon(this.world, t);
    this.fireHeld = input.fire;
    if (this.cooldownMs > 0) this.cooldownMs -= STEP_MS;
    if (this.chargeLeftMs > 0) {
      this.chargeLeftMs -= STEP_MS;
      if (this.chargeLeftMs <= 0) this.localMuzzle(t);
    }
    if (!t.alive || !input.fire || this.cooldownMs > 0) return;
    if (w.fire === 'projectile') {
      this.localMuzzle(t);
      this.cooldownMs = w.reloadMs;
    } else if (w.fire === 'hitscan') {
      const charge = w.chargeMs ?? 0;
      if (charge > 0) this.chargeLeftMs = charge;
      else this.localMuzzle(t);
      this.cooldownMs = charge + w.reloadMs;
    }
  }

  private localMuzzle(t: TankState): void {
    const w = tankWeapon(this.world, t);
    const a = t.angle + t.turretAngle;
    const e = this.local;
    e.tick = 0; // released on the next frame
    e.type = EventType.Fire;
    e.x = pivotX(t) + Math.cos(a) * w.muzzleLength;
    e.y = pivotY(t) + Math.sin(a) * w.muzzleLength;
    e.z = t.z + t.muzzleHeight;
    e.tankId = -1;
    e.sourceId = t.id;
    e.value = a;
    e.weaponId = t.weaponId;
    this.queue.push(e);
  }

  /** Own muzzle effects already played locally. */
  private readonly filter = (e: NetEvent): boolean => {
    if (e.tick === 0 || e.sourceId !== this.player.id) return true;
    return !(e.type === EventType.Fire && this.world.config.weapons[e.weaponId]?.fire === 'projectile');
  };

  frame(alpha: number, dtSec: number, nowMs: number): number {
    if (this.clock.synced) {
      const target = this.clock.serverTick(nowMs) - INTERP_DELAY_TICKS;
      // Never run backwards; jump if far off (e.g. after a stall).
      this.renderTick = Math.abs(target - this.renderTick) > 15 ? target : Math.max(this.renderTick, target);
    }
    this.buffer.sample(this.renderTick, this.world, this.player.id);

    const pred = this.predictor;
    pred.smooth(dtSec);
    const p = pred.renderPose(alpha, this.pose);
    const me = this.player;
    setNetPose(me, p.x, p.y, p.z, p.angle, p.turretAngle, p.pitch, p.roll);
    me.vz = pred.tank.vz;
    me.speed = pred.tank.speed; // engine pitch
    me.alive = pred.tank.alive;
    // Instant feedback for the own weapon (the server confirms damage later).
    const w = tankWeapon(this.world, me);
    if (w.fire === 'cone' || w.fire === 'beam') me.firing = this.fireHeld && me.alive && !me.overheated && me.energy > 0;
    else if (w.fire === 'hitscan') {
      me.chargeMs = Math.max(0, this.chargeLeftMs);
      me.reloadMs = this.chargeLeftMs > 0 ? 0 : Math.max(0, this.cooldownMs);
    } else me.reloadMs = Math.max(0, this.cooldownMs);

    if (this.queue.release(this.renderTick, this.world, this.filter) > 0) this.onEvents(this.world);
    this.updateStats(nowMs);
    return 1;
  }

  private updateStats(nowMs: number): void {
    if (nowMs - this.statsAt < STATS_WINDOW_MS) return;
    this.statsAt = nowMs;
    const total = this.snapsReceived + this.snapsMissed;
    this.downLoss = total > 0 ? (this.snapsMissed / total) * 100 : 0;
    this.snapsReceived = this.snapsMissed = 0;
  }

  setLoadout(hullId: string, weaponId: string, paintId?: string): void {
    this.room.send(NetMsg.Loadout, paintId ? { hullId, weaponId, paintId } : { hullId, weaponId });
  }

  timeLeftMs(): number | null {
    const limit = this.welcome.settings.timeLimitMs;
    if (limit === undefined) return null;
    const now = this.result ? this.result.endTick : Math.max(this.lastSnapTick, this.welcome.tick);
    return Math.max(0, limit - (now - this.welcome.startTick) * STEP_MS);
  }

  scoreboard(): readonly ScoreRow[] {
    return this.rows;
  }

  requestTeam(team: number): void {
    this.room.send(NetMsg.Team, { team } satisfies TeamMessage);
  }

  quickChat(phrase: number): void {
    this.room.send(NetMsg.QuickChat, { phrase } satisfies QuickChatRequest);
  }

  spawnChoice(point: number): void {
    this.room.send(NetMsg.SpawnChoice, { point } satisfies SpawnChoiceRequest);
  }

  nextTeam(): number {
    return this.plannedTeam >= 0 ? this.plannedTeam : this._player.team;
  }

  resultsLeftMs(): number {
    return this.result ? Math.max(0, RESULTS_MS - (performance.now() - this.resultAt)) : 0;
  }

  netStatus(): string {
    const ping = this.rtt < 0 ? '—' : `${Math.round(this.rtt)} мс`;
    const fix = this.predictor.lastCorrection;
    return (
      `онлайн · пінг ${ping} · втрати ↓${this.downLoss.toFixed(0)}% ↑${this.uploadLoss}% · ` +
      `гравців ${this.players}/${this.slots}` +
      (fix > 0.05 ? ` · корекція ${(fix * 100).toFixed(0)} см` : '')
    );
  }

  banner(): string | null {
    if (this.link === 'reconnecting') return 'Зʼєднання перервано — перепідключення…';
    if (this.link === 'lost') return this.lostMessage || null;
    return null;
  }

  dispose(): void {
    clearInterval(this.pingTimer);
    void this.room.leave();
  }
}
