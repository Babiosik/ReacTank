import { Vector3 } from 'three';
import {
  cpCallout,
  cpFeedRow,
  MAPS,
  pointStatuses,
  shownSpawnChoice,
  spawnOptions,
  SPAWN_AUTO,
  stepSpawnChoice,
  type SpawnOption,
  ctfCallout,
  ctfFeedRow,
  FlagPhase,
  flagStatuses,
  flagStatusText,
  groundHeight,
  isVoidCell,
  createInput,
  dropAnnounceText,
  buffHudItems,
  type BuffHudItem,
  dropFloatKind,
  dropFloatText,
  endedBuffs,
  dropPickupText,
  EventType,
  helpOnStart,
  hitMarkerFor,
  lowHpVignette,
  isContinuous,
  KillFeed,
  MatchPhase,
  rankDef,
  rankIconSvg,
  pushKill,
  SCHEMES,
  TEAM_NAMES,
  type AllyBarsMode,
  type GameEvent,
  type TankState,
  type World,
  tankWeapon,
} from '@tanks/shared';
import type { Graphics } from '../app/Graphics';
import { account } from '../app/account';
import { audio } from '../audio/AudioEngine';
import { BattleAudio } from '../audio/BattleAudio';
import { settings } from '../app/settings';
import type { Loadout } from '../app/storage';
import { BotDebugView } from '../render/BotDebugView';
import { CameraRig } from '../render/CameraRig';
import { FreeCamera } from '../render/FreeCamera';
import type { GarageModalProps } from '../lobby/mount';
import type { GaragePreview } from '../render/GaragePreview';
import { Overhead } from '../render/Overhead';
import { WorldView } from '../render/WorldView';
import { formatClock, Hud } from '../ui/Hud';
import { KillFeedView } from '../ui/KillFeedView';
import { SpawnPicker } from '../ui/SpawnPicker';
import { FixedLoop } from './FixedLoop';
import type { GameMode } from './GameMode';
import { Keyboard } from './Keyboard';

/** First rank only: the controls hint shows this long at battle / round start (F1 toggles it for everyone). */
const HELP_START_MS = 10000;
/** Names over tanks follow the roster at this rate (the atlas redraws only on a change). */
const ROSTER_MS = 1000;
/** After a lost connection, back to the lobby after this long. */
const LOST_EXIT_MS = 3000;

export interface SessionHooks {
  /** Leave to the lobby (with a message to show there, if any). */
  onExit: (message?: string) => void;
  /** Mounts the garage UI into `host`; returns the unmount function. */
  mountGarage: (host: HTMLElement, props: GarageModalProps) => () => void;
  /** Mounts the settings panel into `host`; returns the unmount function. */
  mountSettings: (host: HTMLElement, onClose: () => void) => () => void;
}

const idle = createInput();

export interface SessionOptions {
  /** Map editor 3D preview (stage 13b): a fly camera instead of the chase camera, no tank HUD. */
  freeCamera?: boolean;
}

/**
 * One battle on screen: the world view, camera, HUD, keyboard and the fixed
 * loop around a GameMode. A new round swaps the world, so the view is rebuilt;
 * dispose() tears everything down (back to the lobby) and leaves the
 * renderer, materials and effects to the next battle.
 */
export class BattleSession {
  private world: World;
  private player: TankState;
  private view: WorldView;
  private overhead!: Overhead;
  private readonly feed = new KillFeed();
  private readonly feedView: KillFeedView;
  private allyBars: AllyBarsMode = 'always';
  private enemyNames = true;
  private chatSound = true;
  private vignetteOn = true;
  private unmountSettings: (() => void) | null = null;
  private readonly unsubSettings: () => void;
  private wasAlive = false;
  /** Control points respawn place picker (stage 16b): the player's pick (SPAWN_AUTO = none), when the tank died. */
  private readonly picker: SpawnPicker;
  private spawnPick = SPAWN_AUTO;
  private spawnOpts: SpawnOption[] = [];
  private diedAt = 0;
  private lastRoster = 0;
  private readonly botDebug: BotDebugView;
  private readonly rig: CameraRig;
  private readonly keyboard: Keyboard;
  private readonly hud: Hud;
  private readonly loop: FixedLoop;
  private loadout: Loadout;
  private unmountGarage: (() => void) | null = null;
  private lastSlow = 0;
  private boardOpen = false;
  private disposed = false;
  private readonly sound = new BattleAudio(audio);
  private jingled = false;
  private readonly status = { fill: 0, mode: 'reload' as 'reload' | 'energy' | 'charge' | 'overheated' };
  private readonly free: FreeCamera | null;
  private readonly groundAt = (x: number, y: number) => groundHeight(this.world.map, x, y);

  constructor(
    private readonly gfx: Graphics,
    private readonly root: HTMLElement,
    private readonly mode: GameMode,
    private readonly preview: GaragePreview,
    private readonly hooks: SessionHooks,
    loadout: Loadout,
    opts: SessionOptions = {},
  ) {
    this.world = mode.world;
    this.player = mode.player;
    this.loadout = loadout;
    const ctx = gfx.ctx;
    this.view = this.createView();
    this.botDebug = new BotDebugView(gfx.factory);
    ctx.scene.add(this.botDebug.lines);
    this.rig = new CameraRig(ctx.camera);
    const m = this.world.map;
    this.free = opts.freeCamera ? new FreeCamera(ctx.camera, ctx.renderer.domElement, m.width * m.cellSize, m.height * m.cellSize) : null;
    root.classList.toggle('free-cam', !!this.free);
    root.classList.toggle('test-drive', !!mode.banner());
    this.keyboard = new Keyboard(ctx.renderer.domElement);
    this.keyboard.onUnlocked = () => this.setMenu(true);

    this.hud = new Hud(root, {
      onResume: () => {
        this.setMenu(false);
        this.keyboard.capture(); // the click is the user gesture pointer lock needs
      },
      onGarage: () => this.openGarage(),
      onSettings: () => this.openSettings(),
      onExit: () => this.hooks.onExit(),
    });
    this.hud.onTeamSwitch = (team) => this.mode.requestTeam(team);
    this.picker = new SpawnPicker(root.querySelector<HTMLElement>('.hud') ?? root);
    this.picker.onPick = (choice) => this.pickSpawn(choice);
    this.picker.setMap(MAPS[mode.settings.mapId], mode.world.config.hulls);
    this.applySettings();
    this.unsubSettings = settings.subscribe(() => this.applySettings());
    this.feedView = new KillFeedView(root.querySelector<HTMLElement>('.hud:last-of-type') ?? root, this.feed, (rank) => {
      const d = rankDef(this.world.config.progression, rank);
      return d ? rankIconSvg(d, 14) : '';
    });
    gfx.onBusy = (b) => this.hud.setBusy(b);
    gfx.onPresetApplied = () => {
      this.view.setBlobsVisible(gfx.blobShadows);
      this.view.setDropGlow(gfx.glow);
    };
    this.startHelp();

    // Online this runs when the events are played back (interpolation delay), like the effects.
    mode.onEvents = (w) => {
      this.view.handleEvents(w);
      this.sound.handleEvents(w, this.player.id);
      for (let i = 0; i < w.eventCount; i++) {
        const e = w.events[i]!;
        this.feel(e);
        if (e.type === EventType.DropAnnounce || e.type === EventType.DropPickup) {
          this.onDrop(w, e);
          continue;
        }
        if (e.type >= EventType.FlagTake && e.type <= EventType.FlagCapture) {
          this.onFlag(w, e);
          continue;
        }
        if (e.type === EventType.PointNeutralize || e.type === EventType.PointCapture) {
          this.onPoint(w, e);
          continue;
        }
        if (e.type !== EventType.Kill) continue;
        const callout = pushKill(this.feed, w, e, this.nameOf, this.player.id, performance.now(), this.rankOf);
        // Own streaks get the big callout (the sound is in BattleAudio); others only the feed tag.
        if (callout && e.sourceId === this.player.id) this.hud.showStreak(callout);
      }
    };
    mode.onQuickChat = (m) => this.showQuickChat(m.tankId, m.phrase);
    mode.onNewRound = () => this.newRound();
    mode.onLost = (msg) => {
      this.hud.setBanner(`${msg}. Повернення в лобі…`);
      setTimeout(() => this.hooks.onExit(msg), LOST_EXIT_MS);
    };

    this.loop = new FixedLoop(
      () => this.step(),
      (alpha, dt, now) => this.frame(alpha, dt, now),
    );
    this.loop.start();
    // Handy for debugging from the console.
    Object.assign(window, { __game: { mode, session: this, ctx } });
  }

  private createView(): WorldView {
    const v = new WorldView(this.world, this.gfx.factory, this.gfx.effects, this.player.id);
    if (this.mode.online) v.localMuzzleOf = this.sound.localMuzzleOf = this.player.id;
    v.setBlobsVisible(this.gfx.blobShadows);
    v.setDropGlow(this.gfx.glow);
    this.gfx.ctx.scene.add(v.root);
    this.overhead = new Overhead(this.world, this.gfx.factory, this.gfx.textures, v, v.root);
    const rows = this.mode.scoreboard();
    this.overhead.setRoster(rows, this.world.config);
    v.setPaints(rows);
    return v;
  }

  /** Interface / controls part of the settings (graphics and sound apply themselves). */
  private applySettings(): void {
    const s = settings.current;
    this.rig.shake.enabled = s.ui.shake;
    this.allyBars = s.ui.allyBars;
    this.enemyNames = s.ui.enemyNames;
    this.vignetteOn = s.ui.vignette;
    this.chatSound = s.audio.quickChatSound;
    const scheme = SCHEMES[s.controls.scheme];
    this.keyboard.setScheme(scheme, s.controls.mouseSensitivity);
    this.hud.setScheme(scheme);
    this.hud.setStatsVisible(s.graphics.showFps);
  }

  private readonly proj = new Vector3();
  /** Own buff icons (reused) and the last seen buff timers (the «buff over» sound). */
  private readonly buffItems: BuffHudItem[] = [];
  private readonly buffPrev = [0, 0, 0];

  /** Hit / kill markers for my confirmed hits; camera shake from blasts nearby and hits on me. */
  private feel(e: Readonly<GameEvent>): void {
    const me = this.player;
    const kind = hitMarkerFor(e, me.id);
    if (kind) {
      const p = this.proj.set(e.x, e.z + (e.type === EventType.Kill ? 1 : 0), e.y).project(this.gfx.ctx.camera);
      let x = (p.x + 1) / 2;
      let y = (1 - p.y) / 2;
      if (p.z > 1 || x < 0 || x > 1 || y < 0 || y > 1) {
        x = 0.5;
        y = 0.45;
      }
      this.hud.showHitMarker(kind, x, y);
    }
    const shake = this.rig.shake;
    if (e.type === EventType.Hit && e.tankId === me.id) shake.hitMe(e.value, me.maxHp);
    else if (e.type === EventType.Kill || (e.type === EventType.Explode && e.value > 0)) {
      shake.explosion(Math.hypot(e.x - me.x, e.y - me.y), e.type === EventType.Kill ? 3 : e.value);
    }
  }

  /** Supply drops: «Скоро впаде скарб!» callout + feed row, «X підібрав скарб (+100)», «+1» over the own tank. */
  private onDrop(w: World, e: Readonly<GameEvent>): void {
    const now = performance.now();
    if (e.type === EventType.DropAnnounce) {
      const text = dropAnnounceText(w.config, e);
      if (!text) return;
      this.hud.showStreak(text);
      this.feed.pushChat(now, '', -1, text, false);
      return;
    }
    const text = dropPickupText(w.config, e);
    if (text) {
      const team = w.tanks.find((t) => t.id === e.tankId)?.team ?? -1;
      this.feed.pushChat(now, this.nameOf(e.tankId), team, text, e.tankId === this.player.id);
    }
    const float = dropFloatText(e, this.player.id, w.config);
    if (float) {
      const me = this.player;
      const p = this.proj.set(me.x, me.z + 2.6, me.y).project(this.gfx.ctx.camera);
      this.hud.showFloat(float, (p.x + 1) / 2, (1 - p.y) / 2, dropFloatKind(w.config, e));
    }
  }

  /** Capture the flag: «X вкрав синій прапор» feed rows (by the actor's team color), callouts for the viewer's team. */
  private onFlag(w: World, e: Readonly<GameEvent>): void {
    const now = performance.now();
    const row = ctfFeedRow(e);
    if (row) {
      let team = -1;
      for (const t of w.tanks) if (t.id === row.tankId) team = t.team;
      this.feed.pushChat(now, row.tankId >= 0 ? this.nameOf(row.tankId) : '', team, row.text, row.tankId === this.player.id);
    }
    const callout = ctfCallout(e, this.player.team, this.player.id);
    if (callout) this.hud.showStreak(callout);
  }

  /** Control points: «Сині захопили точку B» / «Точку C нейтралізовано» (team colored system rows), callouts for the viewer's team. */
  private onPoint(w: World, e: Readonly<GameEvent>): void {
    const letters = w.points.points.map((p) => p.letter);
    const row = cpFeedRow(e, letters);
    if (row) this.feed.pushChat(performance.now(), '', row.team, row.text, false);
    const callout = cpCallout(e, this.player.team, letters);
    if (callout) this.hud.showStreak(callout);
  }

  /** Control points: the player picked a respawn place (the server checks it at the respawn). */
  private pickSpawn(choice: number): void {
    this.spawnPick = choice;
    this.mode.spawnChoice(choice);
    this.updatePicker(performance.now());
  }

  /** The picker while the own tank is dead in a control points round (UI rate and on picks). */
  private updatePicker(now: number): void {
    const me = this.player;
    const on = this.world.points.on && !me.alive && this.mode.phase === MatchPhase.Playing && !this.free;
    if (!on) {
      this.picker.update(false, this.spawnOpts, SPAWN_AUTO, me.team, 0);
      return;
    }
    this.spawnOpts = spawnOptions(this.world, me.team);
    const shown = shownSpawnChoice(this.spawnOpts, this.spawnPick, me.x, me.y);
    const cfg = this.world.config;
    const left = Math.max(0, Math.ceil((this.diedAt + cfg.respawnMs + cfg.cp.respawnExtraMs - now) / 1000));
    this.picker.update(true, this.spawnOpts, shown, me.team, left);
  }

  /** Arrows at the screen edge toward points being taken (off screen). Per frame, allocation-free. */
  private pointArrows(): void {
    const pts = this.world.points.points;
    const on = this.world.points.on;
    for (let k = 0; k < pts.length; k++) {
      const p = pts[k]!;
      const a = p.inside[0] > 0;
      const b = p.inside[1] > 0;
      const team = a === b ? -1 : a ? 0 : 1;
      const done = team >= 0 && p.owner === team && Math.abs(p.progress) >= 1;
      if (!on || team < 0 || done) {
        this.hud.setPointArrow(k, false);
        continue;
      }
      const s = this.proj.set(p.x, p.z + 2, p.y).project(this.gfx.ctx.camera);
      const behind = s.z > 1;
      let sx = behind ? -s.x : s.x;
      let sy = behind ? -s.y : s.y;
      if (!behind && Math.abs(sx) <= 0.95 && Math.abs(sy) <= 0.92) {
        this.hud.setPointArrow(k, false);
        continue;
      }
      const kk = 0.9 / Math.max(Math.abs(sx), Math.abs(sy) / 0.85, 1e-6);
      sx *= kk;
      sy *= kk;
      this.hud.setPointArrow(k, true, team, (sx + 1) / 2, (1 - sy) / 2, Math.atan2(-sy, sx));
    }
  }

  /**
   * Arrows at the screen edge toward flags off screen (carried by someone
   * else, or lying on the ground). Per frame, allocation-free.
   */
  private flagArrows(): void {
    const fs = this.world.flags;
    for (let t = 0; t < 2; t++) {
      const f = fs.flags[t]!;
      let show = fs.on && (f.phase === FlagPhase.Dropped || (f.phase === FlagPhase.Carried && f.carrierId !== this.player.id));
      let x = f.x;
      let y = f.z + 2;
      let z = f.y;
      if (show && f.phase === FlagPhase.Carried) {
        const p = this.view.tankAnchor(f.carrierId);
        if (p) {
          x = p.x;
          y = p.y + 2;
          z = p.z;
        } else show = false;
      }
      if (!show) {
        this.hud.setFlagArrow(t, false);
        continue;
      }
      const p = this.proj.set(x, y, z).project(this.gfx.ctx.camera);
      const behind = p.z > 1;
      let sx = behind ? -p.x : p.x;
      let sy = behind ? -p.y : p.y;
      if (!behind && Math.abs(sx) <= 0.95 && Math.abs(sy) <= 0.92) {
        this.hud.setFlagArrow(t, false);
        continue;
      }
      // onto the edge of a box inset from the screen border, pointing outward
      const k = 0.9 / Math.max(Math.abs(sx), Math.abs(sy) / 0.85, 1e-6);
      sx *= k;
      sy *= k;
      this.hud.setFlagArrow(t, true, (sx + 1) / 2, (1 - sy) / 2, Math.atan2(-sy, sx));
    }
  }

  /** A team phrase: bubble over the author, a feed row, the sound (unless turned off). */
  private showQuickChat(tankId: number, phrase: number): void {
    const text = this.world.config.quickChat.phrases[phrase]?.text;
    if (!text) return;
    this.overhead.showBubble(tankId, phrase);
    const team = this.world.tanks.find((t) => t.id === tankId)?.team ?? -1;
    this.feed.pushChat(performance.now(), this.nameOf(tankId), team, text, tankId === this.player.id);
    if (this.chatSound) this.sound.quickChat();
  }

  private readonly nameOf = (id: number): string => this.overhead.nameOf(id) || `#${id}`;
  private readonly rankOf = (id: number): number => this.overhead.rankOf(id);

  private newRound(): void {
    this.overhead.dispose();
    this.view.dispose();
    this.feed.clear();
    this.gfx.effects.clear();
    this.world = this.mode.world;
    this.player = this.mode.player;
    this.view = this.createView();
    this.rig.snap();
    this.wasAlive = false;
    this.spawnPick = SPAWN_AUTO;
    this.picker.setMap(MAPS[this.mode.settings.mapId], this.world.config.hulls);
    this.startHelp();
  }

  /** Rank 1 (and guests): the hint opens by itself for a while; others press F1. */
  private startHelp(): void {
    if (helpOnStart(this.world.config.progression, account.ownership().xp)) this.hud.showHelp(HELP_START_MS);
  }

  private get blocked(): boolean {
    return this.hud.menuOpen || this.unmountGarage !== null || this.unmountSettings !== null || this.mode.phase !== MatchPhase.Playing;
  }

  /** Menus free the mouse and drop held keys; the tank gets idle input meanwhile (the battle goes on). */
  private syncCapture(): void {
    const k = this.keyboard;
    k.captureAllowed = !this.blocked;
    if (this.blocked) {
      k.uncapture();
      k.release();
    }
  }

  private setMenu(open: boolean): void {
    this.hud.setMenu(open);
    this.syncCapture();
  }

  private openSettings(): void {
    if (this.unmountSettings) return;
    this.hud.setMenu(false);
    this.hud.setSettingsOpen(true);
    this.unmountSettings = this.hooks.mountSettings(this.hud.settingsHost, () => this.closeSettings());
    this.syncCapture();
  }

  /** Back to the Esc menu. */
  private closeSettings(): void {
    if (!this.unmountSettings) return;
    this.unmountSettings();
    this.unmountSettings = null;
    this.hud.setSettingsOpen(false);
    this.setMenu(true);
  }

  private changeLoadout(l: Loadout): void {
    this.loadout = l;
    account.save({ garage: l });
    this.mode.setLoadout(l.hullId, l.weaponId, l.paintId);
  }

  private openGarage(): void {
    this.setMenu(false);
    if (this.unmountGarage) return;
    this.hud.setGarageOpen(true);
    this.preview.setExternal(true);
    this.unmountGarage = this.hooks.mountGarage(this.hud.garageHost, {
      config: this.world.config,
      preview: this.preview,
      loadout: this.loadout,
      progress: account.ownership(),
      onChange: (l) => this.changeLoadout(l),
      onClose: () => this.closeGarage(),
      note: 'Нова збірка застосується після наступного респавну.',
    });
    this.syncCapture();
  }

  private closeGarage(): void {
    if (!this.unmountGarage) return;
    this.unmountGarage();
    this.unmountGarage = null;
    this.preview.setExternal(false);
    this.hud.setGarageOpen(false);
    this.syncCapture();
  }

  private step(): void {
    const kb = this.keyboard;
    if (kb.takeEscape()) {
      if (this.unmountSettings) this.closeSettings();
      else if (this.unmountGarage) this.closeGarage();
      else this.setMenu(!this.hud.menuOpen);
    }
    // Round phase changes (results screen) also gate the mouse.
    if (kb.captureAllowed === this.blocked) this.syncCapture();
    // Mouse aim starts from where the turret points after a respawn / new round.
    const me = this.player;
    if (me.alive && !this.wasAlive) {
      kb.resetAim(me.turretAngle);
      // a pick holds for one respawn (the server forgets it too)
      this.spawnPick = SPAWN_AUTO;
    }
    if (!me.alive && this.wasAlive) this.diedAt = performance.now();
    this.wasAlive = me.alive;
    const step = kb.takeSpawnStep();
    if (step && this.world.points.on && !me.alive && this.spawnOpts.length) {
      this.pickSpawn(stepSpawnChoice(this.spawnOpts, shownSpawnChoice(this.spawnOpts, this.spawnPick, me.x, me.y), step));
    }
    if (kb.takeDebugToggle()) {
      this.botDebug.visible = !this.botDebug.visible;
      this.hud.setDebugVisible(this.botDebug.visible);
    }
    if (kb.takeHelpToggle()) this.hud.toggleHelp();
    const phrases = this.world.config.quickChat.phrases;
    kb.setPhraseCount(phrases.length);
    const said = kb.takeQuickChat();
    if (said >= 0 && said < phrases.length && !this.blocked) this.mode.quickChat(said);
    this.hud.setQuickPhrases(phrases);
    this.mode.step(this.blocked || this.free ? idle : kb.sample(me));
  }

  /** Own tank dropping into a hole / the void (or lying below the map after such a fall): the camera stays at the edge. */
  private falling(t: TankState, z: number): boolean {
    const map = this.world.map;
    const cx = Math.floor(t.x / map.cellSize);
    const cy = Math.floor(t.y / map.cellSize);
    const inside = cx >= 0 && cy >= 0 && cx < map.width && cy < map.height;
    const floor = inside ? map.floor[cy * map.width + cx]! : 0;
    return !t.grounded && isVoidCell(map, cx, cy) && z < floor - 0.5;
  }

  private frame(alpha: number, dt: number, now: number): void {
    if (this.disposed) return;
    const { mode, gfx, view, player } = this;
    const ctx = gfx.ctx;
    const a = mode.frame(alpha, dt, now);
    view.sync(this.world, a, dt);
    if (mode.bots) this.botDebug.update(mode.bots, a);
    let pose = view.tankPose(player, a);
    const free = this.free;
    if (free) {
      free.update(dt, this.groundAt);
      pose = { ...pose, x: free.x, y: free.z, z: free.y, aim: free.yaw };
    } else this.rig.update(dt, pose.x, pose.y, pose.z, pose.aim, this.falling(player, pose.y));
    this.sound.update(this.world, player, pose.x, pose.z, free ? free.yaw : this.rig.heading);
    // Round-end jingle once per results screen (online the result may arrive a moment after the phase).
    if (mode.phase !== MatchPhase.Results) this.jingled = false;
    else if (!this.jingled && mode.result) {
      this.jingled = true;
      this.sound.roundEnd(mode.result.winner, player.team);
    }
    this.overhead.update(this.world, player, ctx.camera, this.allyBars, pose.x, pose.z, dt, this.enemyNames);
    this.flagArrows();
    this.pointArrows();
    this.feedView.update(now);
    if (now - this.lastRoster > ROSTER_MS) {
      this.lastRoster = now;
      const rows = mode.scoreboard();
      this.overhead.setRoster(rows, this.world.config);
      this.view.setPaints(rows);
    }
    ctx.setFocus(pose.x, pose.z);
    gfx.effects.update(dt);
    ctx.render(dt);
    if (this.unmountGarage) this.preview.render(dt);

    gfx.auto.sample(now, dt * 1000);
    const info = ctx.renderer.info.render;
    const res = ctx.renderResolution();
    this.hud.update(
      now,
      {
        fps: gfx.auto.fps,
        frameMs: gfx.auto.frameMs,
        calls: info.calls,
        triangles: info.triangles,
        width: res.x,
        height: res.y,
        scale: ctx.renderScale,
        level: gfx.level,
        auto: gfx.auto.enabled,
      },
      player.hp / player.maxHp,
      this.weaponStatus(player),
      this.statusText(player),
    );
    const nBuffs = buffHudItems(this.world.config, player, this.buffItems);
    this.hud.setBuffs(this.buffItems, nBuffs);
    if (endedBuffs(this.buffPrev, player)) this.sound.buffEnd();
    this.hud.setVignette(this.vignetteOn ? lowHpVignette(player.hp / player.maxHp, player.alive) : 0);
    this.hud.updateDebug(now, () => this.botDebugText());
    this.hud.setBanner(mode.banner());

    const tab = this.keyboard.tabHeld && !this.hud.menuOpen;
    if (tab !== this.boardOpen || (tab && now - this.lastSlow > 250)) {
      this.boardOpen = tab;
      this.hud.setScoreboard(tab ? mode.scoreboard() : null, player.id, this.world.config);
    }
    if (now - this.lastSlow > 250) {
      this.lastSlow = now;
      this.hud.setNet(mode.netStatus(now));
      this.hud.setScore(mode.score, player.team, this.goalText(), mode.scoreboard().find((r) => r.tankId === player.id)?.score ?? null);
      this.hud.setFlags(
        flagStatuses(this.world.flags).map((s) => ({ team: s.team, text: flagStatusText(s, this.nameOf), alert: s.team === player.team && s.state !== 'base' })),
      );
      this.hud.setPoints(pointStatuses(this.world.points));
      this.updatePicker(now);
      this.hud.setResults(
        mode.phase === MatchPhase.Results ? mode.result : null,
        mode.resultsLeftMs(),
        { tankId: player.id, team: player.team, nextTeam: mode.nextTeam() },
        this.world.config,
      );
      if (mode.phase === MatchPhase.Results) this.hud.setReward(mode.reward, this.world.config);
    }
  }

  private goalText(): string {
    const s = this.mode.settings;
    const parts: string[] = [];
    const left = this.mode.timeLeftMs();
    if (left !== null) parts.push(formatClock(left));
    if (s.killLimit !== undefined) parts.push(`до ${s.killLimit}`);
    if (s.captureLimit !== undefined) parts.push(`до ${s.captureLimit} захоплень`);
    if (s.pointLimit !== undefined) parts.push(`до ${s.pointLimit} очок`);
    return parts.join(' · ');
  }

  private weaponStatus(t: TankState) {
    const w = tankWeapon(this.world, t);
    const status = this.status;
    if (isContinuous(w)) {
      status.fill = t.energy / (w.energyMax ?? 100);
      status.mode = t.overheated ? 'overheated' : 'energy';
    } else if (t.chargeMs > 0) {
      status.fill = 1 - t.chargeMs / (w.chargeMs ?? 1);
      status.mode = 'charge';
    } else {
      status.fill = w.reloadMs > 0 ? 1 - Math.max(0, t.reloadMs) / w.reloadMs : 1;
      status.mode = 'reload';
    }
    return status;
  }

  private statusText(t: TankState): string {
    const cfg = this.world.config;
    const pending = this.loadout.hullId !== t.hullId || this.loadout.weaponId !== t.weaponId;
    return (
      `${TEAM_NAMES[t.team]} · ${cfg.hulls[t.hullId]!.name} · ${cfg.weapons[t.weaponId]!.name}` +
      (t.alive ? '' : ' · знищено') +
      (t.burnDps > 0 ? ' · горить' : '') +
      (t.slowMs > 0 ? ' · сповільнено' : '') +
      (pending ? `  →  після респавну: ${cfg.hulls[this.loadout.hullId]!.name} · ${cfg.weapons[this.loadout.weaponId]!.name}` : '')
    );
  }

  private botDebugText(): string {
    const { mode, world } = this;
    const skill = mode.settings.botSkillRank;
    let s = `seed ${mode.seed} · боти навколо звання ${mode.settings.creatorRank ?? 1}${skill ? ` · навички як на званні ${skill}` : ''}\n`;
    if (!mode.bots) return s + 'онлайн: боти думають на сервері, оверлей лише офлайн';
    for (const b of mode.bots.bots) {
      const t = b.tank;
      const w = world.config.weapons[t.weaponId]!.name;
      const who = b.aimAt ?? b.target;
      s +=
        `#${t.id} ${t.team === this.player.team ? 'союзник' : 'ворог'} ${w}/${t.hullId} ` +
        `${t.alive ? `${Math.round((t.hp / t.maxHp) * 100)}%` : 'знищено'} ` +
        `зв.${b.profile.rank} агр.${b.profile.aggression.toFixed(2)} ${b.state}${who ? ` → #${who.id}` : ''}` +
        (b.target ? (b.targetVisible ? ` бачить ${b.visibleMs} мс${b.reactionLeftMs > 0 ? ` (реакція ще ${b.reactionLeftMs} мс)` : ''}` : ' не бачить') : '') +
        (b.prefiring ? ' префаєр' : '') +
        (b.tactic ? ` [${b.tactic}]` : '') +
        (b.dodgeMs > 0 ? ' [dodge]' : '') +
        `${b.backupMs > 0 ? ' (застряг)' : ''}\n`;
    }
    return s;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.loop.stop();
    this.sound.dispose();
    this.unsubSettings();
    this.unmountSettings?.();
    this.unmountSettings = null;
    this.closeGarage();
    this.mode.dispose();
    this.keyboard.dispose();
    this.free?.dispose();
    this.root.classList.remove('free-cam', 'test-drive');
    this.feedView.dispose();
    this.picker.dispose();
    this.hud.dispose();
    this.overhead.dispose();
    this.view.dispose();
    this.botDebug.lines.removeFromParent();
    this.gfx.factory.unbind(this.botDebug.lines);
    this.botDebug.lines.geometry.dispose();
    this.gfx.effects.clear();
    this.gfx.onBusy = () => {};
    this.gfx.onPresetApplied = () => {};
    Object.assign(window, { __game: undefined });
  }
}
