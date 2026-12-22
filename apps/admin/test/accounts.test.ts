import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { compareByScore, createDefaultConfig, defaultMatchSettings, formatScore, Match, MatchPhase, summarize, toMatchRecord, WEAPONS } from '@tanks/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { prepareDb, type Db } from '@/db/client';

// --- the Next / Auth.js runtime, replaced for the actions under test --------
const session = vi.hoisted(() => ({ current: null as null | { user: { id: string } } }));
const dbRef = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('@/auth', () => ({ auth: async () => session.current, signIn: vi.fn(), signOut: vi.fn() }));
vi.mock('@/db/client', async (orig) => ({ ...(await orig<typeof import('@/db/client')>()), getDb: async () => dbRef.current }));
vi.mock('next-auth', () => ({ AuthError: class AuthError extends Error {} }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));
vi.mock('@/lib/game-server', () => ({ notifyReload: async () => ({ ok: false, error: 'test' }) }));

const { createAccountAction, discardDraftAction, grantCrystalsAction, publishAction, resetProgressAction, rollbackAction, saveDraftAction } = await import('@/app/actions');
const { PUT: putMe } = await import('@/app/api/game/me/route');
const { POST: postBuy } = await import('@/app/api/game/buy/route');
const { canAccess } = await import('@/lib/access');
const { checkCredentials, createUser, getUser, seedAdmin, updateProfile } = await import('@/lib/users');
const { createGameToken, verifyGameToken } = await import('@/lib/tokens');
const { getActive, getDraft, listPublished } = await import('@/lib/versions');
const { getMatch, listMatches, loadRows, recordMatch, teamRows } = await import('@/lib/matches');
const { POST: postMatch } = await import('@/app/api/matches/route');
const { GET: getActiveConfig } = await import('@/app/api/config/active/route');

const MIGRATIONS = path.resolve(import.meta.dirname, '../drizzle');
let dir: string;
let db: Db;
let adminId: number;
let playerId: number;

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'tanks-accounts-'));
  db = await prepareDb(`file:${path.join(dir, 'test.db').replaceAll('\\', '/')}`, MIGRATIONS);
  dbRef.current = db;
  await seedAdmin(db, 'boss', 'secret-1');
  adminId = (await checkCredentials(db, 'boss', 'secret-1'))!.id;
  const p = await createUser(db, { login: 'friend', name: 'Friend', role: 'player', password: 'secret-2' });
  if (!p.ok) throw new Error(p.error);
  playerId = p.value.id;
  process.env.ADMIN_TOKEN = 'server-token';
  process.env.AUTH_SECRET = 'auth-secret';
});
afterEach(() => {
  session.current = null;
  db.$client.close();
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    // Windows may hold the SQLite file a little longer
  }
});

const as = (id: number) => (session.current = { user: { id: String(id) } });

function tweaked() {
  const c = createDefaultConfig();
  c.weapons.kotyhoroshko!.onHit = [{ damage: 99 }];
  return c;
}

describe('accounts and roles', () => {
  it('seeds the first admin once, checks passwords', async () => {
    await seedAdmin(db, 'other', 'whatever');
    expect(await checkCredentials(db, 'other', 'whatever')).toBeNull();
    expect(await checkCredentials(db, 'BOSS', 'secret-1')).toMatchObject({ login: 'boss', role: 'admin' });
    expect(await checkCredentials(db, 'boss', 'wrong')).toBeNull();
    expect((await createUser(db, { login: 'friend', name: 'X', role: 'player', password: 'secret-3' })).ok).toBe(false);
  });

  it('a player cannot change the balance through any action', async () => {
    as(playerId);
    await expect(saveDraftAction(tweaked())).rejects.toThrow(/admin only/);
    await expect(publishAction(tweaked(), 'nope')).rejects.toThrow(/admin only/);
    await expect(rollbackAction(1)).rejects.toThrow(/admin only/);
    await expect(discardDraftAction()).rejects.toThrow(/admin only/);
    const form = new FormData();
    form.set('login', 'evil');
    form.set('name', 'Evil');
    form.set('role', 'admin');
    form.set('password', 'secret-9');
    await expect(createAccountAction(null, form)).rejects.toThrow(/admin only/);
    expect(await getDraft(db)).toBeNull();
    expect((await getActive(db)).id).toBe(1);
    expect(await listPublished(db)).toHaveLength(1);
    expect(await checkCredentials(db, 'evil', 'secret-9')).toBeNull();
  });

  it('only the admin gives / takes crystals or resets progress', async () => {
    as(playerId);
    await expect(grantCrystalsAction(playerId, 1000, 'me')).rejects.toThrow(/admin only/);
    await expect(resetProgressAction(playerId, '')).rejects.toThrow(/admin only/);
    expect((await getUser(db, playerId))!.crystals).toBe(0);
    as(adminId);
    expect((await grantCrystalsAction(playerId, 250, 'gift')).ok).toBe(true);
    expect((await getUser(db, playerId))!.crystals).toBe(250);
    expect((await resetProgressAction(playerId, '')).ok).toBe(true);
    expect((await getUser(db, playerId))!.crystals).toBe(0);
  });

  it('the game garage keeps only owned items; buying goes through the game API', async () => {
    const token = createGameToken('auth-secret', playerId, Date.now());
    const put = (garage: unknown) =>
      putMe(new Request('http://x/api/game/me', { method: 'PUT', headers: { authorization: 'Bearer server-token' }, body: JSON.stringify({ token, garage }) }));
    const r = await put({ hullId: 'velet', weaponId: 'vii' });
    expect(r.status).toBe(200);
    expect((await getUser(db, playerId))!.garage).toBeNull();
    await put({ hullId: 'kharakternyk', weaponId: 'kotyhoroshko' });
    expect((await getUser(db, playerId))!.garage).toEqual({ hullId: 'kharakternyk', weaponId: 'kotyhoroshko' });
    const buy = (body: unknown) => postBuy(new Request('http://x/api/game/buy', { method: 'POST', headers: { authorization: 'Bearer server-token' }, body: JSON.stringify(body) }));
    const refused = await buy({ token, kind: 'weapon', id: 'blud' });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: 'rank' });
    await db.$client.execute({ sql: 'UPDATE users SET xp = 100000, crystals = 100 WHERE id = ?', args: [playerId] });
    const ok = await buy({ token, kind: 'weapon', id: 'blud' });
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { user: { progress: { weapons: string[]; crystals: number } } }).user.progress).toMatchObject({ weapons: ['blud'], crystals: 100 - WEAPONS.blud!.price });
    expect((await buy({ token: 'forged', kind: 'weapon', id: 'blud' })).status).toBe(401);
  });

  it('without a session every action redirects to /login', async () => {
    await expect(publishAction(tweaked(), 'x')).rejects.toThrow(/redirect \/login/);
  });

  it('the admin can publish', async () => {
    as(adminId);
    const r = await publishAction(tweaked(), 'buff kotyhoroshko');
    expect(r.ok).toBe(true);
    expect((await getActive(db)).id).toBe(2);
  });

  it('a demoted / deleted account loses access at once (role re-read from the DB)', async () => {
    as(999);
    await expect(publishAction(tweaked(), 'x')).rejects.toThrow(/redirect \/login/);
  });

  it('page access: balance, bots and accounts are admin-only', () => {
    for (const p of ['/balance', '/bots', '/accounts', '/accounts/3']) {
      expect(canAccess(p, 'player')).toBe(false);
      expect(canAccess(p, 'admin')).toBe(true);
    }
    for (const p of ['/', '/matches', '/matches/4', '/stats', '/players/2', '/profile']) expect(canAccess(p, 'player')).toBe(true);
  });

  it('machine APIs need the server token', async () => {
    expect((await getActiveConfig(new Request('http://x/api/config/active'))).status).toBe(401);
    const bad = new Request('http://x/api/matches', { method: 'POST', headers: { authorization: 'Bearer nope' }, body: '{}' });
    expect((await postMatch(bad)).status).toBe(401);
  });

  it('game tokens: valid, expired, forged', () => {
    const t = createGameToken('s', 7, 1000, 500);
    expect(verifyGameToken(t, 's', 1200)).toBe(7);
    expect(verifyGameToken(t, 's', 2000)).toBeNull();
    expect(verifyGameToken(t, 'other', 1200)).toBeNull();
    expect(verifyGameToken(t.replace(/^7\./, '1.'), 's', 1200)).toBeNull();
  });

  it('game settings live in the account, normalized field by field', async () => {
    expect((await updateProfile(db, playerId, {}))!.settings).toBeNull();
    const u = await updateProfile(db, playerId, { settings: { controls: { scheme: 'mouse', mouseSensitivity: 1.7 }, graphics: { quality: 'bogus' } } });
    expect(u!.settings!.controls).toEqual({ scheme: 'mouse', mouseSensitivity: 1.7 });
    expect(u!.settings!.graphics.quality).toBe('auto');
    // a later save without settings keeps them; junk is ignored
    const kept = await updateProfile(db, playerId, { name: 'Друг', settings: 'junk' });
    expect(kept!.settings!.controls.scheme).toBe('mouse');
  });

  it('the garage and the name live in the account', async () => {
    const u = await updateProfile(db, playerId, { name: '  Друг\u0000 ', garage: { hullId: 'velet', weaponId: 'vii' } });
    expect(u).toMatchObject({ name: 'Друг', garage: { hullId: 'velet', weaponId: 'vii' } });
    const kept = await updateProfile(db, playerId, { garage: { hullId: 'tank9000', weaponId: 'vii' } });
    expect(kept!.garage).toEqual({ hullId: 'velet', weaponId: 'vii' });
  });
});

describe('match history', () => {
  function playRound(seed: number) {
    const m = new Match({
      settings: defaultMatchSettings({ mapId: 'sandbox', killLimit: 5, timeLimitMs: 3 * 60_000 }),
      seed,
      configVersion: 1,
    });
    m.join('a', { name: 'Boss', accountId: adminId, weaponId: 'vii' });
    m.join('b', { name: 'Friend', accountId: playerId, team: 1, weaponId: 'mavka' });
    m.join('g', { name: 'Guest' });
    let n = 0;
    while (m.state.phase === MatchPhase.Playing && n++ < 30 * 60 * 4) m.step();
    return m.result!;
  }

  it('stores a bot battle with correct stats, once per key', async () => {
    const result = playRound(11);
    const rec = toMatchRecord('room1:11:0', 'room1', Date.now(), result);
    const req = () =>
      new Request('http://x/api/matches', { method: 'POST', headers: { authorization: 'Bearer server-token' }, body: JSON.stringify(rec) });
    const first = await postMatch(req());
    expect(first.status).toBe(201);
    const { id } = (await first.json()) as { id: number };
    expect((await postMatch(req())).status).toBe(200);
    expect((await listMatches(db)).total).toBe(1);

    const stored = (await getMatch(db, id))!;
    expect(stored.match).toMatchObject({ seed: 11, mapId: 'sandbox', balanceVersion: 1, winner: result.winner, score0: result.score[0] });
    // The three bots whose seats the humans took at tick 0 never played: not stored.
    expect(stored.players).toHaveLength(result.participants.length - 3);
    for (const team of [0, 1]) {
      expect(stored.players.filter((p) => p.team === team).reduce((s, p) => s + p.kills, 0)).toBe(result.score[team]);
    }
    const friend = stored.players.find((p) => p.accountId === playerId)!;
    expect(friend).toMatchObject({ name: 'Friend', team: 1, weaponId: 'mavka', bot: false });
    expect(friend.hits).toBeLessThanOrEqual(friend.shots);
    const guest = stored.players.find((p) => p.name === 'Guest')!;
    expect(guest.accountId).toBeNull();
    // bots carry player-like nicknames in the game, but history keeps them marked as bots
    const bots = stored.players.filter((p) => p.bot);
    expect(bots.length).toBeGreaterThan(0);
    const botNames = new Set(result.participants.filter((p) => p.bot).map((p) => p.name));
    for (const b of bots) expect(botNames.has(b.name)).toBe(true);
    expect(stored.players.filter((p) => !p.bot).map((p) => p.name).sort()).toEqual(['Boss', 'Friend', 'Guest']);

    const mine = await loadRows(db, { accountIds: [playerId] });
    expect(mine).toHaveLength(1);
    expect(summarize(mine).matches).toBe(1);
    expect((await listMatches(db, { accountId: playerId, result: result.winner === 1 ? 'win' : 'loss' })).total).toBe(result.winner < 0 ? 0 : 1);
  });

  it('stores the score; a round recorded before scoring keeps no score (shown as "—"), tables rank by score', async () => {
    const result = playRound(12);
    const rec = await recordMatch(db, toMatchRecord('room1:12:0', 'room1', Date.now(), result));
    const id = rec.ok ? rec.value.id : -1;
    const stored = (await getMatch(db, id))!;
    const boss = stored.players.find((p) => p.accountId === adminId)!;
    expect(boss.score).toBe(result.participants.find((p) => p.accountId === adminId)!.score);
    expect(stored.players.some((p) => (p.score ?? 0) > 0)).toBe(true);
    for (const team of [0, 1]) {
      const ranked = teamRows(stored.players, team);
      expect(ranked.every((p) => p.team === team)).toBe(true);
      for (let i = 1; i < ranked.length; i++) expect(compareByScore(ranked[i - 1]!, ranked[i]!)).toBeLessThanOrEqual(0);
    }

    // Legacy round: the same payload without any score field.
    const legacy = toMatchRecord('old:1', 'old', Date.now() - 1000, result);
    legacy.result.participants = legacy.result.participants.map(({ score: _, ...p }) => p);
    const r = await recordMatch(db, legacy);
    expect(r.ok).toBe(true);
    const old = (await getMatch(db, r.ok ? r.value.id : -1))!;
    expect(old.players.every((p) => p.score === null)).toBe(true);
    expect(formatScore(old.players[0]!.score)).toBe('—');
    const rows = await loadRows(db, { accountIds: [adminId] });
    const s = summarize(rows);
    expect(s.matches).toBe(2);
    expect(s.scoredMatches).toBe(1);
    expect(s.avgScore).toBe(boss.score);
  });

  it('rejects malformed records', async () => {
    const r = await recordMatch(db, { key: 'x', roomId: 'r', endedAt: 1, result: { seed: -1 } });
    expect(r.ok).toBe(false);
  });
});
