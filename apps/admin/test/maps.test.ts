import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { BUILTIN_MAPS, mapToJson, type MapData } from '@tanks/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { prepareDb, type Db } from '@/db/client';
import {
  activeMapsForServer,
  archiveMap,
  createMap,
  discardMapDraft,
  getMapDraft,
  getMapForEdit,
  importMap,
  listMapSummaries,
  listMapVersions,
  mapForTestDrive,
  publishMapDraft,
  rollbackMap,
  saveMapDraft,
} from '@/lib/maps';
import { createGameToken } from '@/lib/tokens';
import { createUser } from '@/lib/users';

const MIGRATIONS = path.resolve(import.meta.dirname, '../drizzle');
let dir: string;
let db: Db;

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'tanks-admin-maps-'));
  db = await prepareDb(`file:${path.join(dir, 'test.db').replaceAll('\\', '/')}`, MIGRATIONS);
});
afterEach(() => {
  db.$client.close();
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    // Windows may hold the SQLite file a little longer.
  }
});

const sandbox = (): MapData => JSON.parse(JSON.stringify(BUILTIN_MAPS.sandbox)) as MapData;
const served = async () => Object.fromEntries((await activeMapsForServer(db)).maps.map((m) => [m.map.id, m]));

describe('map versions', () => {
  it('first run: the built-in maps are published and served', async () => {
    const maps = await served();
    expect(Object.keys(maps).sort()).toEqual(['arena', 'sandbox']);
    expect(maps.sandbox!.map).toEqual(BUILTIN_MAPS.sandbox);
    expect(maps.sandbox!.version).toBeGreaterThan(0);
    const list = await listMapSummaries(db);
    expect(list.map((s) => [s.mapId, s.active !== null, s.hasDraft])).toEqual([
      ['arena', true, false],
      ['sandbox', true, false],
    ]);
  });

  it('draft -> publish -> rollback; the server always sees the active version', async () => {
    const v1 = (await served()).sandbox!.version;
    const edited = { ...sandbox(), name: 'Пісочниця 2', objects: [] };
    expect((await saveMapDraft(db, edited)).ok).toBe(true);
    // autosave replaces the same draft row
    const d1 = (await getMapDraft(db, 'sandbox'))!;
    await saveMapDraft(db, { ...edited, description: 'v2' });
    expect((await getMapDraft(db, 'sandbox'))!.id).toBe(d1.id);
    expect((await served()).sandbox!.version).toBe(v1); // a draft is not live

    expect(await publishMapDraft(db, 'sandbox', '  ')).toMatchObject({ ok: false, error: /comment/ });
    const pub = await publishMapDraft(db, 'sandbox', 'No houses');
    expect(pub.ok).toBe(true);
    const v2 = (await served()).sandbox!;
    expect(v2.version).toBeGreaterThan(v1);
    expect(v2.map.name).toBe('Пісочниця 2');
    expect(await getMapDraft(db, 'sandbox')).toBeNull();

    // the same content again is refused
    await saveMapDraft(db, v2.map);
    expect(await publishMapDraft(db, 'sandbox', 'again')).toMatchObject({ ok: false, error: /equals the active/ });
    await discardMapDraft(db, 'sandbox');

    const rb = await rollbackMap(db, v1);
    expect(rb.ok).toBe(true);
    const v3 = (await served()).sandbox!;
    expect(v3.version).toBeGreaterThan(v2.version); // history only grows
    expect(v3.map).toEqual(BUILTIN_MAPS.sandbox);
    expect((await listMapVersions(db, 'sandbox')).map((r) => r.comment)[0]).toMatch(/Rollback to v/);
    // other maps untouched
    expect((await served()).arena!.map).toEqual(BUILTIN_MAPS.arena);
  });

  it('refuses invalid maps with the schema errors', async () => {
    const r = await saveMapDraft(db, { ...sandbox(), ramps: [{ x: 1, y: 1, w: 2, h: 2, dir: 'N', from: 1, to: 1 }] });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors?.join()).toMatch(/same level/);
    expect(await getMapDraft(db, 'sandbox')).toBeNull();
  });

  it('new map: blank with outer walls, as a draft; ids are unique', async () => {
    const r = await createMap(db, { id: 'valley', name: 'Долина', width: 60, height: 40, cellSize: 1 });
    expect(r.ok).toBe(true);
    const m = (await getMapForEdit(db, 'valley'))!.json;
    expect([m.width, m.height, m.cellSize]).toEqual([60, 40, 1]);
    expect(m.walls[0]).toBe('^'.repeat(60));
    expect(m.walls[20]).toBe('^' + '.'.repeat(58) + '^');
    expect((await createMap(db, { id: 'valley', name: 'x', width: 20, height: 20, cellSize: 1 })).ok).toBe(false);
    expect((await served()).valley).toBeUndefined();
    expect((await publishMapDraft(db, 'valley', 'First')).ok).toBe(true);
    expect((await served()).valley!.map.name).toBe('Долина');
  });

  it('publishing: map errors block it, a published version gets a PNG thumbnail', async () => {
    const broken = sandbox();
    broken.walls[0] = '.' + broken.walls[0]!.slice(1); // a gap in the outer wall
    expect((await saveMapDraft(db, broken)).ok).toBe(true); // drafts may be broken
    const r = await publishMapDraft(db, 'sandbox', 'Gap');
    expect(r).toMatchObject({ ok: false, error: /errors/ });
    expect(r.ok ? [] : r.errors).toEqual([expect.stringMatching(/not closed by cliffs/)]);

    await saveMapDraft(db, { ...sandbox(), name: 'Fixed' });
    expect((await publishMapDraft(db, 'sandbox', 'Fixed')).ok).toBe(true);
    const thumb = (await served()).sandbox!.thumb!;
    expect(thumb).toMatch(/^data:image\/png;base64,/);
    const png = Buffer.from(thumb.split(',')[1]!, 'base64');
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    // 78×78 cells at 2 px per cell
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([156, 156]);
    // seeded built-ins have one too
    expect((await served()).arena!.thumb).toMatch(/^data:image\/png/);
  });

  it('test drive: an admin token gets the draft, a player is refused', async () => {
    const admin = await createUser(db, { login: 'boss', name: 'Boss', role: 'admin', password: 'secret-1' });
    const player = await createUser(db, { login: 'friend', name: 'Friend', role: 'player', password: 'secret-2' });
    if (!admin.ok || !player.ok) throw new Error('users');
    await saveMapDraft(db, { ...sandbox(), name: 'Draft name' });
    const now = Date.now();
    const asAdmin = await mapForTestDrive(db, createGameToken('s', admin.value.id, now), 'sandbox', 's', now);
    expect(asAdmin.ok && asAdmin.map.name).toBe('Draft name'); // the draft, not the active version
    expect(await mapForTestDrive(db, createGameToken('s', player.value.id, now), 'sandbox', 's', now)).toMatchObject({ ok: false, status: 403 });
    expect(await mapForTestDrive(db, 'forged', 'sandbox', 's', now)).toMatchObject({ ok: false, status: 401 });
    expect(await mapForTestDrive(db, createGameToken('s', admin.value.id, now), 'nope', 's', now)).toMatchObject({ ok: false, status: 404 });
    // no draft: the active version
    await discardMapDraft(db, 'sandbox');
    const active = await mapForTestDrive(db, createGameToken('s', admin.value.id, now), 'sandbox', 's', now);
    expect(active.ok && active.map.name).toBe(BUILTIN_MAPS.sandbox!.name);
  });

  it('export -> import gives the identical map', async () => {
    const json = mapToJson(BUILTIN_MAPS.sandbox!);
    const r = await importMap(db, json);
    expect(r.ok).toBe(true);
    expect(mapToJson((await getMapDraft(db, 'sandbox'))!.json)).toBe(json);
    expect((await importMap(db, '{nope')).ok).toBe(false);
  });

  it('archive takes a map out of new battles, a rollback brings it back; the last battle map stays', async () => {
    const v = (await served()).arena!.version;
    expect((await archiveMap(db, 'arena')).ok).toBe(true);
    expect((await served()).arena).toBeUndefined();
    expect(await archiveMap(db, 'sandbox')).toMatchObject({ ok: false, error: /last battle map/ });
    expect((await rollbackMap(db, v)).ok).toBe(true);
    expect((await served()).arena!.map).toEqual(BUILTIN_MAPS.arena);
  });
});
