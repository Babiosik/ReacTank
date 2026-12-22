import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createDefaultConfig, DEFAULT_SCORING } from '@tanks/shared';
import { eq } from 'drizzle-orm';
import { configVersions } from '@/db/schema';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { prepareDb, type Db } from '@/db/client';
import { activeForServer, discardDraft, getActive, getDraft, listPublished, publishDraft, rollbackTo, saveDraft } from '@/lib/versions';

const MIGRATIONS = path.resolve(import.meta.dirname, '../drizzle');
let dir: string;
let db: Db;

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'tanks-admin-'));
  db = await prepareDb(`file:${path.join(dir, 'test.db').replaceAll('\\', '/')}`, MIGRATIONS);
});
afterEach(() => {
  db.$client.close();
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    // Windows may hold the SQLite file a little longer; the OS temp cleaner gets it.
  }
});

function tweaked(fn: (c: ReturnType<typeof createDefaultConfig>) => void) {
  const c = createDefaultConfig();
  fn(c);
  return c;
}

describe('config versions', () => {
  it('seeds version 1 = the built-in config, published and active', async () => {
    const active = await getActive(db);
    expect(active.id).toBe(1);
    expect(active.json).toEqual(createDefaultConfig());
    expect(active.publishedAt).toBeInstanceOf(Date);
    expect(await getDraft(db)).toBeNull();
    expect(await activeForServer(db)).toEqual({ version: 1, config: createDefaultConfig() });
  });

  it('keeps one draft, validates it and refuses pointless publishes', async () => {
    const bad = await saveDraft(db, tweaked((c) => (c.weapons.blud!.bounces = 99)));
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.errors?.[0]).toMatch(/weapons\.blud\.bounces/);

    expect((await saveDraft(db, createDefaultConfig())).ok).toBe(true);
    expect(await publishDraft(db, 'no-op')).toEqual({ ok: false, error: 'The draft equals the active version' });

    const a = await saveDraft(db, tweaked((c) => (c.hulls.vovkulaka!.maxHp = 150)));
    const b = await saveDraft(db, tweaked((c) => (c.hulls.vovkulaka!.maxHp = 160)));
    expect(a.ok && b.ok && a.value.id === b.value.id).toBe(true); // same draft row, replaced
    expect((await getDraft(db))!.json.hulls.vovkulaka!.maxHp).toBe(160);
    expect(await publishDraft(db, '   ')).toEqual({ ok: false, error: 'A comment is required to publish' });

    await discardDraft(db);
    expect(await getDraft(db)).toBeNull();
    expect(await publishDraft(db, 'x')).toEqual({ ok: false, error: 'There is no draft to publish' });
  });

  it('publish makes the draft the only active version; rollback brings back the old values', async () => {
    await saveDraft(db, tweaked((c) => (c.weapons.kotyhoroshko!.reloadMs = 800)));
    const pub = await publishDraft(db, 'Faster Kotyhoroshko');
    expect(pub.ok).toBe(true);
    const v2 = await getActive(db);
    expect([v2.id, v2.comment, v2.json.weapons.kotyhoroshko!.reloadMs]).toEqual([2, 'Faster Kotyhoroshko', 800]);
    expect(await getDraft(db)).toBeNull();

    await saveDraft(db, tweaked((c) => (c.weapons.kotyhoroshko!.reloadMs = 600)));
    await publishDraft(db, 'Even faster');
    expect((await getActive(db)).json.weapons.kotyhoroshko!.reloadMs).toBe(600);

    // Roll back to v2: a new version 4 with v2's values.
    const rb = await rollbackTo(db, 2);
    expect(rb.ok).toBe(true);
    const v4 = await getActive(db);
    expect(v4.id).toBe(4);
    expect(v4.json).toEqual(v2.json);
    expect(v4.comment).toBe('Rollback to v2: Faster Kotyhoroshko');
    expect(await activeForServer(db)).toEqual({ version: 4, config: v2.json });

    // ...and all the way back to the built-in balance.
    await rollbackTo(db, 1, 'Reset');
    expect((await getActive(db)).json).toEqual(createDefaultConfig());

    const history = await listPublished(db);
    expect(history.map((v) => v.id)).toEqual([5, 4, 3, 2, 1]);
    expect(history.filter((v) => v.isActive).map((v) => v.id)).toEqual([5]);
    expect(await rollbackTo(db, 5)).toEqual({ ok: false, error: 'Version 5 is already active' });
    expect((await rollbackTo(db, 42)).ok).toBe(false);
  });

  it('scoring weights: validated (>= 0), published like any value; versions saved before scoring get the defaults', async () => {
    const bad = await saveDraft(db, tweaked((c) => (c.scoring.kill = -5)));
    expect(bad.ok).toBe(false);
    expect(bad.ok ? [] : bad.errors).toEqual(expect.arrayContaining([expect.stringMatching(/^scoring\.kill/)]));

    await saveDraft(db, tweaked((c) => (c.scoring = { kill: 25, damage: 0.2, heal: 0.3 })));
    expect((await publishDraft(db, 'Score kills more')).ok).toBe(true);
    expect((await activeForServer(db)).config.scoring).toEqual({ kill: 25, damage: 0.2, heal: 0.3 });

    // A version stored before the field existed.
    const { scoring: _, ...legacy } = createDefaultConfig();
    await db.update(configVersions).set({ json: legacy as never }).where(eq(configVersions.id, 1));
    const v1 = (await listPublished(db)).find((v) => v.id === 1)!;
    expect(v1.json.scoring).toEqual(DEFAULT_SCORING);
    expect((await rollbackTo(db, 1)).ok).toBe(true);
    expect((await getActive(db)).json.scoring).toEqual(DEFAULT_SCORING);
  });
});
