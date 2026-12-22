import { SFX, type SoundId } from '../audio/sounds';
import { FLAG_FROM_BASE, FLAG_VOID, FlagPhase, flagEventTeam, type FlagSystem } from '../sim/flags';
import { EventType, type GameEvent } from '../sim/types';

/**
 * Capture the flag HUD rules (stage 16a), pure: kill feed rows, callouts,
 * sounds for flag events, and the flag status line. The viewer's team
 * decides "our / their" wording.
 */

export interface CtfFeedRow {
  /** Tank whose name starts the row (-1: a system row without a name). */
  tankId: number;
  text: string;
}

/** Feed row of a flag event (null: no row — pick-ups off the ground, drops). */
export function ctfFeedRow(e: Readonly<Pick<GameEvent, 'type' | 'tankId' | 'value'>>): CtfFeedRow | null {
  const team = flagEventTeam(e.value);
  const whose = team === 0 ? 'синій' : 'червоний';
  switch (e.type) {
    case EventType.FlagTake:
      return { tankId: e.tankId, text: e.value & FLAG_FROM_BASE ? `вкрав ${whose} прапор` : `підхопив ${whose} прапор` };
    case EventType.FlagCapture:
      return { tankId: e.tankId, text: `захопив ${whose} прапор` };
    case EventType.FlagReturn:
      if (e.tankId >= 0) return { tankId: e.tankId, text: `повернув ${whose} прапор` };
      return { tankId: -1, text: `${team === 0 ? 'Синій' : 'Червоний'} прапор повернувся на базу${e.value & FLAG_VOID ? ' (впав у прірву)' : ''}` };
    default:
      return null;
  }
}

/** Big callout for the viewer's team ('' = none). */
export function ctfCallout(e: Readonly<Pick<GameEvent, 'type' | 'tankId' | 'value'>>, viewerTeam: number, viewerId: number): string {
  const ours = flagEventTeam(e.value) === viewerTeam;
  switch (e.type) {
    case EventType.FlagTake:
      if (e.tankId === viewerId) return 'Прапор у вас — везіть на базу!';
      return ours && e.value & FLAG_FROM_BASE ? 'Наш прапор вкрадено!' : '';
    case EventType.FlagCapture:
      return ours ? 'Вороги захопили наш прапор' : 'Прапор захоплено!';
    default:
      return '';
  }
}

/** Sound of a flag event for the viewer's team (null: none). */
export function ctfSound(e: Readonly<Pick<GameEvent, 'type' | 'value'>>, viewerTeam: number): SoundId | null {
  const ours = flagEventTeam(e.value) === viewerTeam;
  switch (e.type) {
    case EventType.FlagTake:
      return ours ? SFX.flagAlarm : SFX.flagTake;
    case EventType.FlagDrop:
      return SFX.flagDrop;
    case EventType.FlagReturn:
      return SFX.flagReturn;
    case EventType.FlagCapture:
      return ours ? SFX.lose : SFX.flagCapture;
    default:
      return null;
  }
}

export interface FlagStatus {
  team: number;
  /** 'base' / 'carried' / 'dropped'. */
  state: 'base' | 'carried' | 'dropped';
  /** Carrier tank id (carried), else -1. */
  carrierId: number;
  /** Seconds until a dropped flag goes home by itself. */
  returnSec: number;
}

/** Status of both flags (empty when the round is not capture the flag). Allocates: call at UI rates. */
export function flagStatuses(fs: Readonly<FlagSystem>): FlagStatus[] {
  if (!fs.on) return [];
  return fs.flags.map((f) => ({
    team: f.team,
    state: f.phase === FlagPhase.Carried ? 'carried' : f.phase === FlagPhase.Dropped ? 'dropped' : 'base',
    carrierId: f.phase === FlagPhase.Carried ? f.carrierId : -1,
    returnSec: f.phase === FlagPhase.Dropped ? Math.ceil(f.returnMs / 1000) : 0,
  }));
}

/** Status text after the flag icon: «на базі», «везе Петро», «лежить · 23 с». */
export function flagStatusText(s: Readonly<FlagStatus>, nameOf: (tankId: number) => string): string {
  if (s.state === 'base') return 'на базі';
  if (s.state === 'carried') return `везе ${nameOf(s.carrierId)}`;
  return `лежить · ${s.returnSec} с`;
}
