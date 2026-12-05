import type { GameConfig } from '../config';
import { compareByScore, formatAccuracy, formatDamage, formatKd, formatScore } from '../mode/scoring';
import type { ParticipantStats } from '../mode/stats';
import type { ScoreRow } from '../net/protocol';

/** What the in-game tables (Tab and results) need of a player. */
export interface BoardSource {
  name: string;
  team: number;
  bot: boolean;
  me: boolean;
  /** Current loadout (results: the last one driven). */
  hullId: string;
  weaponId: string;
  score: number | null;
  kills: number;
  deaths: number;
  damage: number;
  healing: number;
  shots: number;
  hits: number;
}

/** One formatted table row. */
export interface BoardLine {
  name: string;
  bot: boolean;
  me: boolean;
  /** "Hull · Turret" display names. */
  loadout: string;
  score: string;
  kd: string;
  damage: string;
  /** "+380" when the player healed (shown green), else null. */
  healing: string | null;
  accuracy: string;
}

export function fromScoreRow(r: ScoreRow, myTankId: number): BoardSource {
  return { ...r, me: r.tankId === myTankId };
}

export function fromParticipant(p: ParticipantStats, me: boolean): BoardSource {
  const last = p.loadouts[p.loadouts.length - 1];
  return {
    name: p.name,
    team: p.team,
    bot: p.bot,
    me,
    hullId: last?.hullId ?? '',
    weaponId: last?.weaponId ?? '',
    score: p.score ?? null,
    kills: p.kills,
    deaths: p.deaths,
    damage: p.damage,
    healing: p.healing,
    shots: p.shots,
    hits: p.hits,
  };
}

/** Rows of one team, ranked (score, kills, K/D) and formatted. */
export function boardLines(rows: readonly BoardSource[], team: number, config: GameConfig): BoardLine[] {
  return rows
    .filter((r) => r.team === team)
    .sort(compareByScore)
    .map((r) => {
      const dmg = formatDamage(r.damage, r.healing);
      const hull = config.hulls[r.hullId]?.name ?? r.hullId;
      const turret = config.weapons[r.weaponId]?.name ?? r.weaponId;
      return {
        name: r.name,
        bot: r.bot,
        me: r.me,
        loadout: hull && turret ? `${hull} · ${turret}` : hull || turret,
        score: formatScore(r.score),
        kd: formatKd(r.kills, r.deaths),
        damage: dmg.damage,
        healing: dmg.healing,
        accuracy: formatAccuracy(r.shots, r.hits),
      };
    });
}
