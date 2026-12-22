import {
  chargeRate,
  cpSound,
  ctfSound,
  dropTypeOf,
  engineGain,
  engineRate,
  EventType,
  hasStreakCallout,
  isContinuous,
  SFX,
  type TankState,
  type World,
} from '@tanks/shared';
import type { AudioEngine } from './AudioEngine';

/** Other tanks' engines: only this many, the nearest. */
const MAX_ENGINES = 3;
/** Loop keys: tankId * 4 + kind. */
const ENGINE = 0;
const STREAM = 1;
const CHARGE = 2;

/**
 * Turns one battle into sound: world events into one-shots (called from the
 * same playback hook as the visual effects, so online they line up with the
 * interpolated picture), tank state into loops each frame. Weapon sounds come
 * from the weapon config (`sound` / `chargeSound`), never from turret ids.
 */
export class BattleAudio {
  /** Online: own hitscan shots already played locally (like the muzzle flash). */
  localMuzzleOf = -1;
  private readonly near: TankState[] = [];
  private readonly nearD: number[] = [];

  constructor(private readonly audio: AudioEngine) {
    for (let i = 0; i < MAX_ENGINES; i++) this.nearD.push(0);
  }

  handleEvents(world: World, playerId: number): void {
    const a = this.audio;
    let myTeam = -1;
    for (const t of world.tanks) if (t.id === playerId) myTeam = t.team;
    for (let i = 0; i < world.eventCount; i++) {
      const e = world.events[i]!;
      const weapon = world.config.weapons[e.weaponId];
      switch (e.type) {
        case EventType.Fire:
          if (weapon && !isContinuous(weapon)) a.play(weapon.sound, e.x, e.y);
          break;
        case EventType.Pierce:
          if (weapon && e.sourceId !== this.localMuzzleOf) a.play(weapon.sound, e.x, e.y);
          break;
        case EventType.Explode:
          if (e.value > 0) a.play(SFX.explosion, e.x, e.y);
          break;
        case EventType.Hit:
          if (e.tankId === playerId) a.playUi(SFX.hitMe);
          else a.play(SFX.hit, e.x, e.y);
          break;
        case EventType.Bounce:
          a.play(SFX.bounce, e.x, e.y);
          break;
        case EventType.Kill:
          a.play(SFX.destroyed, e.x, e.y);
          if (e.sourceId === playerId && e.tankId !== playerId) a.playUi(hasStreakCallout(world.config.streaks, e.value) ? SFX.streak : SFX.killConfirm);
          break;
        case EventType.Respawn:
          a.play(SFX.respawn, e.x, e.y, e.tankId === playerId ? 1.5 : 1);
          break;
        case EventType.DropAnnounce:
          a.playUi(SFX.dropAnnounce);
          break;
        case EventType.DropLand:
          a.play(SFX.dropLand, e.x, e.y);
          break;
        case EventType.FlagTake:
        case EventType.FlagDrop:
        case EventType.FlagReturn:
        case EventType.FlagCapture: {
          const id = ctfSound(e, myTeam);
          if (id) a.playUi(id);
          break;
        }
        case EventType.PointNeutralize:
        case EventType.PointCapture: {
          const id = cpSound(e, myTeam);
          if (id) a.playUi(id);
          break;
        }
        case EventType.DropPickup: {
          // what the box held picks the sound (data): buff, medkit, or crystals
          const c = dropTypeOf(world.config, e)?.content;
          const id = c?.buff ? SFX.buffPickup : c?.heal ? SFX.heal : SFX.dropPickup;
          if (e.tankId === playerId) a.playUi(id);
          else a.play(id, e.x, e.y);
          break;
        }
      }
    }
  }

  /**
   * Per frame. `player` holds the interpolated / predicted own pose; the
   * listener stands at the own tank and faces the camera yaw.
   */
  update(world: World, player: TankState, px: number, py: number, yaw: number): void {
    const a = this.audio;
    const l = a.listener;
    l.x = px;
    l.y = py;
    l.yaw = yaw;
    a.beginLoops();
    const cfg = world.config;

    // Own tank first: it always gets channels.
    if (player.alive) this.tankLoops(world, player, px, py, true);

    // Nearest other engines (fixed arrays, no allocation).
    let n = 0;
    for (const t of world.tanks) {
      if (t === player || !t.alive || t.isStatic) continue;
      const d = (t.x - px) * (t.x - px) + (t.y - py) * (t.y - py);
      let at = n < MAX_ENGINES ? n++ : MAX_ENGINES;
      while (at > 0 && this.nearD[at - 1]! > d) {
        if (at < MAX_ENGINES) {
          this.near[at] = this.near[at - 1]!;
          this.nearD[at] = this.nearD[at - 1]!;
        }
        at--;
      }
      if (at < MAX_ENGINES) {
        this.near[at] = t;
        this.nearD[at] = d;
      }
    }
    for (let i = 0; i < n; i++) {
      const t = this.near[i]!;
      const hull = world.res.hulls[t.hullId]?.[t.hullLevel];
      a.loop(t.id * 4 + ENGINE, SFX.engine, t.x, t.y, engineGain(t.speed, hull?.maxSpeed ?? 10), engineRate(t.speed, hull?.maxSpeed ?? 10));
    }

    // Streams and charge hums of everyone else (channels permitting).
    for (const t of world.tanks) if (t !== player && t.alive) this.tankLoops(world, t, t.x, t.y, false);
    a.endLoops();
  }

  private tankLoops(world: World, t: TankState, x: number, y: number, own: boolean): void {
    const a = this.audio;
    const w = world.res.weapons[t.weaponId]?.[t.weaponLevel];
    if (own) {
      const hull = world.res.hulls[t.hullId]?.[t.hullLevel];
      const max = hull?.maxSpeed ?? 10;
      a.loop(t.id * 4 + ENGINE, SFX.engine, null, 0, engineGain(t.speed, max), engineRate(t.speed, max));
    }
    if (!w) return;
    const px = own ? null : x;
    if (t.firing && isContinuous(w)) a.loop(t.id * 4 + STREAM, w.sound, px, y, 1);
    if (t.chargeMs > 0 && w.chargeSound && w.chargeMs) {
      a.loop(t.id * 4 + CHARGE, w.chargeSound, px, y, 1, chargeRate(1 - t.chargeMs / w.chargeMs));
    }
  }

  /** An own buff ran out (BattleSession watches the slots, hud/buffs endedBuffs). */
  buffEnd(): void {
    this.audio.playUi(SFX.buffEnd);
  }

  /** A team quick chat phrase arrived. */
  quickChat(): void {
    this.audio.playUi(SFX.quickChat);
  }

  /** Round end jingle: winner 0 / 1, or -1 for a draw. */
  roundEnd(winner: number, team: number): void {
    const a = this.audio;
    a.stopLoops();
    a.playUi(winner < 0 ? SFX.draw : winner === team ? SFX.win : SFX.lose);
  }

  dispose(): void {
    this.audio.stopLoops();
  }
}
