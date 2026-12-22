import { blankMap, BUILTIN_MAPS, checkMap, HULLS, mapErrors, mapsEqual, mapThumbnail, parseMapData, type HullConfig, type MapData, type VersionedMap } from '@tanks/shared';
import { and, desc, eq, isNotNull, isNull } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { mapVersions, type MapVersion } from '@/db/schema';
import { encodePng, pngDataUrl } from './png';
import { verifyGameToken } from './tokens';
import { getUser } from './users';
import { getActive, MAX_COMMENT, type Result } from './versions';

/**
 * Map versions (stage 13a), data layer without Next.js: per map one draft →
 * publish → rollback, like the balance. Every write validates with the shared
 * map schema against the active balance's hulls (levels "from a hull").
 */

const cleanComment = (raw: unknown) => (typeof raw === 'string' ? raw.trim().slice(0, MAX_COMMENT) : '');

/** First run: every built-in map becomes a published, active version. */
export async function seedMapsIfEmpty(db: Db): Promise<void> {
  const any = await db.select({ id: mapVersions.id }).from(mapVersions).limit(1);
  if (any.length) return;
  const now = new Date();
  for (const map of Object.values(BUILTIN_MAPS)) {
    await db.insert(mapVersions).values({ mapId: map.id, json: map, comment: 'Built-in map', createdAt: now, updatedAt: now, publishedAt: now, isActive: true, thumb: mapThumbUrl(map, HULLS) });
  }
}

async function hulls(db: Db) {
  return (await getActive(db)).json.hulls;
}

/** Top-view PNG of a map as a data URL (stored with each published version, stage 13b). */
export function mapThumbUrl(map: MapData, hullTable: Record<string, HullConfig>): string {
  const t = mapThumbnail(map, hullTable);
  return pngDataUrl(encodePng(t.width, t.height, t.rgba));
}

/**
 * Stage 13b checks that block publishing (open edge, broken / steep ramps,
 * spawn room, objects in zones, unreachable ground), against the active
 * balance. Warnings never block.
 */
export async function publishErrors(db: Db, map: MapData): Promise<string[]> {
  const active = (await getActive(db)).json;
  return mapErrors(checkMap(map, active.hulls, { dropClearance: active.drops.clearance })).map((i) => i.message);
}

/** Validates against the active hulls; ids must stay lowercase slugs. */
export async function validateMap(db: Db, input: unknown): Promise<Result<MapData>> {
  const r = parseMapData(input, await hulls(db));
  return r.ok ? { ok: true, value: r.map } : { ok: false, error: 'The map is invalid', errors: r.errors };
}

export interface MapSummary {
  mapId: string;
  name: string;
  battle: boolean;
  width: number;
  height: number;
  /** Active version id, null = archived. */
  active: number | null;
  hasDraft: boolean;
  draftUpdatedAt: Date | null;
  publishedAt: Date | null;
}

/** Every map ever saved, by name. */
export async function listMapSummaries(db: Db): Promise<MapSummary[]> {
  const rows = await db.select().from(mapVersions).orderBy(desc(mapVersions.id));
  const by = new Map<string, MapSummary>();
  for (const r of rows) {
    let s = by.get(r.mapId);
    if (!s) {
      // newest row first: the draft if there is one, else the newest published
      s = { mapId: r.mapId, name: r.json.name, battle: r.json.battle, width: r.json.width, height: r.json.height, active: null, hasDraft: false, draftUpdatedAt: null, publishedAt: null };
      by.set(r.mapId, s);
    }
    if (!r.publishedAt) {
      s.hasDraft = true;
      s.draftUpdatedAt = r.updatedAt;
    }
    if (r.isActive) {
      s.active = r.id;
      s.publishedAt = r.publishedAt;
    }
  }
  return [...by.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export async function getMapDraft(db: Db, mapId: string): Promise<MapVersion | null> {
  const [row] = await db.select().from(mapVersions).where(and(eq(mapVersions.mapId, mapId), isNull(mapVersions.publishedAt))).limit(1);
  return row ?? null;
}

export async function getActiveMap(db: Db, mapId: string): Promise<MapVersion | null> {
  const [row] = await db.select().from(mapVersions).where(and(eq(mapVersions.mapId, mapId), eq(mapVersions.isActive, true))).limit(1);
  return row ?? null;
}

/** Published versions of a map, newest first. */
export async function listMapVersions(db: Db, mapId: string): Promise<MapVersion[]> {
  return db.select().from(mapVersions).where(and(eq(mapVersions.mapId, mapId), isNotNull(mapVersions.publishedAt))).orderBy(desc(mapVersions.id));
}

/** What the editor opens: the draft, else the active version, else the newest published one. */
export async function getMapForEdit(db: Db, mapId: string): Promise<MapVersion | null> {
  return (await getMapDraft(db, mapId)) ?? (await getActiveMap(db, mapId)) ?? (await listMapVersions(db, mapId))[0] ?? null;
}

async function mapExists(db: Db, mapId: string): Promise<boolean> {
  return (await db.select({ id: mapVersions.id }).from(mapVersions).where(eq(mapVersions.mapId, mapId)).limit(1)).length > 0;
}

/** Creates or replaces the map's draft (autosave). The id inside the JSON names the map. */
export async function saveMapDraft(db: Db, input: unknown): Promise<Result<MapVersion>> {
  const v = await validateMap(db, input);
  if (!v.ok) return v;
  const map = v.value;
  const now = new Date();
  const draft = await getMapDraft(db, map.id);
  const [row] = draft
    ? await db.update(mapVersions).set({ json: map, updatedAt: now }).where(eq(mapVersions.id, draft.id)).returning()
    : await db.insert(mapVersions).values({ mapId: map.id, json: map, createdAt: now, updatedAt: now }).returning();
  return { ok: true, value: row! };
}

/** A new map (blank, outer walls) as a draft; the id must be new. */
export async function createMap(db: Db, o: { id: string; name: string; width: number; height: number; cellSize: number }): Promise<Result<MapVersion>> {
  if (await mapExists(db, o.id)) return { ok: false, error: `A map with id '${o.id}' already exists` };
  return saveMapDraft(db, blankMap(o));
}

/** Import from a JSON file: becomes the map's draft (a new map or a new draft of an existing one). */
export async function importMap(db: Db, text: string): Promise<Result<MapVersion>> {
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch {
    return { ok: false, error: 'Not a JSON file' };
  }
  return saveMapDraft(db, input);
}

export async function discardMapDraft(db: Db, mapId: string): Promise<void> {
  await db.delete(mapVersions).where(and(eq(mapVersions.mapId, mapId), isNull(mapVersions.publishedAt)));
}

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

async function activate(tx: Tx, mapId: string, id: number, publishedAt: Date, comment: string): Promise<void> {
  await tx.update(mapVersions).set({ isActive: false }).where(and(eq(mapVersions.mapId, mapId), eq(mapVersions.isActive, true)));
  await tx.update(mapVersions).set({ isActive: true, publishedAt, comment }).where(eq(mapVersions.id, id));
}

/** Draft → active version of its map. Refuses an empty comment and a draft equal to the active map. */
export async function publishMapDraft(db: Db, mapId: string, commentRaw: unknown): Promise<Result<MapVersion>> {
  const comment = cleanComment(commentRaw);
  if (!comment) return { ok: false, error: 'A comment is required to publish' };
  const draft = await getMapDraft(db, mapId);
  if (!draft) return { ok: false, error: 'There is no draft to publish' };
  const v = await validateMap(db, draft.json);
  if (!v.ok) return v.errors ? { ok: false, error: 'The draft is invalid', errors: v.errors } : v;
  const blocked = await publishErrors(db, v.value);
  if (blocked.length) return { ok: false, error: 'The map has errors: fix them before publishing', errors: blocked };
  const active = await getActiveMap(db, mapId);
  if (active && mapsEqual(active.json, v.value)) return { ok: false, error: 'The draft equals the active version' };
  const now = new Date();
  const thumb = mapThumbUrl(v.value, await hulls(db));
  await db.transaction(async (tx) => {
    await tx.update(mapVersions).set({ thumb }).where(eq(mapVersions.id, draft.id));
    await activate(tx, mapId, draft.id, now, comment);
  });
  return { ok: true, value: { ...draft, comment, isActive: true, publishedAt: now, thumb } };
}

/** Publishes a copy of an older version of the same map as a new version (append-only history). */
export async function rollbackMap(db: Db, id: number, commentRaw?: unknown): Promise<Result<MapVersion>> {
  const [target] = await db.select().from(mapVersions).where(and(eq(mapVersions.id, id), isNotNull(mapVersions.publishedAt))).limit(1);
  if (!target) return { ok: false, error: `Map version ${id} does not exist or was never published` };
  if (target.isActive) return { ok: false, error: `Map version ${id} is already active` };
  const v = await validateMap(db, target.json);
  if (!v.ok) return { ok: false, error: `Map version ${id} no longer validates`, errors: v.errors };
  const hullTable = await hulls(db);
  const comment = (cleanComment(commentRaw) || `Rollback to v${id}${target.comment ? `: ${target.comment}` : ''}`).slice(0, MAX_COMMENT);
  const now = new Date();
  const row = await db.transaction(async (tx) => {
    const [created] = await tx
      .insert(mapVersions)
      .values({ mapId: target.mapId, json: v.value, comment, createdAt: now, updatedAt: now, publishedAt: now, isActive: false, thumb: target.thumb ?? mapThumbUrl(v.value, hullTable) })
      .returning();
    await activate(tx, target.mapId, created!.id, now, comment);
    return { ...created!, isActive: true };
  });
  return { ok: true, value: row };
}

/** Takes a map out of new battles (its versions stay; a rollback brings it back). Keeps at least one battle map. */
export async function archiveMap(db: Db, mapId: string): Promise<Result<null>> {
  const active = await getActiveMap(db, mapId);
  if (!active) return { ok: false, error: `Map '${mapId}' is not published` };
  const others = (await activeMapsForServer(db)).maps.filter((m) => m.map.id !== mapId && m.map.battle);
  if (active.json.battle && others.length === 0) return { ok: false, error: 'The last battle map cannot be archived' };
  await db.update(mapVersions).set({ isActive: false }).where(eq(mapVersions.id, active.id));
  return { ok: true, value: null };
}

/** What the game server pulls: every active map with its version (row id). */
export async function activeMapsForServer(db: Db): Promise<{ maps: VersionedMap[] }> {
  const rows = await db.select().from(mapVersions).where(eq(mapVersions.isActive, true)).orderBy(mapVersions.mapId);
  return { maps: rows.map((r) => (r.thumb ? { version: r.id, map: r.json, thumb: r.thumb } : { version: r.id, map: r.json })) };
}

export type TestDriveResult = { ok: true; map: MapData } | { ok: false; status: 400 | 401 | 403 | 404; error: string };

/**
 * Test drive / 3D preview (stage 13b): the game asks for a map's draft with
 * the player's game token. Admin accounts only; a map without a draft gives
 * its active (or newest published) version. Drafts are never served to
 * anyone else, nor offered to battles.
 */
export async function mapForTestDrive(db: Db, token: unknown, mapId: unknown, secret: string, nowMs: number): Promise<TestDriveResult> {
  const id = verifyGameToken(token, secret, nowMs);
  const user = id === null ? null : await getUser(db, id);
  if (!user) return { ok: false, status: 401, error: 'Sign in first' };
  if (user.role !== 'admin') return { ok: false, status: 403, error: 'Only admins can open map drafts' };
  if (typeof mapId !== 'string' || !/^[a-z0-9][a-z0-9-]{0,31}$/.test(mapId)) return { ok: false, status: 400, error: 'Bad map id' };
  const row = await getMapForEdit(db, mapId);
  if (!row) return { ok: false, status: 404, error: `No map '${mapId}'` };
  return { ok: true, map: row.json };
}
