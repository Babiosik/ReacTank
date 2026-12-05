import { Vector3 } from 'three';
import {
  createInput,
  EventType,
  hitMarkerFor,
  lowHpVignette,
  isContinuous,
  KillFeed,
  MatchPhase,
  PLAYABLE_HULLS,
  pushKill,
  SCHEMES,
  TEAM_NAMES,
  type AllyBarsMode,
  type GameEvent,
  type TankState,
  type World,
} from '@tanks/shared';
import type { Graphics } from '../app/Graphics';
import { account } from '../app/account';
import { audio } from '../audio/AudioEngine';
import { BattleAudio } from '../audio/BattleAudio';
import { settings } from '../app/settings';
import type { Loadout } from '../app/storage';
import { BotDebugView } from '../render/BotDebugView';
import { CameraRig } from '../render/CameraRig';
import type { GarageModalProps } from '../lobby/mount';
import type { GaragePreview } from '../render/GaragePreview';
import { Overhead } from '../render/Overhead';
import { WorldView } from '../render/WorldView';
import { formatClock, Hud } from '../ui/Hud';
import { KillFeedView } from '../ui/KillFeedView';
import { FixedLoop } from './FixedLoop';
import type { GameMode } from './GameMode';
import { Keyboard } from './Keyboard';

/** The controls hint shows this long at battle start (F1 brings it back). */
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
  private vignetteOn = true;
  private unmountSettings: (() => void) | null = null;
  private readonly unsubSettings: () => void;
  private wasAlive = false;
  private lastRoster = 0;
  private readonly botDebug: BotDebugView;
  private readonly rig: CameraRig;
  private readonly keyboard: Keyboard;
  private readonly hud: Hud;
  private readonly loop: FixedLoop;
  private readonly weaponIds: string[];
  private readonly hullIds: readonly string[] = PLAYABLE_HULLS;
  private loadout: Loadout;
  private unmountGarage: (() => void) | null = null;
  private lastSlow = 0;
  private boardOpen = false;
  private disposed = false;
  private readonly sound = new BattleAudio(audio);
  private jingled = false;
  private readonly status = { fill: 0, mode: 'reload' as 'reload' | 'energy' | 'charge' | 'overheated' };

  constructor(
    private readonly gfx: Graphics,
    root: HTMLElement,
    private readonly mode: GameMode,
    private readonly preview: GaragePreview,
    private readonly hooks: SessionHooks,
    loadout: Loadout,
  ) {
    this.world = mode.world;
    this.player = mode.player;
    this.loadout = loadout;
    this.weaponIds = Object.keys(this.world.config.weapons);
    const ctx = gfx.ctx;
    this.view = this.createView();
    this.botDebug = new BotDebugView(gfx.factory);
    ctx.scene.add(this.botDebug.lines);
    this.rig = new CameraRig(ctx.camera);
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
    this.applySettings();
    this.unsubSettings = settings.subscribe(() => this.applySettings());
    this.feedView = new KillFeedView(root.querySelector<HTMLElement>('.hud:last-of-type') ?? root, this.feed);
    gfx.onBusy = (b) => this.hud.setBusy(b);
    gfx.onPresetApplied = () => this.view.setBlobsVisible(gfx.blobShadows);
    this.hud.showHelp(HELP_START_MS);

    // Online this runs when the events are played back (interpolation delay), like the effects.
    mode.onEvents = (w) => {
      this.view.handleEvents(w);
      this.sound.handleEvents(w, this.player.id);
      for (let i = 0; i < w.eventCount; i++) {
        const e = w.events[i]!;
        this.feel(e);
        if (e.type === EventType.Kill) pushKill(this.feed, w, e, this.nameOf, this.player.id, this.player.team, performance.now());
      }
    };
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
    this.gfx.ctx.scene.add(v.root);
    this.overhead = new Overhead(this.world, this.gfx.factory, this.gfx.textures, v, v.root);
    this.overhead.setRoster(this.mode.scoreboard());
    return v;
  }

  /** Interface / controls part of the settings (graphics and sound apply themselves). */
  private applySettings(): void {
    const s = settings.current;
    this.rig.shake.enabled = s.ui.shake;
    this.allyBars = s.ui.allyBars;
    this.enemyNames = s.ui.enemyNames;
    this.vignetteOn = s.ui.vignette;
    const scheme = SCHEMES[s.controls.scheme];
    this.keyboard.setScheme(scheme, s.controls.mouseSensitivity);
    this.hud.setScheme(scheme);
    this.hud.setStatsVisible(s.graphics.showFps);
  }

  private readonly proj = new Vector3();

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

  private readonly nameOf = (id: number): string => this.overhead.nameOf(id) || `#${id}`;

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
    this.hud.showHelp(HELP_START_MS);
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
    this.mode.setLoadout(l.hullId, l.weaponId);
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
    if (me.alive && !this.wasAlive) kb.resetAim(me.turretAngle);
    this.wasAlive = me.alive;
    const req = kb.takeLoadout();
    if (req && !this.blocked) {
      let { hullId, weaponId } = this.loadout;
      if (req.weaponIndex >= 0 && req.weaponIndex < this.weaponIds.length) weaponId = this.weaponIds[req.weaponIndex]!;
      if (req.hullSteps) hullId = this.hullIds[(this.hullIds.indexOf(hullId) + req.hullSteps) % this.hullIds.length]!;
      this.changeLoadout({ hullId, weaponId });
    }
    if (kb.takeDebugToggle()) {
      this.botDebug.visible = !this.botDebug.visible;
      this.hud.setDebugVisible(this.botDebug.visible);
    }
    if (kb.takeHelpToggle()) this.hud.toggleHelp();
    this.mode.step(this.blocked ? idle : kb.sample(me));
  }

  private frame(alpha: number, dt: number, now: number): void {
    if (this.disposed) return;
    const { mode, gfx, view, player } = this;
    const ctx = gfx.ctx;
    const a = mode.frame(alpha, dt, now);
    view.sync(this.world, a, dt);
    if (mode.bots) this.botDebug.update(mode.bots, a);
    const pose = view.tankPose(player, a);
    this.rig.update(dt, pose.x, pose.y, pose.z, pose.aim);
    this.sound.update(this.world, player, pose.x, pose.z, this.rig.heading);
    // Round-end jingle once per results screen (online the result may arrive a moment after the phase).
    if (mode.phase !== MatchPhase.Results) this.jingled = false;
    else if (!this.jingled && mode.result) {
      this.jingled = true;
      this.sound.roundEnd(mode.result.winner, player.team);
    }
    this.overhead.update(this.world, player, ctx.camera, this.allyBars, pose.x, pose.z, dt, this.enemyNames);
    this.feedView.update(now);
    if (now - this.lastRoster > ROSTER_MS) {
      this.lastRoster = now;
      this.overhead.setRoster(mode.scoreboard());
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
      this.hud.setResults(
        mode.phase === MatchPhase.Results ? mode.result : null,
        mode.resultsLeftMs(),
        { tankId: player.id, team: player.team },
        this.world.config,
      );
    }
  }

  private goalText(): string {
    const s = this.mode.settings;
    const parts: string[] = [];
    const left = this.mode.timeLeftMs();
    if (left !== null) parts.push(formatClock(left));
    if (s.killLimit !== undefined) parts.push(`до ${s.killLimit}`);
    return parts.join(' · ');
  }

  private weaponStatus(t: TankState) {
    const w = this.world.config.weapons[t.weaponId]!;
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
    let s = `seed ${mode.seed} · боти: ${world.config.botProfiles[mode.settings.botDifficulty]!.name}\n`;
    if (!mode.bots) return s + 'онлайн: боти думають на сервері, оверлей лише офлайн';
    for (const b of mode.bots.bots) {
      const t = b.tank;
      const w = world.config.weapons[t.weaponId]!.name;
      const who = b.aimAt ?? b.target;
      s +=
        `#${t.id} ${t.team === this.player.team ? 'союзник' : 'ворог'} ${w}/${t.hullId} ` +
        `${t.alive ? `${Math.round((t.hp / t.maxHp) * 100)}%` : 'знищено'} ` +
        `${b.state}${who ? ` → #${who.id}` : ''}` +
        (b.target ? (b.targetVisible ? ` бачить ${b.visibleMs} мс${b.reactionLeftMs > 0 ? ` (реакція ще ${b.reactionLeftMs} мс)` : ''}` : ' не бачить') : '') +
        (b.prefiring ? ' префаєр' : '') +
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
    this.feedView.dispose();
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
