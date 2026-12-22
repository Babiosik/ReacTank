import { addBot, assignCtfRoles, CP_DEFEND_SHARE, requestHealing, resolveBotSkill, updateBots, type BotProfile, type BotSystem } from '../bots';
import { createDefaultConfig, PLAYABLE_HULLS, type GameConfig } from '../config';
import { STEP_MS, TEAM_DUMMY } from '../constants';
import { loadMap, MAP_VERSIONS, MAPS, type MapData } from '../maps';
import { createMatchState, MatchPhase, MODES, NO_WINNER, RESULTS_TICKS, type MatchState, type ModeRules } from '../mode/rules';
import type { MatchSettings } from '../mode/settings';
import { compareByScore } from '../mode/scoring';
import { createCtfTracker, onFlagEvent, trackCarriers, type CtfTracker } from '../mode/ctf';
import { enableFlags, FLAG_FROM_BASE, flagEventTeam } from '../sim/flags';
import { createCpTracker, defenseKill, onPointEvent, trackPoints, type CpTracker } from '../mode/cp';
import { enablePoints } from '../sim/points';
import { SPAWN_AUTO, SPAWN_BASE } from '../sim/spawn';
import {
  canUseLoadout,
  ownedLoadout,
  ownedModLevel,
  ownedPaint,
  rankForXp,
  rollBotSeats,
  rollBotName,
  type BotGear,
  type BotIdentity,
  type PlayerProgress,
} from '../progression';
import {
  configVersion,
  createParticipant,
  durationMs,
  roundedStats,
  sameLoadout,
  trackLoadout,
  type DropCounts,
  type LoadoutStats,
  type MatchResult,
  type ParticipantStats,
} from '../mode/stats';
import { StreakTracker } from '../mode/streaks';
import { setupBattle } from '../setup';
import { disableDrops, enableDrops } from '../sim/drops';
import { createInput, EventType, type GameEvent, type StatsHook, type TankInput, type TankState, type World } from '../sim/types';
import { applyConfig, createWorld, respawnTank, setInput, setLoadout, stepWorld } from '../sim/world';
import { ByteWriter } from './bytes';
import { copyEvent, createNetEvent, encodeEvents, type NetEvent } from './events';
import { PoseHistory } from './history';
import { createInputPacket, decodeInputPacket } from './input';
import { NetPlayer } from './player';
import { PROTOCOL_VERSION, SNAPSHOT_INTERVAL_TICKS, type QuickChatMessage, type ScoreRow, type WelcomeMessage } from './protocol';
import { encodeSnapshot, encodeSnapshotBody, NetIds, type SnapshotHeader } from './snapshot';

export { NetPlayer };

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
  /** Bot identities by tank id from the previous round of the battle (nextRound); absent = new bots. */
  bots?: readonly (BotIdentity | undefined)[];
  /** Supply drops on (stage 12b): the game server; offline play has none. */
  drops?: boolean;
  /** The map file to play (default: MAPS[settings.mapId]); a battle keeps it for all its rounds. */
  map?: MapData;
  /** Admin version of `map` (default: MAP_VERSIONS; 0 = built-in). */
  mapVersion?: number;
}

/** One team in the lobby listing / join dialog. */
export interface TeamCount {
  humans: number;
  seats: number;
}

export interface JoinLoadout {
  hullId?: string;
  weaponId?: string;
  /** Display name (trimmed / sanitized by the caller). */
  name?: string;
  /** Preferred team; falls back to the other one when it has no bot seat left. */
  team?: number;
  /**
   * Stable id of a guest browser (accounts use accountId): someone who left
   * and comes back in the same round returns to their old team.
   */
  guestId?: string;
  /** Admin account (verified by the server), null / undefined = guest. */
  accountId?: number | null;
  /** Ownership / rank (see NetPlayer.progress); undefined = unrestricted. */
  progress?: PlayerProgress | null;
  /** Wanted paint (cosmetic); not owned / unknown = the default one. */
  paintId?: string;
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
  /** Supply drops on (MatchOptions.drops). */
  readonly dropsOn: boolean;
  /** Bumps whenever the scoreboard changes in a way worth sending (kills, joins…). */
  statsVersion = 0;
  /** Admin version of the balance in effect (0 = built-in). */
  configVersion: number;
  /** The map file of this battle (sent in Welcome: clients may not know it). */
  readonly mapData: MapData;
  /** Admin version of the map (0 = built-in). */
  readonly mapVersion: number;
  /** Set when the round ends. */
  result: MatchResult | null = null;
  /** Ticks of the results screen left. */
  resultsLeft = 0;
  /** Capture the flag points / counters (null in other modes). */
  readonly ctf: CtfTracker | null = null;
  /** Control points personal points / counters (null in other modes). */
  readonly cp: CpTracker | null = null;

  private readonly byTank = new Map<TankState, NetPlayer>();
  /** By tank id: the tank, and the stats record of whoever drives it now. */
  private readonly tankById: (TankState | undefined)[] = [];
  private readonly owner: (ParticipantStats | undefined)[] = [];
  /** By tank id: the loadout segment of the current owner (counters go to both). */
  private readonly segment: (LoadoutStats | undefined)[] = [];
  /** By tank id: last shot credited as a hit (one hit per shot, however many tanks it touched). */
  private readonly lastHitShot: number[] = [];
  /** By drop type index: boxes picked (all / by bots) and expired untouched this round. */
  private readonly dropPicked: number[] = [];
  private readonly dropBot: number[] = [];
  private readonly dropExpiredN: number[] = [];
  private readonly botStats = new Map<TankState, ParticipantStats>();
  /** Kills in a row per tank (the round's streaks; a new round is a new Match). */
  private readonly streaks = new StreakTracker();
  /** Rejoin key -> team of whoever left this round (they come back to it). */
  private readonly teamMemory = new Map<string, number>();
  private readonly packet = createInputPacket();
  private readonly bodyWriter = new ByteWriter(2048);
  private readonly outWriter = new ByteWriter(2048);
  private readonly eventWriter = new ByteWriter(2048);
  private readonly events: NetEvent[] = [];
  private eventCount = 0;
  private body: Uint8Array = new Uint8Array(0);
  private bodyTick = -1;
  /** By tank id: the bot of a seat (name, rank, paint), kept for the whole battle. */
  private readonly identity: (BotIdentity | undefined)[] = [];
  /** By tank id: what the seat's bot drives this round (it gets it back when a human leaves). */
  private readonly botLoadout: (BotGear | undefined)[] = [];
  /** By tank id: paint id (cosmetic, sent in Welcome / scoreboard, never in snapshots). */
  private readonly paint: string[] = [];
  private readonly header: SnapshotHeader = { tick: 0, players: 0, slots: 0, score0: 0, score1: 0, uploadLoss: 0, phase: 0 };

  constructor(opts: MatchOptions) {
    const config = opts.config ?? createDefaultConfig();
    this.configVersion = opts.configVersion ?? 0;
    this.settings = opts.settings;
    this.rules = MODES[opts.settings.mode];
    this.seed = opts.seed >>> 0;
    const def = opts.map ?? MAPS[this.settings.mapId];
    if (!def || def.id !== this.settings.mapId) throw new Error(`Unknown map '${this.settings.mapId}'`);
    this.mapData = def;
    this.mapVersion = opts.mapVersion ?? (opts.map ? 0 : (MAP_VERSIONS[def.id] ?? 0));
    const map = loadMap(def, config.hulls);
    if (map.width * map.cellSize > MAX_MAP_SIZE || map.height * map.cellSize > MAX_MAP_SIZE) {
      throw new Error(`Map '${def.id}' is larger than the ${MAX_MAP_SIZE} m the snapshot format covers`);
    }
    this.world = createWorld(config, map, this.seed);
    const setup = setupBattle(this.world, this.settings, def);
    this.bots = setup.bots;
    this.seats = setup.seats;
    this.slots = [...setup.seats[0], ...setup.seats[1]];
    this.state = createMatchState(this.world.tick);
    for (const t of this.world.tanks) this.tankById[t.id] = t;
    // bots: identity carried over from the previous round or rolled around the creator's rank, gear rolled every round
    const seats = rollBotSeats(config, this.slots.map((t) => t.id), this.settings.creatorRank ?? 1, this.world.rng, opts.bots, this.slots.map((t) => t.team));
    for (let i = 0; i < this.slots.length; i++) {
      const t = this.slots[i]!;
      const { identity: id, gear } = seats[i]!;
      this.identity[t.id] = id;
      this.botLoadout[t.id] = gear;
      setLoadout(this.world, t, gear.hullId, gear.weaponId, gear.hullLevel, gear.weaponLevel);
      t.hp = t.maxHp;
      const st = createParticipant(`bot:${t.id}`, id.name, t.team, true, t.id, 0);
      st.rank = id.rank;
      this.botStats.set(t, st);
      this.participants.push(st);
      this.owner[t.id] = st;
      this.segment[t.id] = trackLoadout(st, t.hullId, t.weaponId, 0, t.hullLevel, t.weaponLevel);
      this.lastHitShot[t.id] = -1;
      this.paint[t.id] = id.paintId;
    }
    // each bot plays by its own rank (stage 15a)
    for (const b of this.bots.bots) b.profile = this.botProfile(b.tank.id);
    if (this.settings.mode === 'ctf') assignCtfRoles(this.bots.bots);
    else if (this.settings.mode === 'cp') assignCtfRoles(this.bots.bots, CP_DEFEND_SHARE);
    this.world.stats = this;
    this.ids = new NetIds(config);
    this.history = new PoseHistory(this.world.tanks.length);
    this.history.viewTickOf = (t) => this.byTank.get(t)?.viewTick ?? -1;
    this.world.lagComp = this.history;
    this.history.record(this.world);
    this.dropsOn = opts.drops === true;
    for (let i = 0; i < Object.keys(config.drops.types).length; i++) this.dropPicked[i] = this.dropBot[i] = this.dropExpiredN[i] = 0;
    if (this.dropsOn) enableDrops(this.world);
    if (this.settings.mode === 'ctf') {
      if (!enableFlags(this.world)) throw new Error(`Map '${def.id}' has no flag bases`);
      this.ctf = createCtfTracker(this.world, this.bots.nav);
    }
    if (this.settings.mode === 'cp') {
      if (!enablePoints(this.world, this.bots.nav)) throw new Error(`Map '${def.id}' has no control points`);
      this.cp = createCpTracker(this.world);
    }
  }

  get mapId(): string {
    return this.settings.mapId;
  }

  /** Team kills. */
  get score(): readonly [number, number] {
    return this.state.score;
  }

  /** Skill of a seat's bot: its rank (or the admin's botSkillRank override) and its aggression trait. */
  botProfile(tankId: number): BotProfile {
    const id = this.identity[tankId]!;
    return resolveBotSkill(this.world.config, this.settings.botSkillRank ?? id.rank, id.aggression, this.settings.mode);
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

  /** Humans and seats per team [blue, red] (lobby join dialog). */
  teamCounts(): [TeamCount, TeamCount] {
    return [
      { humans: this.humansOn(0), seats: this.seats[0].length },
      { humans: this.humansOn(1), seats: this.seats[1].length },
    ];
  }

  /** Team a player will be on next round. */
  plannedTeam(p: NetPlayer): number {
    return p.nextTeam >= 0 ? p.nextTeam : p.tank.team;
  }

  /**
   * Team switch, only on the results screen (never mid-round): in effect from
   * the next round, if that team has a seat left there (counting everyone's
   * planned team). Asking for the current team cancels a pending switch.
   * Returns the team the player will be on next round.
   */
  requestTeam(id: string, team: unknown): number {
    const p = this.players.get(id);
    if (!p) return -1;
    if (this.state.phase !== MatchPhase.Results || (team !== 0 && team !== 1)) return this.plannedTeam(p);
    if (team === p.tank.team) {
      p.nextTeam = -1;
      return team;
    }
    let planned = 0;
    for (const o of this.players.values()) if (o !== p && this.plannedTeam(o) === team) planned++;
    if (planned < this.seats[team].length) p.nextTeam = team;
    return this.plannedTeam(p);
  }

  private freeSeat(team: number): TankState | undefined {
    return this.seats[team]?.find((t) => !this.byTank.has(t));
  }

  /** True if there is a free seat for another human (on any team). */
  hasFreeSlot(): boolean {
    return !!(this.freeSeat(0) ?? this.freeSeat(1));
  }

  /**
   * The team a newcomer gets: the one they had earlier this round (left and
   * came back), else the preferred one if it has a seat, else the one with
   * fewer humans.
   */
  pickTeam(preferred?: number, rejoinKey = ''): number {
    const before = rejoinKey ? this.teamMemory.get(rejoinKey) : undefined;
    if (before !== undefined && this.freeSeat(before)) return before;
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
    const rejoinKey = opts.accountId != null ? `a:${opts.accountId}` : opts.guestId ? `g:${opts.guestId}` : '';
    const team = this.pickTeam(opts.team, rejoinKey);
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
    p.rejoinKey = rejoinKey;
    p.progress = opts.progress ?? null;
    st.rank = this.humanRank(p);
    this.setPaint(p, opts.paintId);
    this.players.set(id, p);
    this.byTank.set(tank, p);
    this.renameBotsCalled(st.name);
    if (!this.requestLoadout(id, opts.hullId ?? tank.hullId, opts.weaponId ?? tank.weaponId)) {
      // not owned / unknown: keep the owned part, the rest from the starter kit (or the bot's loadout when unrestricted)
      const l = p.progress ? ownedLoadout(this.world.config, p.progress, opts.hullId, opts.weaponId) : { hullId: tank.hullId, weaponId: tank.weaponId };
      if (!this.requestLoadout(id, l.hullId, l.weaponId)) {
        p.hullId = tank.hullId;
        p.weaponId = tank.weaponId;
      }
    }
    respawnTank(this.world, tank);
    this.segment[tank.id] = trackLoadout(st, tank.hullId, tank.weaponId, tick, tank.hullLevel, tank.weaponLevel);
    this.statsVersion++;
    return p;
  }

  /** The human is gone for good: the bot takes the seat back. */
  leave(id: string): void {
    const p = this.players.get(id);
    if (!p) return;
    this.players.delete(id);
    this.byTank.delete(p.tank);
    if (p.rejoinKey) this.teamMemory.set(p.rejoinKey, p.tank.team);
    p.stats.leftTick = this.world.tick;
    p.tank.nextHullId = p.tank.nextWeaponId = '';
    const botSt = this.botStats.get(p.tank)!;
    botSt.leftTick = -1;
    this.owner[p.tank.id] = botSt;
    this.segment[p.tank.id] = trackLoadout(botSt, p.tank.hullId, p.tank.weaponId, this.world.tick, p.tank.hullLevel, p.tank.weaponLevel);
    setInput(p.tank, idle);
    p.tank.spawnChoice = SPAWN_AUTO;
    // the seat's own bot comes back: its paint now, its gear on the next respawn
    const t = p.tank;
    this.paint[t.id] = this.identity[t.id]!.paintId;
    const g = this.botLoadout[t.id]!;
    t.nextHullId = g.hullId === t.hullId && g.hullLevel === t.hullLevel ? '' : g.hullId;
    t.nextWeaponId = g.weaponId === t.weaponId && g.weaponLevel === t.weaponLevel ? '' : g.weaponId;
    t.nextHullLevel = g.hullLevel;
    t.nextWeaponLevel = g.weaponLevel;
    addBot(this.bots, t, this.botProfile(t.id));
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
   * respawnTank), at the modification levels the player owns. Unknown or
   * non-playable ids are ignored.
   */
  requestLoadout(id: string, hullId: unknown, weaponId: unknown): boolean {
    const p = this.players.get(id);
    if (!p) return false;
    if (typeof hullId !== 'string' || typeof weaponId !== 'string') return false;
    if (!(PLAYABLE_HULLS as readonly string[]).includes(hullId) || !this.world.config.weapons[weaponId]) return false;
    if (p.progress && !canUseLoadout(this.world.config, p.progress, hullId, weaponId)) return false;
    p.hullId = hullId;
    p.weaponId = weaponId;
    const t = p.tank;
    const config = this.world.config;
    const hl = ownedModLevel(config, p.progress, 'hull', hullId);
    const wl = ownedModLevel(config, p.progress, 'weapon', weaponId);
    t.nextHullId = hullId === t.hullId && hl === t.hullLevel ? '' : hullId;
    t.nextWeaponId = weaponId === t.weaponId && wl === t.weaponLevel ? '' : weaponId;
    t.nextHullLevel = hl;
    t.nextWeaponLevel = wl;
    return true;
  }

  /**
   * Paint change (join, garage): cosmetic, in effect at once (the scoreboard
   * carries it). Not owned / unknown = the default paint; unrestricted
   * players may pick any paint.
   */
  requestPaint(id: string, paintId: unknown): void {
    const p = this.players.get(id);
    if (!p) return;
    const before = this.paint[p.tank.id];
    this.setPaint(p, paintId);
    if (this.paint[p.tank.id] !== before) this.statsVersion++;
  }

  private setPaint(p: NetPlayer, paintId: unknown): void {
    const config = this.world.config;
    p.paintId = !p.progress && typeof paintId === 'string' && config.paints[paintId] ? paintId : ownedPaint(config, p.progress, paintId);
    this.paint[p.tank.id] = p.paintId;
  }

  /** Paint of a tank (by id). */
  paintOf(tankId: number): string {
    return this.paint[tankId] ?? '';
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
   * every human keeps their garage choice and their team, or takes the one
   * chosen on the results screen (requestTeam). Team memory starts afresh.
   */
  nextRound(seed: number): Match {
    const next = new Match({ settings: this.settings, seed, config: this.world.config, configVersion: this.configVersion, bots: this.identity, drops: this.dropsOn, map: this.mapData, mapVersion: this.mapVersion });
    for (const p of this.players.values()) {
      const np = next.join(p.id, {
        name: p.name,
        team: this.plannedTeam(p),
        guestId: p.rejoinKey.startsWith('g:') ? p.rejoinKey.slice(2) : undefined,
        hullId: p.hullId,
        weaponId: p.weaponId,
        accountId: p.stats.accountId,
        progress: p.progress,
        paintId: p.paintId,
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

  pickup(tank: TankState, type: number, crystals: number): number {
    if (this.state.phase !== MatchPhase.Playing) return 0;
    this.dropPicked[type] = (this.dropPicked[type] ?? 0) + 1;
    const o = this.owner[tank.id];
    if (!o) return 0;
    o.boxes++;
    const content = this.world.config.drops.types[this.world.drops.typeIds[type] ?? '']?.content;
    if (content && (content.buff || content.heal)) {
      // buff / medkit boxes by type id (a new key only on a participant's first box of a type)
      const id = this.world.drops.typeIds[type]!;
      o.buffs[id] = (o.buffs[id] ?? 0) + 1;
    }
    if (o.bot) this.dropBot[type] = (this.dropBot[type] ?? 0) + 1;
    // crystals only for signed-in accounts: guests and bots just make the box disappear
    const credited = !o.bot && o.accountId !== null ? crystals : 0;
    o.boxCrystals += credited;
    return credited;
  }

  dropExpired(type: number): void {
    if (this.state.phase === MatchPhase.Playing) this.dropExpiredN[type] = (this.dropExpiredN[type] ?? 0) + 1;
  }

  /** Rank shown for a human: accounts only (guests and the unrestricted sandbox show none). */
  private humanRank(p: NetPlayer): number {
    return p.progress && p.stats.accountId !== null ? rankForXp(this.world.config.progression, p.progress.xp) : 0;
  }

  /** New account progress (after a round reward or a purchase): rank and allowed loadouts follow it. */
  setProgress(id: string, progress: PlayerProgress): void {
    const p = this.players.get(id);
    if (!p) return;
    p.progress = progress;
    p.stats.rank = this.humanRank(p);
    // a bought modification goes into play on the next respawn
    if (p.hullId && p.weaponId) this.requestLoadout(id, p.hullId, p.weaponId);
    this.statsVersion++;
  }

  /** Bot identity of a seat (by tank id); undefined for a tank that is not a seat. */
  botIdentity(tankId: number): Readonly<BotIdentity> | undefined {
    return this.identity[tankId];
  }

  /**
   * A human joined with the name of a bot in the room: that bot takes a new
   * nickname (world.rng), so names stay unique in the battle.
   */
  private renameBotsCalled(name: string): void {
    const key = name.toLowerCase();
    for (const t of this.slots) {
      const id = this.identity[t.id]!;
      if (id.name.toLowerCase() !== key) continue;
      const taken = new Set<string>();
      for (const s of this.slots) taken.add(this.identity[s.id]!.name.toLowerCase());
      for (const p of this.players.values()) taken.add(p.name.toLowerCase());
      id.name = rollBotName(this.world.rng, taken);
      this.botStats.get(t)!.name = id.name;
    }
  }

  /** Live table: everyone seated now, team 0 first, ranked by score (compareByScore). */
  scoreboard(): ScoreRow[] {
    const rows: ScoreRow[] = [];
    for (const t of this.slots) {
      const st = this.owner[t.id]!;
      rows.push({
        tankId: t.id, name: st.name, team: t.team, bot: st.bot, rank: st.rank, hullId: t.hullId, weaponId: t.weaponId,
        hullLevel: t.hullLevel, weaponLevel: t.weaponLevel, paintId: this.paint[t.id] ?? '',
        score: Math.round(st.score), kills: st.kills, deaths: st.deaths, damage: Math.round(st.damage),
        healing: Math.round(st.healing), shots: st.shots, hits: st.hits, longestStreak: st.longestStreak,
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
    disableDrops(this.world);
    this.world.flags.paused = true;
    this.world.points.paused = true;
    const ticks = s.endTick - s.startTick;
    const drops: Record<string, DropCounts> = {};
    Object.keys(this.world.config.drops.types).forEach((id, i) => {
      drops[id] = { picked: this.dropPicked[i] ?? 0, bots: this.dropBot[i] ?? 0, expired: this.dropExpiredN[i] ?? 0 };
    });
    this.result = {
      settings: this.settings,
      seed: this.seed,
      configVersion: configVersion(this.world.config),
      balanceVersion: this.configVersion,
      mapVersion: this.mapVersion,
      startTick: s.startTick,
      endTick: s.endTick,
      durationTicks: ticks,
      durationMs: durationMs(ticks),
      winner,
      score: [s.score[0], s.score[1]],
      participants: this.participants.map(roundedStats),
      ...(this.dropsOn ? { drops } : {}),
      ...(this.cp ? { cp: { captures: [...this.cp.captures] as [number, number], neutralizes: [...this.cp.neutralizes] as [number, number] } } : {}),
      ...(this.ctf ? { ctf: { captures: [...this.ctf.captures] as [number, number], steals: [...this.ctf.steals] as [number, number], returns: [...this.ctf.returns] as [number, number] } } : {}),
    };
    this.statsVersion++;
  }

  /** A respawn applies a queued garage change: a new loadout segment (allocates, but only on an actual change). */
  private onRespawn(tankId: number): void {
    const t = this.tankById[tankId];
    const o = this.owner[tankId];
    if (!t || !o) return;
    const seg = this.segment[tankId];
    if (seg && sameLoadout(seg, t.hullId, t.weaponId, t.hullLevel, t.weaponLevel)) return;
    this.segment[tankId] = trackLoadout(o, t.hullId, t.weaponId, this.world.tick, t.hullLevel, t.weaponLevel);
  }

  /** Counts a kill; returns the packed streak info for the event's value (see mode/streaks.ts). */
  private onKill(victimId: number, killerId: number): number {
    const victim = this.tankById[victimId];
    if (!victim || victim.team === TEAM_DUMMY) return 0;
    const vo = this.owner[victimId];
    if (vo) vo.deaths++;
    const vs = this.segment[victimId];
    if (vs) vs.deaths++;
    const killer = killerId === victimId ? undefined : this.tankById[killerId];
    const scorer = this.rules.killScorer(killer ? killer.team : -1, victim.team);
    if (scorer >= 0) {
      if (this.rules.killsScore) this.state.score[scorer]!++;
      const ko = this.owner[killerId];
      if (ko) {
        ko.kills++;
        if (!victim.isStatic) ko.score += this.world.config.scoring.kill;
        if (this.cp && killer && defenseKill(this.world, killer, victim)) ko.score += this.world.config.cp.defenseBonus;
      }
      const ks = this.segment[killerId];
      if (ks) ks.kills++;
    }
    const packed = this.streaks.onKill(victimId, scorer >= 0 && killer ? killerId : -1);
    const ko = this.owner[killerId];
    if (packed && ko) ko.longestStreak = Math.max(ko.longestStreak, this.streaks.streakOf(killerId));
    this.statsVersion++;
    return packed;
  }

  private readonly ctfCredit = (tankId: number, points: number): void => {
    const o = this.owner[tankId];
    if (o && points > 0) o.score += points;
  };

  private readonly teamOf = (tankId: number): number => this.tankById[tankId]?.team ?? -1;

  private readonly cpTally = (tankId: number, kind: 'capture' | 'neutralize'): void => {
    const o = this.owner[tankId];
    if (!o) return;
    if (kind === 'capture') o.pointCaptures++;
    else o.pointNeutralizes++;
  };

  /** A control point event: counters, pool points (mode/cp.ts). */
  private onPoint(e: Readonly<GameEvent>): void {
    onPointEvent(this.cp!, this.world, e, this.ctfCredit, this.cpTally);
    this.statsVersion++;
  }

  /** A capture the flag event: team score, counters, points (mode/ctf.ts). */
  private onFlag(e: Readonly<GameEvent>): void {
    const tr = this.ctf!;
    onFlagEvent(tr, this.world, e, this.ctfCredit, this.teamOf);
    const o = e.tankId >= 0 ? this.owner[e.tankId] : undefined;
    if (e.type === EventType.FlagCapture) {
      this.state.score[1 - flagEventTeam(e.value)]!++;
      if (o) o.captures++;
    } else if (e.type === EventType.FlagTake && e.value & FLAG_FROM_BASE) {
      if (o) o.steals++;
    } else if (e.type === EventType.FlagReturn && e.tankId >= 0) {
      if (o) o.returns++;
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
    if (!p.takeToken()) return false;
    const pkt = this.packet;
    if (!decodeInputPacket(bytes, pkt)) {
      p.rejectedPackets++;
      return false;
    }
    p.queuePacket(pkt);
    return true;
  }

  /**
   * Team quick chat from player `id`: a valid phrase index, at most one per
   * `quickChat.cooldownMs` (world ticks: deterministic). A heal request makes
   * allied healer bots favour the author. Returns what the author's team
   * gets (see chatAudience), or null when rejected.
   */
  quickChat(id: string, phrase: unknown): QuickChatMessage | null {
    const p = this.players.get(id);
    const qc = this.world.config.quickChat;
    if (!p || typeof phrase !== 'number' || !Number.isInteger(phrase) || phrase < 0 || phrase >= qc.phrases.length) return null;
    const tick = this.world.tick;
    if (tick - p.lastChatTick < Math.round(qc.cooldownMs / STEP_MS)) return null;
    p.lastChatTick = tick;
    if (qc.phrases[phrase]!.request === 'heal' && p.tank.alive) requestHealing(this.bots, this.world, p.tank);
    return { tankId: p.tank.id, phrase };
  }

  /**
   * Control points: where player `id` wants to respawn (SPAWN_AUTO, SPAWN_BASE
   * or a point index). Checked again when the tank respawns (sim/spawn.ts).
   * False for anything else.
   */
  spawnChoice(id: string, choice: unknown): boolean {
    const p = this.players.get(id);
    if (!p || !this.cp || typeof choice !== 'number' || !Number.isInteger(choice)) return false;
    if (choice < SPAWN_BASE || choice >= this.world.points.points.length) return false;
    p.tank.spawnChoice = choice;
    return true;
  }

  /** Who sees a quick chat message: the connected players on the author's team (the author included). */
  chatAudience(msg: Readonly<QuickChatMessage>): NetPlayer[] {
    const team = this.tankById[msg.tankId]?.team;
    const out: NetPlayer[] = [];
    for (const p of this.players.values()) if (p.connected && p.tank.team === team) out.push(p);
    return out;
  }

  /** Advances the match by one 30 Hz tick. */
  step(): void {
    const world = this.world;
    const playing = this.state.phase === MatchPhase.Playing;
    for (const p of this.players.values()) {
      if (!p.local) p.consumeInput();
      if (!playing) setInput(p.tank, idle);
    }
    if (playing) updateBots(this.bots, world);
    else this.resultsLeft--;
    stepWorld(world);
    this.history.record(world);
    for (const p of this.players.values()) p.updateLoss(world.tick);
    if (playing && this.cp) {
      const paid = world.points.paid;
      if (paid[0] || paid[1]) {
        this.state.score[0] += paid[0];
        this.state.score[1] += paid[1];
      }
    }

    for (let i = 0; i < world.eventCount; i++) {
      const e = world.events[i]!;
      if (playing && e.type === EventType.Kill) e.value = this.onKill(e.tankId, e.sourceId);
      else if (playing && e.type === EventType.Respawn) this.onRespawn(e.tankId);
      else if (playing && this.ctf && e.type >= EventType.FlagTake && e.type <= EventType.FlagCapture) this.onFlag(e);
      else if (playing && this.cp && (e.type === EventType.PointNeutralize || e.type === EventType.PointCapture)) this.onPoint(e);
      if (this.eventCount >= 255) continue;
      if (this.events.length <= this.eventCount) this.events.push(createNetEvent());
      copyEvent(e, world.tick, this.events[this.eventCount++]!);
    }
    if (playing && this.ctf) trackCarriers(this.ctf, world);
    if (playing && this.cp) trackPoints(this.cp, world, STEP_MS);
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
      map: this.mapData,
      mapVersion: this.mapVersion,
      seed: this.seed,
      tick: this.world.tick,
      startTick: this.state.startTick,
      tankId: p.tank.id,
      tanks: this.world.tanks.map((t) => ({ id: t.id, team: t.team, hullId: t.hullId, weaponId: t.weaponId, hullLevel: t.hullLevel, weaponLevel: t.weaponLevel, paintId: this.paint[t.id] ?? '' })),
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
    // rank thresholds may have changed (owned loadouts stay: only new picks are checked); bots keep their rank
    const ranks = config.progression.ranks.length;
    for (const [t, st] of this.botStats) st.rank = this.identity[t.id]!.rank = Math.min(this.identity[t.id]!.rank, ranks);
    for (const b of this.bots.bots) b.profile = this.botProfile(b.tank.id);
    for (const p of this.players.values()) p.stats.rank = this.humanRank(p);
    this.statsVersion++;
    this.ids.config = config;
    this.configVersion = version;
    return this.world.tick + 1;
  }
}
