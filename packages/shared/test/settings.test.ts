import { describe, expect, it } from 'vitest';
import { defaultSettings, mergeSettings, parseSettings, SETTINGS_KEY, SettingsStore, type PlayerSettings, type SettingsStorage } from '../src';

function memory(init: Record<string, string> = {}): SettingsStorage & { data: Map<string, string> } {
  const data = new Map(Object.entries(init));
  return { data, get: (k) => data.get(k) ?? null, set: (k, v) => void data.set(k, v) };
}

describe('player settings', () => {
  it('defaults: auto quality, WASD + arrows, effects on', () => {
    const s = defaultSettings();
    expect(s.graphics).toEqual({ quality: 'auto', renderScale: 1, showFps: true });
    expect(s.controls).toEqual({ scheme: 'wasd-arrows', mouseSensitivity: 1 });
    expect(s.ui).toEqual({ shake: true, vignette: true, enemyNames: true, allyBars: 'always' });
    expect(s.audio.muted).toBe(false);
  });

  it('bad fields fall back one by one, the rest survives', () => {
    const s = parseSettings({ graphics: { quality: 'insane', renderScale: 0.7 }, audio: 'x', controls: { scheme: 'mouse', mouseSensitivity: 99 } });
    expect(s.graphics.quality).toBe('auto');
    expect(s.graphics.renderScale).toBe(0.7);
    expect(s.audio).toEqual(defaultSettings().audio);
    expect(s.controls).toEqual({ scheme: 'mouse', mouseSensitivity: 1 });
    expect(parseSettings(null)).toEqual(defaultSettings());
    expect(parseSettings('garbage')).toEqual(defaultSettings());
  });

  it('merge validates the patch', () => {
    const s = mergeSettings(defaultSettings(), { ui: { vignette: false }, graphics: { renderScale: 5 } });
    expect(s.ui.vignette).toBe(false);
    expect(s.ui.shake).toBe(true);
    expect(s.graphics.renderScale).toBe(1);
  });
});

describe('settings store', () => {
  it('saves to local storage and restores on the next start', () => {
    const storage = memory();
    const a = new SettingsStore(storage);
    a.update({ controls: { scheme: 'arrows-zxc' }, audio: { master: 0.3 } });
    expect(JSON.parse(storage.data.get(SETTINGS_KEY)!).controls.scheme).toBe('arrows-zxc');
    const b = new SettingsStore(storage);
    expect(b.current.controls.scheme).toBe('arrows-zxc');
    expect(b.current.audio.master).toBe(0.3);
  });

  it('builds the first settings from legacy keys, ignores them once saved', () => {
    const legacy = () => ({ graphics: { quality: 'low' }, ui: { shake: false } });
    const s = new SettingsStore(memory(), legacy);
    expect(s.current.graphics.quality).toBe('low');
    expect(s.current.ui.shake).toBe(false);
    const stored = memory({ [SETTINGS_KEY]: JSON.stringify(defaultSettings()) });
    expect(new SettingsStore(stored, legacy).current.graphics.quality).toBe('auto');
    // corrupt JSON → legacy / defaults, never a throw
    expect(new SettingsStore(memory({ [SETTINGS_KEY]: '{oops' })).current).toEqual(defaultSettings());
  });

  it('account: changes go to the account, account settings are adopted without an echo', () => {
    const storage = memory();
    const store = new SettingsStore(storage);
    const sent: PlayerSettings[] = [];
    store.remote = (s) => sent.push(s);
    let notified = 0;
    store.subscribe(() => notified++);
    store.update({ ui: { enemyNames: false } });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.ui.enemyNames).toBe(false);

    // login on another machine: the account copy wins and is cached locally
    const fromAccount = mergeSettings(defaultSettings(), { controls: { scheme: 'mouse', mouseSensitivity: 1.5 } });
    store.adopt(fromAccount);
    expect(sent).toHaveLength(1);
    expect(store.current.controls).toEqual({ scheme: 'mouse', mouseSensitivity: 1.5 });
    expect(new SettingsStore(storage).current.controls.scheme).toBe('mouse');
    // an account without settings yet keeps the local ones
    store.adopt(null);
    expect(store.current.controls.scheme).toBe('mouse');
    expect(notified).toBe(2);
  });
});
