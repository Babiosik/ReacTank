import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { type Client, createClient } from '@libsql/client';
import { drizzle, type LibSQLDatabase } from 'drizzle-orm/libsql';
import { migrate } from 'drizzle-orm/libsql/migrator';
import { env } from '@/lib/env';
import { seedAdmin } from '@/lib/users';
import { seedMapsIfEmpty } from '@/lib/maps';
import { seedIfEmpty } from '@/lib/versions';
import { runDataMigrations } from './data-migrations';
import * as schema from './schema';

export type Db = LibSQLDatabase<typeof schema> & { $client: Client };

const MIGRATIONS = path.join(process.cwd(), 'drizzle');

/** Opens a database (`file:./data/admin.db`, `file:/tmp/x.db`, `libsql://…`). */
export function openDb(url: string, authToken?: string): Db {
  if (url.startsWith('file:') && !url.includes(':memory:')) {
    mkdirSync(path.dirname(path.resolve(url.slice('file:'.length))), { recursive: true });
  }
  return drizzle(createClient({ url, authToken }), { schema });
}

/** Opens, migrates (SQL, then data migrations with a backup) and seeds (first version = the built-in config). */
export async function prepareDb(url: string, migrationsFolder = MIGRATIONS): Promise<Db> {
  const db = openDb(url);
  await migrate(db, { migrationsFolder });
  for (const r of await runDataMigrations(db, url)) {
    if (r.changed || r.backup) console.log(`[db] data migration ${r.id}: ${r.changed} rows${r.backup ? `, backup ${r.backup}` : ''}`);
  }
  await seedIfEmpty(db);
  await seedMapsIfEmpty(db);
  return db;
}

// One instance per server process (survives Next dev hot reloads).
const g = globalThis as typeof globalThis & { __tanksAdminDb?: Promise<Db> };

/** The app database, migrated and seeded (balance v1 + the first admin account). */
export function getDb(): Promise<Db> {
  g.__tanksAdminDb ??= prepareDb(process.env.DATABASE_URL ?? 'file:./data/admin.db')
    .then(async (db) => {
      await seedAdmin(db, env.adminLogin, env.password);
      return db;
    })
    .catch((err: unknown) => {
      g.__tanksAdminDb = undefined;
      throw err;
    });
  return g.__tanksAdminDb;
}
