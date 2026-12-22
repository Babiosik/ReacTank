import { TEAM_COLORS } from '@tanks/shared';

/**
 * CSS `--team0/--team1` (Tab board, kill feed, lobby, join dialog) from the
 * one source `TEAM_COLORS`, so the DOM and the overhead names / ally bars
 * (`teamRgb`) never drift apart. Called once at startup.
 */
export function applyTeamColors(root: HTMLElement = document.documentElement): void {
  TEAM_COLORS.forEach((c, team) => root.style.setProperty(`--team${team}`, c));
}
