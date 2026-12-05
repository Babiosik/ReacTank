import path from 'node:path';
import { addBot, createDefaultConfig, defaultMatchSettings, type GameConfig, Match, MatchPhase, toMatchRecord } from '@tanks/shared';
import { prepareDb } from '../src/db/client';
import { recordMatch } from '../src/lib/matches';
import { checkCredentials, createUser, seedAdmin } from '../src/lib/users';
import { publishDraft, saveDraft } from '../src/lib/versions';
import { E2E, e2eDbFile } from './fixture';

const TURRETS = ['kotyhoroshko', 'vii', 'zmii', 'mavka', 'didky', 'karachun', 'perun', 'blud'];

/**
 * Demo history for the screenshots: two accounts, three balance versions
 * and a dozen simulated rounds (the real shared Match with bots, so every
 * number is what the server would have posted).
 */
export async function seedDemo(): Promise<void> {
  const db = await prepareDb(`file:${path.resolve(import.meta.dirname, '..', e2eDbFile()).replaceAll('\\', '/')}`, path.resolve(import.meta.dirname, '../drizzle'));
  await seedAdmin(db, E2E.admin.login, E2E.admin.password);
  const admin = (await checkCredentials(db, E2E.admin.login, E2E.admin.password))!;
  const created = await createUser(db, { login: E2E.player.login, name: E2E.player.name, role: 'player', password: E2E.player.password });
  const friend = created.ok ? created.value : (await checkCredentials(db, E2E.player.login, E2E.player.password))!;

  const versions: { id: number; config: GameConfig }[] = [{ id: 1, config: createDefaultConfig() }];
  const tweak = (fn: (c: GameConfig) => void) => {
    const c = structuredClone(versions[versions.length - 1]!.config);
    fn(c);
    return c;
  };
  for (const [fn, comment] of [
    [(c: GameConfig) => (c.weapons.kotyhoroshko!.reloadMs = Math.round(c.weapons.kotyhoroshko!.reloadMs * 0.8)), 'kotyhoroshko: faster reload'],
    [(c: GameConfig) => (c.weapons.vii!.reloadMs = Math.round(c.weapons.vii!.reloadMs * 1.25)), 'vii: slower reload'],
  ] as const) {
    const config = tweak(fn);
    await saveDraft(db, config);
    const r = await publishDraft(db, comment);
    if (r.ok) versions.push({ id: r.value.id, config });
  }

  let n = 0;
  const t0 = Date.now() - 3 * 24 * 3600_000;
  // A round recorded before scoring existed (match id 1): the participants carry no score field.
  {
    const m = new Match({ settings: defaultMatchSettings({ name: 'Старий бій', mapId: 'sandbox', killLimit: 3 }), seed: 999, config: versions[0]!.config, configVersion: 1 });
    m.join('a', { name: admin.name, accountId: admin.id, weaponId: 'kotyhoroshko' });
    for (const p of m.players.values()) addBot(m.bots, p.tank, versions[0]!.config.botProfiles.hard!);
    while (m.state.phase === MatchPhase.Playing) m.step();
    const rec = toMatchRecord('demo:legacy', 'demo-legacy', t0 - 3600_000, m.result!);
    rec.result.participants = rec.result.participants.map(({ score: _, ...p }) => p);
    await recordMatch(db, rec);
  }
  for (const v of versions) {
    for (let i = 0; i < 4; i++, n++) {
      const m = new Match({
        settings: defaultMatchSettings({ name: n % 2 ? 'Вечірній' : 'Тренування', mapId: 'sandbox', killLimit: 8, timeLimitMs: 5 * 60_000, botDifficulty: n % 3 ? 'normal' : 'hard' }),
        seed: 1000 + n,
        config: v.config,
        configVersion: v.id,
      });
      m.join('a', { name: admin.name, accountId: admin.id, team: n % 3 === 0 ? 1 : 0, weaponId: TURRETS[n % 3]!, hullId: 'medium' });
      m.join('b', { name: friend.name, accountId: friend.id, team: 1, weaponId: TURRETS[(n + 3) % 8]!, hullId: n % 2 ? 'light' : 'heavy' });
      if (n % 4 === 1) m.join('g', { name: 'Гість' });
      // The "humans" are driven by bot brains so the demo has real numbers.
      for (const p of m.players.values()) addBot(m.bots, p.tank, v.config.botProfiles.hard!);
      let steps = 0;
      while (m.state.phase === MatchPhase.Playing && steps++ < 30 * 60 * 5) {
        if (steps === 900) m.requestLoadout('b', 'medium', n % 2 ? 'mavka' : 'vii'); // a garage change mid-match
        m.step();
      }
      await recordMatch(db, toMatchRecord(`demo:${n}`, `demo${n}`, t0 + n * 3 * 3600_000, m.result!));
    }
  }
  db.$client.close();
}
