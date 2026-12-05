/**
 * Score / K/D presentation rules shared by the game tables (Tab, results)
 * and the admin pages, so both show the same numbers in the same format.
 */

/** Placeholder for a value that does not exist (no shots, a round recorded before scoring). */
export const NO_VALUE = '—';

/** Kills per death; with no deaths it equals the kills. */
export function kdRatio(kills: number, deaths: number): number {
  return deaths > 0 ? kills / deaths : kills;
}

/** "2.5 (10/4)": ratio with one decimal, then kills / deaths. */
export function formatKd(kills: number, deaths: number): string {
  return `${kdRatio(kills, deaths).toFixed(1)} (${kills}/${deaths})`;
}

/** "62%", or "—" without shots. */
export function formatAccuracy(shots: number, hits: number): string {
  return shots > 0 ? `${Math.round((hits / shots) * 100)}%` : NO_VALUE;
}

/** "1240", or "1240 / +380" when the player healed (the UI colors the second part). */
export function formatDamage(damage: number, healing: number): { damage: string; healing: string | null } {
  const h = Math.round(healing);
  return { damage: String(Math.round(damage)), healing: h > 0 ? `+${h}` : null };
}

/** Rounded score, or "—" for rows without one. */
export function formatScore(score: number | null | undefined): string {
  return score === null || score === undefined ? NO_VALUE : String(Math.round(score));
}

export interface Rankable {
  score?: number | null;
  kills: number;
  deaths: number;
}

/**
 * Ranking inside a team: score, then kills, then K/D (all descending).
 * Rows without a score (old rounds) go after scored ones.
 */
export function compareByScore(a: Rankable, b: Rankable): number {
  const sa = a.score ?? -1;
  const sb = b.score ?? -1;
  return sb - sa || b.kills - a.kills || kdRatio(b.kills, b.deaths) - kdRatio(a.kills, a.deaths);
}
