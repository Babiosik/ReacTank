import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  createDefaultConfig,
  LEGACY_SOUND_IDS,
  LEGACY_WEAPON_IDS,
  LEGACY_WEAPON_NAMES,
  parseGameConfig,
  WEAPONS,
  type GameConfig,
} from '@tanks/shared';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { prepareDb, type Db } from '@/db/client';
import { runDataMigrations } from '@/db/data-migrations';
import { configVersions, dataMigrations, matches, matchPlayers, users } from '@/db/schema';
import { getActive, rollbackTo } from '@/lib/versions';

const MIGRATIONS = path.resolve(import.meta.dirname, '../drizzle');
const OLD_BY_NEW = Object.fromEntries(Object.entries(LEGACY_WEAPON_IDS).map(([o, n]) => [n, o]));
const OLD_SOUND_BY_NEW = Object.fromEntries(Object.entries(LEGACY_SOUND_IDS).map(([o, n]) => [n, o]));
let dir: string;
let url: string;
let db: Db;

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'tanks-migr-'));
  url = `file:${path.join(dir, 'admin.db').replaceAll('\\', '/')}`;
  db = await prepareDb(url, MIGRATIONS);
});
afterEach(() => {
  db.$client.close();
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    // Windows may hold the SQLite file a little longer
  }
});

/** A balance config as stored before stage 8.0 (old ids, names and sounds, no descriptions). */
function legacyConfig(reloadMs: number): GameConfig {
  const c = createDefaultConfig();
  const weapons: Record<string, unknown> = {};
  Object.values(c.weapons).forEach((w, i) => {
    const old = OLD_BY_NEW[w.id]!;
    const { description: _drop, ...rest } = w;
    weapons[old] = {
      ...rest,
      id: old,
      name: LEGACY_WEAPON_NAMES[i],
      sound: OLD_SOUND_BY_NEW[w.sound] ?? w.sound,
      ...(w.chargeSound ? { chargeSound: OLD_SOUND_BY_NEW[w.chargeSound] ?? w.chargeSound } : {}),
      ...(i === 0 ? { reloadMs } : {}),
    };
  });
  return { ...c, weapons } as unknown as GameConfig;
}

/** Old-format rows: two historical versions (v1 seeded is replaced), a match and an account garage. */
async function seedLegacy(): Promise<void> {
  await db.delete(configVersions);
  await db.delete(dataMigrations);
  const t = new Date(1_700_000_000_000);
  await db.insert(configVersions).values([
    { id: 1, json: legacyConfig(1000), comment: 'old v1', createdAt: t, publishedAt: t, isActive: false },
    { id: 2, json: legacyConfig(800), comment: 'old v2', createdAt: t, publishedAt: t, isActive: true },
  ]);
  const [u] = await db
    .insert(users)
    .values({ login: 'p1', name: 'P1', role: 'player', passwordHash: 'x', garage: { hullId: 'heavy', weaponId: 'rail' }, createdAt: t })
    .returning();
  const [m] = await db
    .insert(matches)
    .values({
      key: 'k1', roomId: 'r', battleName: 'b', mapId: 'sandbox', mode: 'tdm', seed: 1, botDifficulty: 'normal',
      settings: {} as never, durationMs: 1000, winner: 0, score0: 1, score1: 0, balanceVersion: 1, configHash: 'h', endedAt: t,
    })
    .returning();
  const seg = (weaponId: string) => ({ hullId: 'medium', weaponId, playedMs: 500, kills: 1, deaths: 0, damage: 10, healing: 0, shots: 2, hits: 1 });
  await db.insert(matchPlayers).values({
    matchId: m!.id, accountId: u!.id, name: 'P1', bot: false, team: 0, hullId: 'medium', weaponId: 'isida',
    kills: 1, deaths: 0, damage: 10, healing: 5, shots: 2, hits: 1, score: 3, playedMs: 1000,
    loadouts: [seg('isida'), seg('smoky')] as never,
  });
}

async function snapshot() {
  return {
    configs: await db.select().from(configVersions),
    players: await db.select().from(matchPlayers),
    users: await db.select().from(users),
  };
}

describe('data migration 0001_turret_rename', () => {
  it('moves configs of every version, matches and garages to the new ids, with a backup', async () => {
    await seedLegacy();
    const [r] = await runDataMigrations(db, url);
    expect(r!.id).toBe('0001_turret_rename');
    expect(r!.changed).toBe(4);
    expect(r!.backup).toMatch(/backups[\\/]admin-.*-pre-0001_turret_rename\.db$/);
    expect(existsSync(r!.backup)).toBe(true);

    const s = await snapshot();
    for (const row of s.configs) {
      expect(Object.keys(row.json.weapons)).toEqual(Object.keys(WEAPONS));
      expect(parseGameConfig(row.json).ok).toBe(true);
      for (const [id, w] of Object.entries(row.json.weapons)) {
        expect([w.id, w.name, w.description]).toEqual([id, WEAPONS[id]!.name, WEAPONS[id]!.description]);
        expect([w.sound, w.chargeSound]).toEqual([WEAPONS[id]!.sound, WEAPONS[id]!.chargeSound]);
      }
    }
    // balance values are kept
    expect(s.configs.map((c) => c.json.weapons.kotyhoroshko!.reloadMs)).toEqual([1000, 800]);
    expect(s.players[0]!.weaponId).toBe('mavka');
    expect(s.players[0]!.loadouts.map((l) => l.weaponId)).toEqual(['mavka', 'kotyhoroshko']);
    expect(s.users.find((u) => u.login === 'p1')!.garage).toEqual({ hullId: 'heavy', weaponId: 'vii' });
    const [mark] = await db.select().from(dataMigrations).where(eq(dataMigrations.id, '0001_turret_rename'));
    expect(mark!.backup).toBe(r!.backup);
  });

  it('is idempotent: a second run (recorded or forced) changes nothing', async () => {
    await seedLegacy();
    await runDataMigrations(db, url);
    const before = await snapshot();
    expect(await runDataMigrations(db, url)).toEqual([]);
    await db.delete(dataMigrations);
    const [again] = await runDataMigrations(db, url);
    expect(again!.changed).toBe(0);
    expect(await snapshot()).toEqual(before);
  });

  it('a rollback to a historical version gives a valid config with the new ids', async () => {
    await seedLegacy();
    await runDataMigrations(db, url);
    const rb = await rollbackTo(db, 1);
    expect(rb.ok).toBe(true);
    const active = await getActive(db);
    expect(active!.comment).toMatch(/Rollback to v1/);
    expect(parseGameConfig(active!.json).ok).toBe(true);
    expect(active!.json.weapons.vii!.name).toBe('Вій');
    expect(active!.json.weapons.kotyhoroshko!.reloadMs).toBe(1000);
  });

  it('a fresh database records the migration without a backup', async () => {
    const [mark] = await db.select().from(dataMigrations);
    expect([mark!.id, mark!.backup]).toEqual(['0001_turret_rename', '']);
    expect(existsSync(path.join(dir, 'backups'))).toBe(false);
  });
});
