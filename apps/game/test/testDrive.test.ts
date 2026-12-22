import { afterEach, describe, expect, it } from 'vitest';
import { BUILTIN_MAPS, createDefaultConfig, createInput, MAPS, setMaps, type MapData } from '@tanks/shared';
import { OfflineMode } from '../src/game/OfflineMode';
import { parseTestDrive, prepareTestDrive, type DraftReply } from '../src/game/testDrive';

const hulls = createDefaultConfig().hulls;
const draftOf = (): MapData => ({ ...structuredClone(BUILTIN_MAPS.sandbox!), name: 'Пісочниця (чернетка)', description: 'draft' });

afterEach(() => setMaps([]));

describe('map editor test drive (13b)', () => {
  it('reads ?map=draft:<id> and the mode', () => {
    expect(parseTestDrive('?map=draft:sandbox&bots=1')).toEqual({ mapId: 'sandbox', kind: 'bots' });
    expect(parseTestDrive('?map=draft:my-map&bots=0')).toEqual({ mapId: 'my-map', kind: 'alone' });
    expect(parseTestDrive('?map=draft:sandbox&view=free')).toEqual({ mapId: 'sandbox', kind: 'free' });
    expect(parseTestDrive('?map=sandbox')).toBeNull(); // the plain dev shortcut, not a draft
    // dev switch (stage 15a): bots as at rank N; out of range is ignored
    expect(parseTestDrive('?map=draft:sandbox&bots=1&botRank=7')).toEqual({ mapId: 'sandbox', kind: 'bots', botRank: 7 });
    expect(parseTestDrive('?map=draft:sandbox&bots=1&botRank=99')).toEqual({ mapId: 'sandbox', kind: 'bots' });
    expect(parseTestDrive('?map=draft:../etc')).toBeNull();
  });

  it('opens exactly the requested draft (not the published map) in this tab', async () => {
    const asked: string[] = [];
    const p = await prepareTestDrive({ mapId: 'sandbox', kind: 'bots' }, async (id) => (asked.push(id), { map: draftOf() }), hulls);
    expect(asked).toEqual(['sandbox']);
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    expect(p.settings.mapId).toBe('sandbox');
    expect(MAPS.sandbox!.name).toBe('Пісочниця (чернетка)');
    expect(MAPS.arena).toBeDefined(); // the other maps stay
    expect(p.offline.bench).toBeUndefined();
    expect(p.freeCamera).toBe(false);
    expect(p.settings.botSkillRank).toBeUndefined();
  });

  it('botRank: every bot plays with that rank\'s skill (dev switch)', async () => {
    const p = await prepareTestDrive({ mapId: 'sandbox', kind: 'bots', botRank: 5 }, async () => ({ map: draftOf() }), hulls);
    expect(p.ok && p.settings.botSkillRank).toBe(5);
    expect(p.ok && p.offline.banner).toMatch(/званні 5/);
  });

  it('a player without the admin role gets the refusal, no battle', async () => {
    const refuse = async (): Promise<DraftReply> => ({ error: 'Чернетки мап відкриває лише адміністратор' });
    const p = await prepareTestDrive({ mapId: 'sandbox', kind: 'bots' }, refuse, hulls);
    expect(p).toEqual({ ok: false, error: 'Чернетки мап відкриває лише адміністратор' });
    expect(MAPS.sandbox!.name).toBe(BUILTIN_MAPS.sandbox!.name);
  });

  it('refuses a reply with another map or a broken file', async () => {
    const other = await prepareTestDrive({ mapId: 'sandbox', kind: 'bots' }, async () => ({ map: BUILTIN_MAPS.arena }), hulls);
    expect(other.ok).toBe(false);
    const broken = await prepareTestDrive({ mapId: 'sandbox', kind: 'bots' }, async () => ({ map: { ...draftOf(), walls: [] } }), hulls);
    expect(broken.ok).toBe(false);
  });

  it('alone: every other tank is benched for good; 3D preview: mine too, with the fly camera', async () => {
    const alone = await prepareTestDrive({ mapId: 'sandbox', kind: 'alone' }, async () => ({ map: draftOf() }), hulls);
    if (!alone.ok) throw new Error(alone.error);
    const mode = new OfflineMode(alone.settings, { name: 'Адмін', team: 0 }, 7, alone.offline);
    expect(mode.banner()).toContain('Тест-драйв');
    const idle = createInput();
    for (let i = 0; i < 300; i++) mode.step(idle);
    expect(mode.player.alive).toBe(true);
    expect(mode.world.tanks.filter((t) => t !== mode.player && t.alive)).toEqual([]);

    const free = await prepareTestDrive({ mapId: 'sandbox', kind: 'free' }, async () => ({ map: draftOf() }), hulls);
    if (!free.ok) throw new Error(free.error);
    expect(free.freeCamera).toBe(true);
    const view = new OfflineMode(free.settings, { name: 'Адмін', team: 0 }, 7, free.offline);
    for (let i = 0; i < 300; i++) view.step(idle);
    expect(view.world.tanks.filter((t) => t.alive)).toEqual([]);
  });
});
