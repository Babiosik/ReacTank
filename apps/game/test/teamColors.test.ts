// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { TEAM_COLORS } from '@tanks/shared';
import { applyTeamColors } from '../src/ui/teamColors';

describe('team colors in the DOM', () => {
  it('CSS --team0/--team1 (Tab board, kill feed) come from TEAM_COLORS, the source of the overhead colors', () => {
    applyTeamColors();
    const s = document.documentElement.style;
    expect(s.getPropertyValue('--team0')).toBe(TEAM_COLORS[0]);
    expect(s.getPropertyValue('--team1')).toBe(TEAM_COLORS[1]);
  });
});
