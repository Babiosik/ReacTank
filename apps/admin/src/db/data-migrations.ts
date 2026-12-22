import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { builtInUnlocks, createDefaultConfig, migrateConfigJson, migrateEconomy10a, migrateOwnPatterns12, migratePaintPatterns12, renameHullId, renameWeaponId, upgradeMapData, withConfigDefaults, type MapData, type SegmentRow } from '@tanks/shared';
import { settleRankRewards } from '@/lib/economy';
import { and, eq } from 'drizzle-orm';
import type { Db } from './client';
import { configVersions, dataMigrations, itemMods, mapVersions, matchPlayers, ownedItems, users, type Garage } from './schema';

/**
 * Data migrations: rewrites of stored JSON / ids that a SQL migration cannot
 * express. Each runs once (recorded in `data_migrations`), inside one
 * transaction, after an automatic backup of a file database that holds data.
 * Every step is idempotent on its own, so a re-run changes nothing either.
 */
interface DataMigration {
  id: string;
  run(tx: Tx): Promise<number>;
}

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** Stage 8.0: turret ids / names / sounds renamed (aliases in @tanks/shared `config/legacy.ts`). */
const turretRename: DataMigration = {
  id: '0001_turret_rename',
  async run(tx) {
    let changed = 0;
    // every balance version, historical ones too: a rollback must give the new ids
    for (const row of await tx.select({ id: configVersions.id, json: configVersions.json }).from(configVersions)) {
      const json = migrateConfigJson(row.json);
      if (json === row.json) continue;
      await tx.update(configVersions).set({ json }).where(eq(configVersions.id, row.id));
      changed++;
    }
    // match history: main loadout + loadout segments (per-version turret stats read these)
    const players = await tx
      .select({ id: matchPlayers.id, weaponId: matchPlayers.weaponId, loadouts: matchPlayers.loadouts })
      .from(matchPlayers);
    for (const p of players) {
      const weaponId = renameWeaponId(p.weaponId);
      let segChanged = false;
      const loadouts = (p.loadouts ?? []).map((s: SegmentRow) => {
        const id = renameWeaponId(s.weaponId);
        if (id === s.weaponId) return s;
        segChanged = true;
        return { ...s, weaponId: id };
      });
      if (weaponId === p.weaponId && !segChanged) continue;
      await tx.update(matchPlayers).set({ weaponId, loadouts }).where(eq(matchPlayers.id, p.id));
      changed++;
    }
    // account garages (player settings hold no turret ids)
    for (const u of await tx.select({ id: users.id, garage: users.garage }).from(users)) {
      if (!u.garage || typeof u.garage.weaponId !== 'string') continue;
      const weaponId = renameWeaponId(u.garage.weaponId);
      if (weaponId === u.garage.weaponId) continue;
      const garage: Garage = { ...u.garage, weaponId };
      await tx.update(users).set({ garage }).where(eq(users.id, u.id));
      changed++;
    }
    return changed;
  },
};

/**
 * Stage 10a: 32 ranks and the new unlock order. Every stored balance version
 * gets the new rank table and the built-in unlock ranks / prices (stats are
 * kept; XP is kept, so ranks are simply recomputed from it). The light hull
 * used to be free from rank 1 and now costs crystals: every existing account
 * keeps it as an owned item (price 0).
 */
const economy10a: DataMigration = {
  id: '0002_ranks_10a',
  async run(tx) {
    let changed = 0;
    for (const row of await tx.select({ id: configVersions.id, json: configVersions.json }).from(configVersions)) {
      const json = migrateEconomy10a(row.json);
      if (json === row.json) continue;
      await tx.update(configVersions).set({ json }).where(eq(configVersions.id, row.id));
      changed++;
    }
    const now = new Date();
    for (const u of await tx.select({ id: users.id }).from(users)) {
      const r = await tx
        .insert(ownedItems)
        // the old light hull, under its stage 10b id (a forced re-run must not bring the old id back)
        .values({ userId: u.id, kind: 'hull', itemId: renameHullId('light'), price: 0, createdAt: now })
        .onConflictDoNothing()
        .returning({ id: ownedItems.id });
      changed += r.length;
    }
    return changed;
  },
};

/**
 * Stage 10b: hulls light / medium / heavy -> vovkulaka / kharakternyk / velet
 * (aliases in @tanks/shared `config/legacy-ids.ts`) and four new hulls in
 * every stored balance version, plus the built-in unlock schedule for 15
 * items (modification ranks / prices moved); match history (hull +
 * segments), garages, owned items and modification levels follow.
 */
const hulls10b: DataMigration = {
  id: '0003_hulls_10b',
  async run(tx) {
    let changed = 0;
    for (const row of await tx.select({ id: configVersions.id, json: configVersions.json }).from(configVersions)) {
      const renamed = migrateConfigJson(row.json) as unknown as Record<string, unknown>;
      const next = { ...renamed, ...builtInUnlocks(renamed) };
      if (JSON.stringify(next) === JSON.stringify(row.json)) continue;
      const json = next as unknown as typeof row.json;
      await tx.update(configVersions).set({ json }).where(eq(configVersions.id, row.id));
      changed++;
    }
    const players = await tx.select({ id: matchPlayers.id, hullId: matchPlayers.hullId, loadouts: matchPlayers.loadouts }).from(matchPlayers);
    for (const p of players) {
      const hullId = renameHullId(p.hullId);
      let segChanged = false;
      const loadouts = (p.loadouts ?? []).map((s: SegmentRow) => {
        const id = renameHullId(s.hullId);
        if (id === s.hullId) return s;
        segChanged = true;
        return { ...s, hullId: id };
      });
      if (hullId === p.hullId && !segChanged) continue;
      await tx.update(matchPlayers).set({ hullId, loadouts }).where(eq(matchPlayers.id, p.id));
      changed++;
    }
    for (const u of await tx.select({ id: users.id, garage: users.garage }).from(users)) {
      if (!u.garage || typeof u.garage.hullId !== 'string') continue;
      const hullId = renameHullId(u.garage.hullId);
      if (hullId === u.garage.hullId) continue;
      const garage: Garage = { ...u.garage, hullId };
      await tx.update(users).set({ garage }).where(eq(users.id, u.id));
      changed++;
    }
    // owned hulls and their modification levels; a row already under the new id wins (keeps the higher level)
    for (const r of await tx.select().from(ownedItems).where(eq(ownedItems.kind, 'hull'))) {
      const itemId = renameHullId(r.itemId);
      if (itemId === r.itemId) continue;
      const [dup] = await tx.select({ id: ownedItems.id }).from(ownedItems).where(and(eq(ownedItems.userId, r.userId), eq(ownedItems.kind, 'hull'), eq(ownedItems.itemId, itemId)));
      if (dup) await tx.delete(ownedItems).where(eq(ownedItems.id, r.id));
      else await tx.update(ownedItems).set({ itemId }).where(eq(ownedItems.id, r.id));
      changed++;
    }
    for (const r of await tx.select().from(itemMods).where(eq(itemMods.kind, 'hull'))) {
      const itemId = renameHullId(r.itemId);
      if (itemId === r.itemId) continue;
      const [dup] = await tx.select().from(itemMods).where(and(eq(itemMods.userId, r.userId), eq(itemMods.kind, 'hull'), eq(itemMods.itemId, itemId)));
      if (dup) {
        if (r.level > dup.level) await tx.update(itemMods).set({ level: r.level }).where(eq(itemMods.id, dup.id));
        await tx.delete(itemMods).where(eq(itemMods.id, r.id));
      } else await tx.update(itemMods).set({ itemId }).where(eq(itemMods.id, r.id));
      changed++;
    }
    return changed;
  },
};

/** Stage 12: the three plain paints (Калина, Козацька ніч, Соняшник) get their patterns in every stored balance version. */
const paintPatterns12: DataMigration = {
  id: '0004_paint_patterns_12',
  async run(tx) {
    let changed = 0;
    for (const row of await tx.select({ id: configVersions.id, json: configVersions.json }).from(configVersions)) {
      const json = migratePaintPatterns12(row.json);
      if (json === row.json) continue;
      await tx.update(configVersions).set({ json }).where(eq(configVersions.id, row.id));
      changed++;
    }
    return changed;
  },
};

/** Stage 12 rework: the paints on borrowed stripy variants (kovyla, burevii, hrim) move to their own patterns. */
const ownPatterns12: DataMigration = {
  id: '0005_own_patterns_12',
  async run(tx) {
    let changed = 0;
    for (const row of await tx.select({ id: configVersions.id, json: configVersions.json }).from(configVersions)) {
      const json = migrateOwnPatterns12(row.json);
      if (json === row.json) continue;
      await tx.update(configVersions).set({ json }).where(eq(configVersions.id, row.id));
      changed++;
    }
    return changed;
  },
};

/**
 * Stage 12a: rank rewards. XP stays; the rank follows it under the active
 * ladder; every account is paid the rewards of the ranks it already holds,
 * once (users.rank_paid starts at 1, settleRankRewards moves it up).
 */
const rankRewards12a: DataMigration = {
  id: '0006_rank_rewards_12a',
  async run(tx) {
    const [active] = await tx.select({ json: configVersions.json }).from(configVersions).where(eq(configVersions.isActive, true)).limit(1);
    const progression = (active ? withConfigDefaults(active.json) : createDefaultConfig()).progression;
    const now = new Date();
    let changed = 0;
    for (const u of await tx.select({ id: users.id }).from(users)) {
      if ((await settleRankRewards(tx, u.id, progression, now)).length) changed++;
    }
    return changed;
  },
};

/**
 * Stage 14: map format 2. Every stored map version (drafts, published, history)
 * is upgraded like a format 1 file on parse: outer ring walls -> cliffs,
 * catalog houses -> procedural houses, new fields with defaults.
 */
const maps14: DataMigration = {
  id: '0007_maps_14',
  async run(tx) {
    let changed = 0;
    for (const row of await tx.select({ id: mapVersions.id, json: mapVersions.json }).from(mapVersions)) {
      const json = upgradeMapData(row.json);
      if (json === row.json) continue;
      await tx.update(mapVersions).set({ json: json as MapData }).where(eq(mapVersions.id, row.id));
      changed++;
    }
    return changed;
  },
};

export const DATA_MIGRATIONS: readonly DataMigration[] = [turretRename, economy10a, hulls10b, paintPatterns12, ownPatterns12, rankRewards12a, maps14];

/** Local path of a `file:` database URL; null for memory / remote databases. */
function dbFile(url: string): string | null {
  if (!url.startsWith('file:') || url.includes(':memory:')) return null;
  return path.resolve(url.slice('file:'.length));
}

async function hasData(db: Db): Promise<boolean> {
  const [c] = await db.select({ id: configVersions.id }).from(configVersions).limit(1);
  const [m] = await db.select({ id: matchPlayers.id }).from(matchPlayers).limit(1);
  const [u] = await db.select({ id: users.id }).from(users).limit(1);
  return !!(c || m || u);
}

/**
 * Consistent copy of the database next to it: `<dir>/backups/<name>-<stamp>-pre-<migration>.db`
 * (VACUUM INTO works on the open connection, WAL included).
 */
async function backup(db: Db, file: string, migrationId: string, now: Date): Promise<string> {
  const dir = path.join(path.dirname(file), 'backups');
  mkdirSync(dir, { recursive: true });
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  let out = path.join(dir, `${path.basename(file, path.extname(file))}-${stamp}-pre-${migrationId}.db`);
  for (let i = 1; existsSync(out); i++) out = out.replace(/(-\d+)?\.db$/, `-${i}.db`);
  await db.$client.execute({ sql: 'VACUUM INTO ?', args: [out] });
  return out;
}

export interface DataMigrationReport {
  id: string;
  changed: number;
  backup: string;
}

/** Runs the pending data migrations; returns what ran (empty = nothing to do). */
export async function runDataMigrations(db: Db, url: string, list: readonly DataMigration[] = DATA_MIGRATIONS): Promise<DataMigrationReport[]> {
  const done = new Set((await db.select({ id: dataMigrations.id }).from(dataMigrations)).map((r) => r.id));
  const pending = list.filter((m) => !done.has(m.id));
  const report: DataMigrationReport[] = [];
  for (const m of pending) {
    const now = new Date();
    const file = dbFile(url);
    const backupFile = file && (await hasData(db)) ? await backup(db, file, m.id, now) : '';
    const changed = await db.transaction(async (tx) => {
      const n = await m.run(tx);
      await tx.insert(dataMigrations).values({ id: m.id, appliedAt: now, backup: backupFile }).onConflictDoNothing();
      return n;
    });
    report.push({ id: m.id, changed, backup: backupFile });
  }
  return report;
}
