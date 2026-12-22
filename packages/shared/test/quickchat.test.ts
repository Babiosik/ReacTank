import { describe, expect, it } from 'vitest';
import {
  CONTROL_SCHEMES,
  createDefaultConfig,
  DEFAULT_QUICK_CHAT,
  defaultMatchSettings,
  GameConfigSchema,
  KillFeed,
  Match,
  DEFAULT_PROGRESSION,
  helpOnStart,
  MAX_QUICK_PHRASES,
  QUICK_CHAT_KEYS,
  quickChatKey,
  RESERVED_KEYS,
  schemeCodes,
  SCHEMES,
  setLoadout,
  STEP_MS,
  think,
  weaponHeals,
} from '../src';

function match() {
  const m = new Match({ settings: defaultMatchSettings({ mapId: 'sandbox', killLimit: 50, botSkillRank: 32 }), seed: 1 });
  return m;
}

const HEAL = DEFAULT_QUICK_CHAT.phrases.findIndex((p) => p.request === 'heal');

describe('quick chat: server rules (Match)', () => {
  it('rate limit: one phrase per cooldown per player (world ticks)', () => {
    const m = match();
    const a = m.join('a')!;
    const b = m.join('b')!;
    expect(m.quickChat('a', 0)).toEqual({ tankId: a.tank.id, phrase: 0 });
    expect(m.quickChat('a', 3)).toBeNull();
    expect(m.quickChat('b', 3)).not.toBeNull(); // per player
    const cooldownTicks = Math.round(m.world.config.quickChat.cooldownMs / STEP_MS);
    for (let i = 0; i < cooldownTicks - 1; i++) m.step();
    expect(m.quickChat('a', 0)).toBeNull();
    m.step();
    expect(m.quickChat('a', 0)).not.toBeNull();
    expect(b.tank).toBeTruthy();
  });

  it('rejects unknown players and bad phrase indexes (without spending the cooldown)', () => {
    const m = match();
    m.join('a');
    expect(m.quickChat('nobody', 0)).toBeNull();
    for (const bad of [-1, 4, 1.5, '1', null, undefined]) expect(m.quickChat('a', bad)).toBeNull();
    expect(m.quickChat('a', 1)).not.toBeNull();
  });

  it('only the author team hears it (the author included)', () => {
    const m = match();
    const a = m.join('a', { team: 0 })!;
    const b = m.join('b', { team: 1 })!;
    const c = m.join('c', { team: 0 })!;
    expect([a.tank.team, b.tank.team, c.tank.team]).toEqual([0, 1, 0]);
    const said = m.quickChat('a', 0)!;
    expect(m.chatAudience(said).map((p) => p.id).sort()).toEqual(['a', 'c']);
    const fromB = m.quickChat('b', 0)!;
    expect(m.chatAudience(fromB).map((p) => p.id)).toEqual(['b']);
  });

  it('"need healing": allied heal-weapon bots make the author their patient for a few seconds', () => {
    const m = match();
    const a = m.join('a', { team: 0 })!;
    const allies = m.bots.bots.filter((b) => b.tank.team === a.tank.team);
    const enemies = m.bots.bots.filter((b) => b.tank.team !== a.tank.team);
    expect(allies.length).toBeGreaterThanOrEqual(2);
    const healId = Object.keys(m.world.config.weapons).find((id) => weaponHeals(m.world.config.weapons[id]!))!;
    const dmgId = Object.keys(m.world.config.weapons).find((id) => !weaponHeals(m.world.config.weapons[id]!))!;
    const [healer, gunner] = allies as [(typeof allies)[0], (typeof allies)[0]];
    setLoadout(m.world, healer.tank, healer.tank.hullId, healId);
    setLoadout(m.world, gunner.tank, gunner.tank.hullId, dmgId);
    for (const e of enemies) setLoadout(m.world, e.tank, e.tank.hullId, healId);
    // keep the healer next to the author and the author at full HP (no ordinary reason to heal)
    healer.tank.x = a.tank.x + 3;
    healer.tank.y = a.tank.y;
    a.tank.hp = a.tank.maxHp;
    think(m.world, m.bots.nav, healer, 100);
    expect(healer.patient).not.toBe(a.tank);

    expect(m.quickChat('a', HEAL)).not.toBeNull();
    expect(healer.caller).toBe(a.tank);
    expect(gunner.caller).toBeNull();
    for (const e of enemies) expect(e.caller).toBeNull(); // the enemy team never hears it
    think(m.world, m.bots.nav, healer, 100);
    expect(healer.patient).toBe(a.tank);
    expect(healer.state).toBe('support');
    // the request fades
    think(m.world, m.bots.nav, healer, 7000);
    think(m.world, m.bots.nav, healer, 100);
    expect(healer.patient).not.toBe(a.tank);
  });

  it('phrases are config data; older balance versions get the defaults', () => {
    const { quickChat: _, ...old } = createDefaultConfig();
    expect(GameConfigSchema.parse(old).quickChat).toEqual(DEFAULT_QUICK_CHAT);
    expect(DEFAULT_QUICK_CHAT.phrases.map((p) => p.text)).toEqual(['За мною!', 'Потрібне лікування!', 'Відступаємо!', 'Дякую!']);
    // older versions allowed 9 phrases (hold T + 1..9): only the first 4 (keys 1..4) are kept
    const c = createDefaultConfig();
    c.quickChat.phrases.push({ text: 'Тримаємо центр!' });
    expect(GameConfigSchema.parse(c).quickChat.phrases.map((p) => p.text)).toEqual(DEFAULT_QUICK_CHAT.phrases.map((p) => p.text));
    expect(MAX_QUICK_PHRASES).toBe(QUICK_CHAT_KEYS.length);
  });

  it('feed row for a phrase', () => {
    const feed = new KillFeed();
    feed.pushChat(0, 'Друг', 0, 'За мною!', false);
    expect(feed.entries[0]).toMatchObject({ killer: 'Друг', weapon: 'За мною!', victim: '', chat: true });
    feed.push(1, 'k', 0, 'v', 1, 'w', false);
    expect(feed.entries[0]!.chat).toBe(false);
  });
});

describe('quick chat keys', () => {
  it('1..4 are reserved and used by no control scheme (nor any other reserved key)', () => {
    expect(QUICK_CHAT_KEYS).toEqual(['Digit1', 'Digit2', 'Digit3', 'Digit4']);
    for (const id of CONTROL_SCHEMES) for (const code of RESERVED_KEYS.filter((k) => k !== 'Space')) expect(schemeCodes(SCHEMES[id])).not.toContain(code);
    expect(RESERVED_KEYS).toEqual(expect.arrayContaining(['F1', 'F3', 'Tab', 'Escape', 'KeyM', ...QUICK_CHAT_KEYS]));
    // no hull / turret keys in battle any more (garage only)
    expect(RESERVED_KEYS).not.toContain('KeyH');
    expect(RESERVED_KEYS).not.toContain('Digit5');
  });

  it('keys 1..4 send phrases 0..3 directly, within the phrase count', () => {
    expect(quickChatKey('Digit1', 4)).toBe(0);
    expect(quickChatKey('Digit4', 4)).toBe(3);
    expect(quickChatKey('Digit3', 2)).toBe(-1);
    expect(quickChatKey('Digit5', 9)).toBe(-1);
    expect(quickChatKey('KeyW', 4)).toBe(-1);
    expect(quickChatKey('Numpad1', 4)).toBe(-1);
  });
});

describe('controls hint on start', () => {
  it('opens by itself only for the first rank (guests / offline have 0 XP)', () => {
    const p = DEFAULT_PROGRESSION;
    expect(helpOnStart(p, 0)).toBe(true);
    expect(helpOnStart(p, p.ranks[1]!.xp - 1)).toBe(true);
    expect(helpOnStart(p, p.ranks[1]!.xp)).toBe(false);
    expect(helpOnStart(p, 1e9)).toBe(false);
  });
});
