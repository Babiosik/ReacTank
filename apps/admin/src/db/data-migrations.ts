import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { migrateConfigJson, renameWeaponId, type SegmentRow } from '@tanks/shared';
import { eq } from 'drizzle-orm';
import type { Db } from './client';
import { configVersions, dataMigrations, matchPlayers, users, type Garage } from './schema';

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

export const DATA_MIGRATIONS: readonly DataMigration[] = [turretRename];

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
