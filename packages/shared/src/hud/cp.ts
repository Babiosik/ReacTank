import { SFX, type SoundId } from '../audio/sounds';
import { pointEventIndex, pointEventTeam, type PointSystem } from '../sim/points';
import { EventType, type GameEvent } from '../sim/types';

/**
 * Control points HUD rules (stage 16b), pure: kill feed rows, callouts and
 * sounds of point events, the point panel model. The viewer's team decides
 * "our / their" wording.
 */

const TEAM_PLURAL = ['Сині', 'Червоні'] as const;

/** Feed row of a point event: «Сині захопили точку B», «Точку C нейтралізовано» (null: not a point event). */
export function cpFeedRow(e: Readonly<Pick<GameEvent, 'type' | 'value'>>, letters: readonly string[]): { team: number; text: string } | null {
  const letter = letters[pointEventIndex(e.value)] ?? '?';
  const team = pointEventTeam(e.value);
  if (e.type === EventType.PointCapture) return { team, text: `${TEAM_PLURAL[team]} захопили точку ${letter}` };
  if (e.type === EventType.PointNeutralize) return { team, text: `Точку ${letter} нейтралізовано` };
  return null;
}

/** Big callout for the viewer's team ('' = none). */
export function cpCallout(e: Readonly<Pick<GameEvent, 'type' | 'value'>>, viewerTeam: number, letters: readonly string[]): string {
  const letter = letters[pointEventIndex(e.value)] ?? '?';
  const ours = pointEventTeam(e.value) === viewerTeam;
  if (e.type === EventType.PointCapture) return ours ? `Точку ${letter} захоплено!` : `Ворог захопив точку ${letter}`;
  if (e.type === EventType.PointNeutralize && !ours) return `Точку ${letter} втрачено!`;
  return '';
}

/** Sound of a point event for the viewer's team (null: none). */
export function cpSound(e: Readonly<Pick<GameEvent, 'type' | 'value'>>, viewerTeam: number): SoundId | null {
  const ours = pointEventTeam(e.value) === viewerTeam;
  if (e.type === EventType.PointCapture) return ours ? SFX.pointCapture : SFX.pointLost;
  if (e.type === EventType.PointNeutralize) return ours ? SFX.pointNeutral : SFX.pointLost;
  return null;
}

export interface PointStatus {
  letter: string;
  /** -1 neutral, 0 blue, 1 red. */
  owner: number;
  /** 0..1: how far the team pushing it (or the last one) got toward taking it. */
  fill: number;
  /** Team whose color fills it (-1: none). */
  fillTeam: number;
  /** Someone is taking it now (one team in the circle, progress moving). */
  capturing: boolean;
  /** Both teams in the circle. */
  contested: boolean;
}

/**
 * Point panel rows. A held point is full of its owner's color; an enemy
 * pushing it shows how much is left (neutralizing); a neutral point shows
 * the leading team's progress. Allocates: call at UI rates.
 */
export function pointStatuses(ps: Readonly<PointSystem>): PointStatus[] {
  if (!ps.on) return [];
  return ps.points.map((p) => {
    const a = p.inside[0] > 0;
    const b = p.inside[1] > 0;
    const pushing = a === b ? -1 : a ? 0 : 1;
    const lead = p.progress > 0 ? 0 : p.progress < 0 ? 1 : -1;
    const done = pushing >= 0 && p.owner === pushing && Math.abs(p.progress) >= 1;
    return {
      letter: p.letter,
      owner: p.owner,
      fill: Math.abs(p.progress),
      fillTeam: lead,
      capturing: pushing >= 0 && !done,
      contested: a && b,
    };
  });
}

/** Points shown compactly (letters only, no bars) from this many on. */
export const COMPACT_POINTS = 6;
