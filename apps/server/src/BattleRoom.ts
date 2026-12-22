import { randomInt } from 'node:crypto';
import { type Client, Room } from '@colyseus/core';
import {
  type BattleMetadata,
  type BattleStatus,
  cleanPlayerName,
  type ConfigUpdateMessage,
  defaultMatchSettings,
  type JoinOptions,
  type LoadoutMessage,
  Match,
  MatchPhase,
  NetMsg,
  parseMatchSettings,
  rankForXp,
  type PingMessage,
  type TeamMessage,
  type QuickChatRequest,
  type SpawnChoiceRequest,
  PROTOCOL_VERSION,
  RECONNECT_SECONDS,
  STEP_MS,
  ticksLeft,
  toMatchRecord,
  type AccountReward,
  accountWon,
  firstWinAvailable,
  rankUps,
  type MatchResult,
  withFirstWin,
  GUEST_PROGRESS,
  type RewardMessage,
  roundRewards,
  withReward,
} from '@tanks/shared';
import { type GameAccount, type MatchReporter, verifyToken } from './accounts';
import { type ActiveConfig, type AdminLink, ConfigStore } from './config';
import { FixedTicker } from './ticker';

/** Metadata (lobby list) refresh at least this often, even if nothing visible changed. */
const METADATA_EVERY_TICKS = 5 * 30;
/** Scoreboard messages at most this often. */
const SCOREBOARD_MIN_MS = 500;

function newSeed(): number {
  return randomInt(1, 0xffffffff);
}

/**
 * One battle: its settings live in the room metadata (the lobby lists it in
 * real time), the authoritative Match runs here at a fixed 30 Hz and clients
 * only send inputs. When a round ends: results for RESULTS_MS, then the next
 * round with a new seed (new Welcome to everyone). An empty battle closes
 * after `emptyCloseMs`. No Colyseus schema state: snapshots and events are
 * our own compact binary messages.
 */
export class BattleRoom extends Room {
  /** How long a battle without humans stays listed (startServer can override it, tests do). */
  static emptyCloseMs = 3 * 60_000;

  override patchRate = null;
  override autoDispose = false;
  /** Generous hard cap (30 inputs/s + pings); finer limits live in Match. */
  override maxMessagesPerSecond = 200;

  private match!: Match;
  private ticker!: FixedTicker;
  private tickMsTotal = 0;
  private tickMsMax = 0;
  private ticksSinceLog = 0;
  private resultSent = false;
  private sentStatsVersion = -1;
  private lastBoardMs = 0;
  private metaKey = '';
  private metaTicks = 0;
  private emptyTimer: { clear(): void } | null = null;
  private tickErrors = 0;
  /** Published balance waiting for the next tick boundary. */
  private pendingConfig: ActiveConfig | null = null;
  private unsubscribe: () => void = () => {};
  /** Admin overview numbers: EMA of the tick cost, worst tick of the window, last snapshot size. */
  private tickMsAvg = 0;
  private tickMsWindowMax = 0;
  private tickMsShownMax = 0;
  private snapshotBytes = 0;

  /** Balance shared by every room (startServer installs the one fed by the admin panel). */
  static store = new ConfigStore();
  /** Live rooms, for GET /api/status. */
  static readonly rooms = new Set<BattleRoom>();
  /** Admin panel (game tokens); null = everyone plays as a guest. */
  static admin: AdminLink | null = null;
  /** Posts finished rounds to the admin; null = no match history. */
  static reporter: MatchReporter | null = null;

  override async onCreate(options: JoinOptions = {}): Promise<void> {
    if (options.protocol !== PROTOCOL_VERSION) throw protocolError(options.protocol);
    const parsed = parseMatchSettings(options.settings ?? defaultMatchSettings());
    if (!parsed.ok) throw new Error(`Invalid battle settings: ${parsed.error}`);
    const seed = Number.isInteger(options.seed) && options.seed! > 0 ? options.seed! >>> 0 : newSeed();
    // bot ranks follow the creator's rank, fixed now (never what the client claims; guest = 1)
    const creator = await verifyToken(BattleRoom.admin, options.token);
    const active = BattleRoom.store.active;
    const creatorRank = creator ? rankForXp(active.config.progression, creator.progress.xp) : 1;
    // "bots as at rank N" is a dev switch: only an admin's battle keeps it
    const botSkillRank = creator?.role === 'admin' ? parsed.settings.botSkillRank : undefined;
    this.match = new Match({ settings: { ...parsed.settings, creatorRank, botSkillRank }, seed, config: active.config, configVersion: active.version, drops: true });
    this.maxClients = this.match.slots.length;
    this.unsubscribe = BattleRoom.store.subscribe((c) => (this.pendingConfig = c));
    BattleRoom.rooms.add(this);

    this.onMessageBytes(NetMsg.Input, (client: Client, bytes: Uint8Array) => {
      this.match.receiveInput(client.sessionId, bytes);
    });
    this.onMessage(NetMsg.Loadout, (client: Client, msg: Partial<LoadoutMessage> | undefined) => {
      if (!this.match.requestLoadout(client.sessionId, msg?.hullId, msg?.weaponId)) {
        console.warn(`[room ${this.roomId}] rejected loadout ${JSON.stringify(msg)?.slice(0, 80)}: unknown hull / turret id`);
      }
      if (msg?.paintId !== undefined) this.match.requestPaint(client.sessionId, msg.paintId);
    });
    this.onMessage(NetMsg.Team, (client: Client, msg: Partial<TeamMessage> | undefined) => {
      // results screen only (Match refuses mid-round); the answer is the team for the next round
      const team = this.match.requestTeam(client.sessionId, msg?.team);
      if (team >= 0) client.send(NetMsg.TeamChoice, { team } satisfies TeamMessage);
    });
    this.onMessage(NetMsg.QuickChat, (client: Client, msg: Partial<QuickChatRequest> | undefined) => {
      // Match validates the phrase and rate limits; only the author's team hears it
      const said = this.match.quickChat(client.sessionId, msg?.phrase);
      if (!said) return;
      const audience = new Set(this.match.chatAudience(said).map((p) => p.id));
      for (const c of this.clients) if (audience.has(c.sessionId)) c.send(NetMsg.QuickChatEvent, said);
    });
    this.onMessage(NetMsg.SpawnChoice, (client: Client, msg: Partial<SpawnChoiceRequest> | undefined) => {
      // control points: the wish is kept on the tank, checked again at the respawn (Match / sim)
      this.match.spawnChoice(client.sessionId, msg?.point);
    });
    this.onMessage(NetMsg.Ping, (client: Client, msg: Partial<PingMessage> | undefined) => {
      client.send(NetMsg.Pong, { t: typeof msg?.t === 'number' ? msg.t : 0 });
    });

    this.updateMetadata(true);
    this.armEmptyTimer();
    this.ticker = new FixedTicker(STEP_MS, () => this.safeTick());
    this.ticker.start();
    const s = parsed.settings;
    console.log(
      `[${this.roomId}] created "${s.name}": ${s.mode} on ${s.mapId}, ${s.botsPerTeam}/team, bot rank ~${creatorRank}${botSkillRank ? ` (skill of rank ${botSkillRank})` : ''}, ` +
        `kills ${s.killLimit ?? '-'}, captures ${s.captureLimit ?? '-'}, points ${s.pointLimit ?? '-'}, time ${s.timeLimitMs ? s.timeLimitMs / 60000 + ' min' : '-'}, seed ${seed}`,
    );
  }

  /** A game token makes the player an account (name from the account); no / bad token or admin down = guest. */
  override async onAuth(_client: Client, options: JoinOptions = {}): Promise<{ account: GameAccount | null }> {
    if (options.protocol !== PROTOCOL_VERSION) throw protocolError(options.protocol);
    return { account: await verifyToken(BattleRoom.admin, options.token) };
  }

  override onJoin(client: Client, options: JoinOptions = {}, auth?: { account: GameAccount | null }): void {
    const account = auth?.account ?? null;
    const p = this.match.join(client.sessionId, {
      name: cleanPlayerName(account ? account.name : options.name),
      accountId: account?.id ?? null,
      // ownership is enforced in Match (join + every loadout message): guests get the starter kit
      progress: account ? account.progress : GUEST_PROGRESS,
      team: typeof options.team === 'number' ? options.team : undefined,
      guestId: !account && typeof options.guestId === 'string' ? options.guestId.slice(0, 64) : undefined,
      hullId: typeof options.hullId === 'string' ? options.hullId : undefined,
      weaponId: typeof options.weaponId === 'string' ? options.weaponId : undefined,
      // cosmetic, but still only an owned paint (else the default one)
      paintId: typeof options.paintId === 'string' ? options.paintId : account?.garage?.paintId,
    });
    if (!p) throw new Error('The battle is full');
    this.emptyTimer?.clear();
    this.emptyTimer = null;
    client.send(NetMsg.Welcome, this.match.welcome(p));
    client.send(NetMsg.Scoreboard, { rows: this.match.scoreboard() });
    if (this.match.result) client.send(NetMsg.RoundEnd, this.match.result);
    this.updateMetadata(false);
    this.log(`"${p.name}"${account ? ` (account #${account.id})` : ' (guest)'} joined → team ${p.tank.team}, tank #${p.tank.id}`, client);
  }

  override onDrop(client: Client): void {
    this.match.setConnected(client.sessionId, false);
    // Rejected when it times out or the room shuts down; onLeave handles both.
    this.allowReconnection(client, RECONNECT_SECONDS).then(undefined, () => {});
    this.log(`dropped, waiting ${RECONNECT_SECONDS}s for a reconnect`, client);
  }

  override onReconnect(client: Client): void {
    this.match.setConnected(client.sessionId, true);
    const p = this.match.players.get(client.sessionId);
    if (p) client.send(NetMsg.Welcome, this.match.welcome(p));
    this.log('reconnected', client);
  }

  override onLeave(client: Client): void {
    this.match.leave(client.sessionId);
    this.log('left, a bot takes the seat', client);
    this.updateMetadata(false);
    if (this.match.playerCount === 0) this.armEmptyTimer();
  }

  override onDispose(): void {
    this.ticker.stop();
    this.unsubscribe();
    BattleRoom.rooms.delete(this);
    console.log(`[${this.roomId}] disposed`);
  }

  private armEmptyTimer(): void {
    this.emptyTimer?.clear();
    this.emptyTimer = this.clock.setTimeout(() => {
      if (this.match.playerCount > 0) return;
      console.log(`[${this.roomId}] empty for ${BattleRoom.emptyCloseMs / 1000}s, closing`);
      void this.disconnect();
    }, BattleRoom.emptyCloseMs);
  }

  /** Lobby listing; persisted only when something visible changed (or every few seconds for the clock). */
  private updateMetadata(force: boolean): void {
    const m = this.match;
    const s = m.settings;
    const left = s.timeLimitMs === undefined ? null : Math.round(ticksLeft(m.state, s, m.world.tick) * STEP_MS);
    const teams = m.teamCounts();
    const key = `${m.state.score[0]}:${m.state.score[1]}:${m.state.phase}:${teams[0].humans}:${teams[1].humans}:${m.seed}`;
    if (!force && key === this.metaKey && this.metaTicks < METADATA_EVERY_TICKS) return;
    this.metaKey = key;
    this.metaTicks = 0;
    const meta: BattleMetadata = {
      protocol: PROTOCOL_VERSION,
      name: s.name,
      mapId: s.mapId,
      mode: s.mode,
      killLimit: s.killLimit ?? null,
      captureLimit: s.captureLimit ?? null,
      pointLimit: s.pointLimit ?? null,
      timeLimitMs: s.timeLimitMs ?? null,
      botRank: s.creatorRank ?? 1,
      botsPerTeam: s.botsPerTeam,
      score: [m.state.score[0], m.state.score[1]],
      phase: m.state.phase,
      timeLeftMs: left,
      updatedAt: Date.now(),
      humans: m.playerCount,
      seats: m.slots.length,
      teams,
    };
    void this.setMetadata(meta);
  }

  private log(what: string, client: Client): void {
    console.log(`[${this.roomId}] ${client.sessionId} ${what} (${this.match.playerCount}/${this.match.slots.length} players)`);
  }

  /**
   * Every signed-in player still here learns their round reward at once (the
   * admin credits the same numbers when the round is posted); the room keeps
   * the new totals, so the next round shows the new rank and allows newly
   * free items.
   */
  private sendRewards(m: Match, r: MatchResult, rewards: readonly AccountReward[], now: number): void {
    const prog = m.world.config.progression;
    for (const client of this.clients) {
      const p = m.players.get(client.sessionId);
      const accountId = p?.stats.accountId ?? null;
      if (!p || accountId === null || !p.progress) continue;
      const base = rewards.find((x) => x.accountId === accountId) ?? { accountId, xp: 0, crystals: 0, boxCrystals: 0 };
      // first win of the day: the same rule the admin applies when the round is posted (it decides for real)
      const firstWin =
        (base.xp > 0 || base.crystals > 0) &&
        prog.firstWinMultiplier > 1 &&
        accountWon(r, accountId) &&
        firstWinAvailable(p.progress.lastWinBonusAt, now, prog.dayTimeZone);
      const rw = firstWin ? withFirstWin(prog, base) : base;
      // supply drop crystals: on top, never multiplied
      const next = { ...withReward(p.progress, { xp: rw.xp, crystals: rw.crystals + (base.boxCrystals ?? 0) }), lastWinBonusAt: firstWin ? now : (p.progress.lastWinBonusAt ?? null) };
      // rank rewards: paid by the admin in the same transaction as the round
      const ups = rankUps(prog, p.progress.xp, next.xp);
      for (const u of ups) next.crystals += u.crystals;
      m.setProgress(p.id, next);
      const msg: RewardMessage = {
        xp: rw.xp,
        crystals: rw.crystals,
        ...(base.boxCrystals ? { boxCrystals: base.boxCrystals } : {}),
        totalXp: next.xp,
        totalCrystals: next.crystals,
        firstWin,
        lastWinBonusAt: next.lastWinBonusAt,
        ...(ups.length ? { rankUps: ups } : {}),
      };
      client.send(NetMsg.Reward, msg);
    }
  }

  /** Results are over: same settings, new seed, everyone keeps garage and team (or the one picked on the results screen). */
  private restart(): void {
    const prev = this.match;
    this.match = prev.nextRound(newSeed());
    this.resultSent = false;
    this.sentStatsVersion = -1;
    for (const client of this.clients) {
      const p = this.match.players.get(client.sessionId);
      if (p) client.send(NetMsg.Welcome, this.match.welcome(p));
    }
    this.updateMetadata(true);
    console.log(`[${this.roomId}] new round, seed ${this.match.seed}`);
  }

  /** An exception must never stop the ticker (the battle would freeze silently). */
  private safeTick(): void {
    try {
      this.tick();
    } catch (err) {
      if (this.tickErrors++ < 5) console.error(`[${this.roomId}] tick failed`, err);
    }
  }

  /** Hot reload on a tick boundary: the match switches, then every client learns the tick it took effect. */
  private applyPendingConfig(): void {
    const c = this.pendingConfig;
    if (!c) return;
    this.pendingConfig = null;
    const tick = this.match.applyConfig(c.config, c.version);
    const msg: ConfigUpdateMessage = { version: c.version, tick, config: c.config };
    this.broadcast(NetMsg.Config, msg);
    console.log(`[${this.roomId}] balance v${c.version} in effect from tick ${tick}`);
  }

  /** This battle for the admin overview. */
  status(): BattleStatus {
    const m = this.match;
    const s = m.settings;
    const rows = m.scoreboard();
    const humans = [...m.players.values()].map((p) => {
      const row = rows.find((r) => r.tankId === p.tank.id);
      return {
        name: p.name,
        team: p.tank.team,
        hullId: p.tank.hullId,
        weaponId: p.tank.weaponId,
        kills: row?.kills ?? 0,
        deaths: row?.deaths ?? 0,
        connected: p.connected,
      };
    });
    return {
      roomId: this.roomId,
      settings: s,
      score: [m.state.score[0], m.state.score[1]],
      phase: m.state.phase,
      timeLeftMs: s.timeLimitMs === undefined ? null : Math.round(ticksLeft(m.state, s, m.world.tick) * STEP_MS),
      configVersion: m.configVersion,
      tickMsAvg: this.tickMsAvg,
      tickMsMax: Math.max(this.tickMsShownMax, this.tickMsWindowMax),
      snapshotBytes: this.snapshotBytes,
      bots: m.slots.length - humans.length,
      players: humans,
    };
  }

  private tick(): void {
    const t0 = performance.now();
    this.applyPendingConfig();
    let m = this.match;
    m.step();
    if (m.restartDue()) {
      this.restart();
      m = this.match;
    }
    if (m.result && !this.resultSent) {
      this.resultSent = true;
      this.broadcast(NetMsg.RoundEnd, m.result);
      const r = m.result;
      console.log(
        `[${this.roomId}] round over: ${r.winner < 0 ? 'draw' : `team ${r.winner} wins`} ${r.score[0]}:${r.score[1]} ` +
          `in ${(r.durationMs / 1000).toFixed(0)} s (config ${r.configVersion})`,
      );
      const rewards = roundRewards(m.world.config.progression, r);
      const endedAt = Date.now();
      this.sendRewards(m, r, rewards, endedAt);
      // Rounds nobody human played (an emptied battle running out) are not history.
      if (BattleRoom.reporter && r.participants.some((x) => !x.bot)) {
        void BattleRoom.reporter.report(toMatchRecord(`${this.roomId}:${r.seed}:${r.startTick}`, this.roomId, endedAt, r, rewards));
      }
    }
    if (m.snapshotDue()) {
      const events = m.takeEvents();
      for (const client of this.clients) {
        const p = m.players.get(client.sessionId);
        if (!p || !p.connected) continue;
        if (events) client.sendBytes(NetMsg.Events, events);
        const snap = m.snapshotFor(p);
        this.snapshotBytes = snap.byteLength;
        client.sendBytes(NetMsg.Snapshot, snap);
      }
    }
    if (m.statsVersion !== this.sentStatsVersion && t0 - this.lastBoardMs >= SCOREBOARD_MIN_MS) {
      this.sentStatsVersion = m.statsVersion;
      this.lastBoardMs = t0;
      this.broadcast(NetMsg.Scoreboard, { rows: m.scoreboard() });
    }
    this.metaTicks++;
    this.updateMetadata(false);

    const ms = performance.now() - t0;
    this.tickMsAvg += (ms - this.tickMsAvg) * (1 / 300);
    this.tickMsWindowMax = Math.max(this.tickMsWindowMax, ms);
    if (this.ticksSinceLog % 300 === 299) {
      this.tickMsShownMax = this.tickMsWindowMax;
      this.tickMsWindowMax = 0;
    }
    this.tickMsTotal += ms;
    this.tickMsMax = Math.max(this.tickMsMax, ms);
    if (++this.ticksSinceLog === 30 * 60) {
      const players = [...m.players.values()]
        .map((p) => `${p.id}: loss ${p.uploadLoss.toFixed(0)}% starved ${p.starvedTicks} dropped ${p.droppedInputs} rejected ${p.rejectedPackets}`)
        .join('; ');
      console.log(
        `[${this.roomId}] tick ${(this.tickMsTotal / this.ticksSinceLog).toFixed(3)} ms avg, ${this.tickMsMax.toFixed(2)} ms max, ` +
          `skipped ${this.ticker.skipped} · phase ${m.state.phase === MatchPhase.Playing ? 'playing' : 'results'} · ${players || 'no players'}`,
      );
      this.tickMsTotal = this.tickMsMax = this.ticksSinceLog = 0;
    }
  }
}

function protocolError(client: unknown): Error {
  return new Error(`Protocol mismatch: client ${String(client)}, server ${PROTOCOL_VERSION}. Reload the page.`);
}
