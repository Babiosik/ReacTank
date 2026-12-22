import { modLabel, type GameConfig } from '../config';
import { compareByScore, formatAccuracy, formatDamage, formatKd, formatScore } from '../mode/scoring';
import type { ParticipantStats } from '../mode/stats';
import type { ScoreRow } from '../net/protocol';
import { rankDef, type RankIconSpec } from '../progression';

/** Insignia + name of a 1-based rank (null for 0 / none). */
export function rankBadge(config: GameConfig, rank: number): { icon: RankIconSpec; name: string } | null {
  const d = rankDef(config.progression, rank);
  return d ? { icon: { icon: d.icon, grade: d.grade }, name: d.name } : null;
}

/** What the in-game tables (Tab and results) need of a player. */
export interface BoardSource {
  name: string;
  team: number;
  bot: boolean;
  me: boolean;
  /** Progression rank (1-based), 0 = none. */
  rank: number;
  /** Current loadout (results: the last one driven). */
  hullId: string;
  weaponId: string;
  /** Modification levels (0..3; absent = M0). */
  hullLevel?: number;
  weaponLevel?: number;
  score: number | null;
  kills: number;
  deaths: number;
  damage: number;
  healing: number;
  shots: number;
  hits: number;
  /** Longest kill streak (absent in older records). */
  longestStreak?: number;
}

/** One formatted table row. */
export interface BoardLine {
  name: string;
  bot: boolean;
  me: boolean;
  /** Rank insignia and name, null without a rank. */
  rank: { icon: RankIconSpec; name: string } | null;
  /** "Hull · Turret" display names. */
  loadout: string;
  score: string;
  kd: string;
  damage: string;
  /** "+380" when the player healed (shown green), else null. */
  healing: string | null;
  accuracy: string;
  /** Longest kill streak, "—" when unknown. */
  streak: string;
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
    rank: p.rank ?? 0,
    hullId: last?.hullId ?? '',
    weaponId: last?.weaponId ?? '',
    hullLevel: last?.hullLevel ?? 0,
    weaponLevel: last?.weaponLevel ?? 0,
    score: p.score ?? null,
    kills: p.kills,
    deaths: p.deaths,
    damage: p.damage,
    healing: p.healing,
    shots: p.shots,
    hits: p.hits,
    longestStreak: p.longestStreak,
  };
}

/** "Перун М2": item name with its modification level. */
export function itemWithMod(name: string, level: number | undefined): string {
  return `${name} ${modLabel(level ?? 0)}`;
}

/** Rows of one team, ranked (score, kills, K/D) and formatted. */
export function boardLines(rows: readonly BoardSource[], team: number, config: GameConfig): BoardLine[] {
  return rows
    .filter((r) => r.team === team)
    .sort(compareByScore)
    .map((r) => {
      const dmg = formatDamage(r.damage, r.healing);
      const hull = r.hullId ? itemWithMod(config.hulls[r.hullId]?.name ?? r.hullId, r.hullLevel) : '';
      const turret = r.weaponId ? itemWithMod(config.weapons[r.weaponId]?.name ?? r.weaponId, r.weaponLevel) : '';
      return {
        name: r.name,
        bot: r.bot,
        me: r.me,
        rank: rankBadge(config, r.rank),
        loadout: hull && turret ? `${hull} · ${turret}` : hull || turret,
        score: formatScore(r.score),
        kd: formatKd(r.kills, r.deaths),
        damage: dmg.damage,
        healing: dmg.healing,
        accuracy: formatAccuracy(r.shots, r.hits),
        streak: r.longestStreak === undefined ? '—' : String(r.longestStreak),
      };
    });
}
