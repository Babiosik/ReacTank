import { createDefaultConfig, diffConfigs, parseGameConfig, withConfigDefaults, type GameConfig } from '@tanks/shared';
import { and, desc, eq, isNotNull, isNull } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { configVersions, type ConfigVersion } from '@/db/schema';

/**
 * Balance version workflow (data layer, no Next.js): one draft → publish →
 * rollback to any earlier version. Every write validates with the shared Zod
 * schema, so the database never holds a config the game would reject.
 */

export type Result<T> = { ok: true; value: T } | { ok: false; error: string; errors?: string[] };

export const MAX_COMMENT = 200;

function cleanComment(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim().slice(0, MAX_COMMENT) : '';
}

/** First run: the built-in balance becomes version 1, published and active. */
export async function seedIfEmpty(db: Db): Promise<void> {
  const any = await db.select({ id: configVersions.id }).from(configVersions).limit(1);
  if (any.length) return;
  const now = new Date();
  await db.insert(configVersions).values({
    json: createDefaultConfig(),
    comment: 'Built-in defaults',
    createdAt: now,
    publishedAt: now,
    isActive: true,
  });
}

/** Rows saved before a schema field existed get its default (e.g. `scoring`). */
function upgrade(row: ConfigVersion): ConfigVersion {
  return { ...row, json: withConfigDefaults(row.json) };
}

export async function getActive(db: Db): Promise<ConfigVersion> {
  const [row] = await db.select().from(configVersions).where(eq(configVersions.isActive, true)).limit(1);
  if (!row) throw new Error('No active config version (database not seeded?)');
  return upgrade(row);
}

export async function getDraft(db: Db): Promise<ConfigVersion | null> {
  const [row] = await db.select().from(configVersions).where(isNull(configVersions.publishedAt)).limit(1);
  return row ? upgrade(row) : null;
}

/** Published versions, newest first. */
export async function listPublished(db: Db): Promise<ConfigVersion[]> {
  return (await db.select().from(configVersions).where(isNotNull(configVersions.publishedAt)).orderBy(desc(configVersions.id))).map(upgrade);
}

/** Creates or replaces the draft (validated; ids must match the game's). */
export async function saveDraft(db: Db, input: unknown): Promise<Result<ConfigVersion>> {
  const parsed = parseGameConfig(input);
  if (!parsed.ok) return { ok: false, error: 'The config is invalid', errors: parsed.errors };
  const draft = await getDraft(db);
  const [row] = draft
    ? await db.update(configVersions).set({ json: parsed.config }).where(eq(configVersions.id, draft.id)).returning()
    : await db.insert(configVersions).values({ json: parsed.config, createdAt: new Date() }).returning();
  return { ok: true, value: row! };
}

export async function discardDraft(db: Db): Promise<void> {
  await db.delete(configVersions).where(isNull(configVersions.publishedAt));
}

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** Makes `id` the only active version (call inside a transaction). */
async function activate(tx: Tx, id: number, publishedAt: Date, comment: string): Promise<void> {
  await tx.update(configVersions).set({ isActive: false }).where(eq(configVersions.isActive, true));
  await tx.update(configVersions).set({ isActive: true, publishedAt, comment }).where(eq(configVersions.id, id));
}

/** Draft → active version. Refuses an empty comment and a draft equal to the active config. */
export async function publishDraft(db: Db, commentRaw: unknown): Promise<Result<ConfigVersion>> {
  const comment = cleanComment(commentRaw);
  if (!comment) return { ok: false, error: 'A comment is required to publish' };
  const draft = await getDraft(db);
  if (!draft) return { ok: false, error: 'There is no draft to publish' };
  const parsed = parseGameConfig(draft.json);
  if (!parsed.ok) return { ok: false, error: 'The draft is invalid', errors: parsed.errors };
  const active = await getActive(db);
  if (diffConfigs(active.json, parsed.config).length === 0) return { ok: false, error: 'The draft equals the active version' };
  const now = new Date();
  await db.transaction((tx) => activate(tx, draft.id, now, comment));
  return { ok: true, value: { ...draft, comment, isActive: true, publishedAt: now } };
}

/**
 * Publishes a copy of an older published version as a new version (history
 * stays append-only; the game sees a new, higher version number).
 */
export async function rollbackTo(db: Db, id: number, commentRaw?: unknown): Promise<Result<ConfigVersion>> {
  const [target] = await db
    .select()
    .from(configVersions)
    .where(and(eq(configVersions.id, id), isNotNull(configVersions.publishedAt)))
    .limit(1);
  if (!target) return { ok: false, error: `Version ${id} does not exist or was never published` };
  const active = await getActive(db);
  if (active.id === id) return { ok: false, error: `Version ${id} is already active` };
  const parsed = parseGameConfig(target.json);
  if (!parsed.ok) return { ok: false, error: `Version ${id} no longer validates`, errors: parsed.errors };
  const comment = (cleanComment(commentRaw) || `Rollback to v${id}${target.comment ? `: ${target.comment}` : ''}`).slice(0, MAX_COMMENT);
  const now = new Date();
  const row = await db.transaction(async (tx) => {
    const [created] = await tx
      .insert(configVersions)
      .values({ json: parsed.config, comment, createdAt: now, publishedAt: now, isActive: false })
      .returning();
    await activate(tx, created!.id, now, comment);
    return { ...created!, isActive: true };
  });
  return { ok: true, value: row };
}

/** What the game server pulls: the active config and its version number. */
export async function activeForServer(db: Db): Promise<{ version: number; config: GameConfig }> {
  const a = await getActive(db);
  return { version: a.id, config: a.json };
}
