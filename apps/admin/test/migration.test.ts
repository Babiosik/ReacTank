import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  blankMap,
  createDefaultConfig,
  LEGACY_HULL_IDS,
  LEGACY_HULL_NAMES,
  LEGACY_SOUND_IDS,
  LEGACY_WEAPON_IDS,
  LEGACY_WEAPON_NAMES,
  HULLS,
  parseGameConfig,
  rankForXp,
  rankRewardsBetween,
  WEAPONS,
  type GameConfig,
} from '@tanks/shared';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { prepareDb, type Db } from '@/db/client';
import { runDataMigrations } from '@/db/data-migrations';
import { configVersions, dataMigrations, itemMods, mapVersions, matches, matchPlayers, ownedItems, transactions, users } from '@/db/schema';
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

const OLD_HULL_BY_NEW = Object.fromEntries(Object.entries(LEGACY_HULL_IDS).map(([o, n]) => [n, o]));

/** Hulls as stored before stage 10b: light / medium / heavy + dummy, no turret mount fields. */
function preHulls(c: GameConfig): GameConfig {
  const hulls: Record<string, unknown> = {};
  for (const [id, h] of Object.entries(c.hulls)) {
    const old = OLD_HULL_BY_NEW[id];
    if (!old && id !== 'dummy') continue;
    const { turretMountX: _x, turretMountHeight: _h, ...rest } = h;
    hulls[old ?? id] = { ...rest, id: old ?? id, name: old ? LEGACY_HULL_NAMES[Object.keys(LEGACY_HULL_IDS).indexOf(old)] : h.name };
  }
  return { ...c, hulls } as unknown as GameConfig;
}

/** A balance config as stored before stage 8.0 (old ids, names and sounds, no descriptions). */
function legacyConfig(reloadMs: number): GameConfig {
  const c = preHulls(createDefaultConfig());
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
    expect(s.users.find((u) => u.login === 'p1')!.garage).toEqual({ hullId: 'velet', weaponId: 'vii' }); // + 0003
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
    expect((await db.select().from(dataMigrations)).map((m) => m.id)).toEqual(['0001_turret_rename', '0002_ranks_10a', '0003_hulls_10b', '0004_paint_patterns_12', '0005_own_patterns_12', '0006_rank_rewards_12a', '0007_maps_14']);
    expect(existsSync(path.join(dir, 'backups'))).toBe(false);
  });
});

/** A balance version as stored before stage 10a: 16 ranks, light hull free, old prices. */
function config9(): GameConfig {
  const c = preHulls(createDefaultConfig());
  c.progression.ranks = Array.from({ length: 16 }, (_, i) => ({ name: `Old ${i + 1}`, xp: i * 500, icon: 'chevron' as const, grade: 1, crystals: 0 }));
  c.hulls.light!.rankRequired = 1;
  c.hulls.light!.price = 0;
  c.hulls.medium!.rankRequired = 3;
  c.hulls.medium!.price = 150;
  c.hulls.heavy!.maxHp = 333;
  c.weapons.vii!.price = 2200;
  c.weapons.vii!.mods[0]!.price = 1100;
  c.weapons.kotyhoroshko!.reloadMs = 777;
  return c;
}

describe('data migration 0002_ranks_10a', () => {
  async function seed(): Promise<number> {
    await db.delete(configVersions);
    await db.delete(dataMigrations);
    const t = new Date(1_700_000_000_000);
    await db.insert(configVersions).values([{ id: 1, json: config9(), comment: 'v9', createdAt: t, publishedAt: t, isActive: true }]);
    const [u] = await db.insert(users).values({ login: 'old', name: 'Old', role: 'player', passwordHash: 'x', xp: 2000, createdAt: t }).returning();
    return u!.id;
  }

  it('32 ranks + new unlocks in every version (stats kept); old accounts keep the light hull; XP stays', async () => {
    const uid = await seed();
    const reports = await runDataMigrations(db, url);
    expect(reports.map((r) => r.id)).toEqual(['0001_turret_rename', '0002_ranks_10a', '0003_hulls_10b', '0004_paint_patterns_12', '0005_own_patterns_12', '0006_rank_rewards_12a', '0007_maps_14']);
    const [row] = await db.select().from(configVersions);
    const c = row!.json;
    expect(parseGameConfig(c).ok).toBe(true);
    const def = createDefaultConfig();
    expect(c.progression.ranks).toEqual(def.progression.ranks);
    // (after 0003: light = vovkulaka, medium = kharakternyk)
    expect([c.hulls.vovkulaka!.rankRequired, c.hulls.vovkulaka!.price]).toEqual([HULLS.vovkulaka!.rankRequired, HULLS.vovkulaka!.price]);
    expect(c.hulls.kharakternyk!.price).toBe(0);
    expect(c.weapons.vii!.price).toBe(WEAPONS.vii!.price);
    expect(c.weapons.vii!.mods.map((m) => [m.rankRequired, m.price])).toEqual(WEAPONS.vii!.mods.map((m) => [m.rankRequired, m.price]));
    expect(c.weapons.kotyhoroshko!.reloadMs).toBe(777);
    const owned = await db.select().from(ownedItems).where(eq(ownedItems.userId, uid));
    expect(owned.map((o) => [o.kind, o.itemId, o.price])).toEqual([['hull', 'vovkulaka', 0]]);
    const [u] = await db.select().from(users).where(eq(users.id, uid));
    expect(u!.xp).toBe(2000);
    expect(rankForXp(c.progression, u!.xp)).toBe(3); // recomputed on the current table
    // 0006: the rewards of the ranks already held, paid once
    expect(u!.crystals).toBe(rankRewardsBetween(c.progression, 1, 3));
    expect(u!.rankPaid).toBe(3);
  });

  it('is idempotent', async () => {
    await seed();
    await runDataMigrations(db, url);
    const before = { c: await db.select().from(configVersions), o: await db.select().from(ownedItems) };
    await db.delete(dataMigrations);
    const reports = await runDataMigrations(db, url);
    expect(reports.find((r) => r.id === '0002_ranks_10a')!.changed).toBe(0);
    expect({ c: await db.select().from(configVersions), o: await db.select().from(ownedItems) }).toEqual(before);
  });
});

describe('data migration 0006_rank_rewards_12a', () => {
  it('XP stays, the rank follows the active ladder, rewards of held ranks are paid once (journal), idempotent', async () => {
    await db.delete(dataMigrations);
    const t = new Date(1_700_000_000_000);
    const def = createDefaultConfig();
    const [a] = await db.insert(users).values({ login: 'a', name: 'A', role: 'player', passwordHash: 'x', xp: def.progression.ranks[9]!.xp + 5, crystals: 7, createdAt: t }).returning();
    const [b] = await db.insert(users).values({ login: 'b', name: 'B', role: 'player', passwordHash: 'x', xp: 0, crystals: 0, createdAt: t }).returning();
    const reports = await runDataMigrations(db, url);
    expect(reports.find((r) => r.id === '0006_rank_rewards_12a')!.changed).toBe(1);
    const [ua] = await db.select().from(users).where(eq(users.id, a!.id));
    expect(ua).toMatchObject({ xp: def.progression.ranks[9]!.xp + 5, crystals: 7 + rankRewardsBetween(def.progression, 1, 10), rankPaid: 10 });
    const lines = await db.select().from(transactions).where(eq(transactions.userId, a!.id));
    expect(lines.map((l) => l.ref)).toEqual(['rank:2', 'rank:3', 'rank:4', 'rank:5', 'rank:6', 'rank:7', 'rank:8', 'rank:9', 'rank:10']);
    const [ub] = await db.select().from(users).where(eq(users.id, b!.id));
    expect(ub).toMatchObject({ crystals: 0, rankPaid: 1 });
    await db.delete(dataMigrations);
    const again = await runDataMigrations(db, url);
    expect(again.find((r) => r.id === '0006_rank_rewards_12a')!.changed).toBe(0);
    const [ua2] = await db.select().from(users).where(eq(users.id, a!.id));
    expect(ua2!.crystals).toBe(ua!.crystals);
  });
});

describe('data migration 0007_maps_14', () => {
  it('every stored map version becomes format 2 (outer walls -> cliffs, catalog houses -> procedural houses), idempotent', async () => {
    await db.delete(dataMigrations);
    const t = new Date(1_700_000_000_000);
    const v2 = blankMap({ id: 'old', name: 'Old', width: 20, height: 20, cellSize: 1 });
    const { cliffHeight: _c, openEdges: _o, killZ: _k, houses: _h, ...rest } = v2;
    const v1 = { ...rest, format: 1, walls: v2.walls.map((r) => r.replace(/\^/g, '#')), objects: [{ type: 'house', x: 10, y: 10, rot: 0 }] };
    const [row] = await db.insert(mapVersions).values({ mapId: 'old', json: v1 as never, comment: '', createdAt: t, updatedAt: t }).returning();
    const reports = await runDataMigrations(db, url);
    expect(reports.find((r) => r.id === '0007_maps_14')!.changed).toBe(1);
    const [m] = await db.select().from(mapVersions).where(eq(mapVersions.id, row!.id));
    expect(m!.json.format).toBe(2);
    expect(m!.json.walls[0]).toBe('^'.repeat(20));
    expect(m!.json.objects).toEqual([]);
    expect(m!.json.houses).toMatchObject([{ x: 6, y: 6, w: 8, h: 8, style: 'hata' }]);
    await db.delete(dataMigrations);
    const again = await runDataMigrations(db, url);
    expect(again.find((r) => r.id === '0007_maps_14')!.changed).toBe(0);
  });
});

describe('data migration 0003_hulls_10b', () => {
  /** Pre-10b rows: a 10a balance version, a match on medium, an account with the heavy hull at M2 and the light one. */
  async function seed(): Promise<number> {
    await db.delete(configVersions);
    await db.delete(dataMigrations);
    const t = new Date(1_700_000_000_000);
    const c = preHulls(createDefaultConfig());
    c.hulls.heavy!.maxHp = 333;
    await db.insert(configVersions).values([{ id: 1, json: c, comment: '10a', createdAt: t, publishedAt: t, isActive: true }]);
    const [u] = await db
      .insert(users)
      .values({ login: 'old', name: 'Old', role: 'player', passwordHash: 'x', garage: { hullId: 'heavy', weaponId: 'vii' }, createdAt: t })
      .returning();
    await db.insert(ownedItems).values([
      { userId: u!.id, kind: 'hull', itemId: 'heavy', price: 150, createdAt: t },
      { userId: u!.id, kind: 'hull', itemId: 'light', price: 0, createdAt: t },
      { userId: u!.id, kind: 'weapon', itemId: 'vii', price: 260, createdAt: t },
    ]);
    await db.insert(itemMods).values({ userId: u!.id, kind: 'hull', itemId: 'heavy', level: 2, updatedAt: t });
    const [m] = await db
      .insert(matches)
      .values({
        key: 'k3', roomId: 'r', battleName: 'b', mapId: 'sandbox', mode: 'tdm', seed: 1, botDifficulty: 'normal',
        settings: {} as never, durationMs: 1000, winner: 0, score0: 1, score1: 0, balanceVersion: 1, configHash: 'h', endedAt: t,
      })
      .returning();
    const seg = (hullId: string) => ({ hullId, weaponId: 'vii', playedMs: 500, kills: 1, deaths: 0, damage: 10, healing: 0, shots: 2, hits: 1 });
    await db.insert(matchPlayers).values({
      matchId: m!.id, accountId: u!.id, name: 'Old', bot: false, team: 0, hullId: 'medium', weaponId: 'vii',
      kills: 1, deaths: 0, damage: 10, healing: 0, shots: 2, hits: 1, score: 3, playedMs: 1000,
      loadouts: [seg('medium'), seg('heavy')] as never,
    });
    return u!.id;
  }

  it('renames hulls in every version (values kept, 4 new hulls added), matches, garages, owned items and mods; backup', async () => {
    const uid = await seed();
    const reports = await runDataMigrations(db, url);
    const r = reports.find((x) => x.id === '0003_hulls_10b')!;
    expect(r.backup).toMatch(/pre-0003_hulls_10b\.db$/);
    const [row] = await db.select().from(configVersions);
    const c = row!.json;
    expect(parseGameConfig(c).ok).toBe(true);
    expect(Object.keys(c.hulls)).toEqual(Object.keys(HULLS));
    expect([c.hulls.velet!.name, c.hulls.velet!.maxHp]).toEqual([HULLS.velet!.name, 333]);
    expect(c.hulls.otaman!.turretMountX).toBe(HULLS.otaman!.turretMountX);
    // the unlock schedule follows the built-in one for all 15 items
    expect(c.weapons.zmii!.mods.map((m) => [m.rankRequired, m.price])).toEqual(WEAPONS.zmii!.mods.map((m) => [m.rankRequired, m.price]));
    expect(c.hulls.velet!.mods.map((m) => m.price)).toEqual(HULLS.velet!.mods.map((m) => m.price));
    const [p] = await db.select().from(matchPlayers);
    expect([p!.hullId, ...p!.loadouts.map((l) => l.hullId)]).toEqual(['kharakternyk', 'kharakternyk', 'velet']);
    const [u] = await db.select().from(users).where(eq(users.id, uid));
    expect(u!.garage).toEqual({ hullId: 'velet', weaponId: 'vii' });
    const owned = await db.select().from(ownedItems).where(eq(ownedItems.userId, uid));
    expect(owned.map((o) => `${o.kind}:${o.itemId}`).sort()).toEqual(['hull:velet', 'hull:vovkulaka', 'weapon:vii']);
    const mods = await db.select().from(itemMods).where(eq(itemMods.userId, uid));
    expect(mods.map((m) => [m.itemId, m.level])).toEqual([['velet', 2]]);
  });

  it('is idempotent, also when forced after 0002 re-ran', async () => {
    await seed();
    await runDataMigrations(db, url);
    const snap = async () => ({ c: await db.select().from(configVersions), o: await db.select().from(ownedItems), m: await db.select().from(itemMods), u: await db.select().from(users) });
    const before = await snap();
    await db.delete(dataMigrations);
    const reports = await runDataMigrations(db, url);
    expect(reports.find((x) => x.id === '0003_hulls_10b')!.changed).toBe(0);
    expect(await snap()).toEqual(before);
  });
});
