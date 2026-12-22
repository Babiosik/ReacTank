// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { createDefaultConfig, type MatchResult, type RewardMessage } from '@tanks/shared';
import { Hud } from '../src/ui/Hud';

const config = createDefaultConfig();
const ranks = config.progression.ranks;
const result = { winner: 0, score: [20, 10], participants: [] } as unknown as MatchResult;
const me = { tankId: 1, team: 0, nextTeam: 0 };

function setup() {
  document.body.innerHTML = '<div id="root"></div>';
  const onGarage = vi.fn();
  const hud = new Hud(document.getElementById('root')!, { onResume: vi.fn(), onGarage, onSettings: vi.fn(), onExit: vi.fn() });
  hud.setResults(result, 10_000, me, config);
  const modal = document.querySelector<HTMLElement>('.hud-rankup')!;
  return { hud, onGarage, modal };
}

function reward(xpBefore: number, xp: number, rankUps?: RewardMessage['rankUps']): RewardMessage {
  return { xp, crystals: 30, totalXp: xpBefore + xp, totalCrystals: 0, ...(rankUps ? { rankUps } : {}) };
}

describe('«Нове звання!» window on the results screen', () => {
  it('no promotion: no window', () => {
    const { hud, modal } = setup();
    hud.setReward(reward(0, 10), config);
    expect(modal.hidden).toBe(true);
  });

  it('a promotion: insignia, name, reward; «До гаража» opens the garage and closes the window', () => {
    const { hud, onGarage, modal } = setup();
    hud.setReward(reward(ranks[1]!.xp - 1, 5, [{ rank: 2, crystals: ranks[1]!.crystals }]), config);
    expect(modal.hidden).toBe(false);
    expect(modal.textContent).toContain('Нове звання!');
    expect(modal.textContent).toContain(ranks[1]!.name);
    expect(modal.textContent).toContain(`+${ranks[1]!.crystals}`);
    expect(modal.querySelector('svg')).not.toBeNull();
    modal.querySelector<HTMLButtonElement>('[data-act="garage"]')!.click();
    expect(onGarage).toHaveBeenCalledOnce();
    expect(modal.hidden).toBe(true);
  });

  it('several promotions: the highest rank, all rewards summed; hidden with the results', () => {
    const { hud, modal } = setup();
    const ups = [3, 4, 5].map((r) => ({ rank: r, crystals: ranks[r - 1]!.crystals }));
    hud.setReward(reward(ranks[1]!.xp, ranks[4]!.xp - ranks[1]!.xp, ups), config);
    expect(modal.textContent).toContain(ranks[4]!.name);
    expect(modal.textContent).toContain(`+${ups.reduce((a, u) => a + u.crystals, 0)}`);
    expect(modal.textContent).toContain('+3 звання');
    hud.setResults(null, 0, me, config);
    expect(modal.hidden).toBe(true);
  });
});
