import {
  accountWon,
  canBuy,
  canUpgrade,
  dayStart,
  isItemKind,
  modSlot,
  rankForXp,
  withFirstWin,
  type AccountReward,
  type EarnedSample,
  type GameConfig,
  type ItemKind,
  type WinnerView,
  type PlayerProgress,
  type RankUp,
  type ProgressionConfig,
} from '@tanks/shared';
import { and, desc, eq, gte, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { itemMods, type ItemModRow, matches, matchPlayers, ownedItems, type OwnedItemRow, type TransactionReason, type TransactionRow, transactions, users } from '@/db/schema';
import { getActive, type Result } from '@/lib/versions';

/**
 * Progression economy (stage 9a): XP / crystals of accounts, purchases and
 * the transaction journal. Authoritative: the game only shows what this
 * returns. Every write runs inside one SQL transaction AND the process-wide
 * economy lock, so two simultaneous purchases (or a purchase racing a round
 * reward) are applied one after the other; the conditional `crystals >= price`
 * update and the unique (user, item) index guard the database on their own too.
 */

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Conn = Db | Tx;

let chain: Promise<unknown> = Promise.resolve();

/** Runs `fn` after every economy write started before it (one at a time per process). */
export function withEconomyLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.catch(() => undefined);
  return run;
}

export async function progressOf(db: Conn, userId: number): Promise<PlayerProgress | null> {
  const [u] = await db.select({ xp: users.xp, crystals: users.crystals, lastWinBonusAt: users.lastWinBonusAt }).from(users).where(eq(users.id, userId)).limit(1);
  if (!u) return null;
  const owned = await db.select({ kind: ownedItems.kind, itemId: ownedItems.itemId }).from(ownedItems).where(eq(ownedItems.userId, userId)).orderBy(ownedItems.id);
  const mods = await db.select({ kind: itemMods.kind, itemId: itemMods.itemId, level: itemMods.level }).from(itemMods).where(eq(itemMods.userId, userId)).orderBy(itemMods.id);
  return {
    xp: u.xp,
    crystals: u.crystals,
    hulls: owned.filter((o) => o.kind === 'hull').map((o) => o.itemId),
    weapons: owned.filter((o) => o.kind === 'weapon').map((o) => o.itemId),
    paints: owned.filter((o) => o.kind === 'paint').map((o) => o.itemId),
    mods: Object.fromEntries(mods.map((m) => [modSlot(m.kind, m.itemId), m.level])),
    ...(u.lastWinBonusAt ? { lastWinBonusAt: u.lastWinBonusAt.getTime() } : {}),
  };
}

async function log(tx: Conn, userId: number, reason: TransactionReason, xp: number, crystals: number, ref: string, now: Date, matchId: number | null = null): Promise<void> {
  const [u] = await tx.select({ xp: users.xp, crystals: users.crystals }).from(users).where(eq(users.id, userId)).limit(1);
  await tx.insert(transactions).values({ userId, reason, xp, crystals, ref, matchId, xpAfter: u?.xp ?? 0, crystalsAfter: u?.crystals ?? 0, createdAt: now });
}

/** What creditRewards needs to decide the first win of the day. */
export interface FirstWinContext {
  result: WinnerView;
  /** When the round ended (its day decides; a late retry still counts for that day). */
  endedAt: number;
  progression: Pick<ProgressionConfig, 'firstWinMultiplier' | 'dayTimeZone'>;
}

/**
 * Takes the account's first-win-of-the-day bonus if it is still unused on the
 * day of `endedAt`: one conditional UPDATE (compare-and-set), so two rounds
 * credited at the same moment can never both get it.
 */
async function takeFirstWin(tx: Tx, userId: number, endedAt: number, tz: string): Promise<boolean> {
  const since = new Date(dayStart(endedAt, tz));
  const at = new Date(endedAt);
  const took = await tx
    .update(users)
    .set({ lastWinBonusAt: at })
    .where(and(eq(users.id, userId), or(isNull(users.lastWinBonusAt), lt(users.lastWinBonusAt, since))))
    .returning({ id: users.id });
  return took.length > 0;
}

/**
 * Credits round rewards (called by recordMatch inside its transaction, so a
 * match key is credited exactly once). Unknown accounts are skipped. With
 * `firstWin`, a winner whose daily bonus is unused gets the multiplier (the
 * journal ref then ends with ` first-win`). With `progression`, the rank
 * rewards the new XP reached are paid in the same transaction (settleRankRewards).
 * Rewards are only positive for
 * players who really played (roundReward's AFK / participation rules), so
 * those neither get nor use the bonus.
 */
export async function creditRewards(
  tx: Tx,
  matchId: number,
  key: string,
  rewards: readonly AccountReward[],
  now: Date,
  firstWin?: FirstWinContext,
  progression?: ProgressionConfig,
): Promise<number> {
  const ids = [...new Set(rewards.map((r) => r.accountId))];
  if (!ids.length) return 0;
  const known = new Set((await tx.select({ id: users.id }).from(users).where(inArray(users.id, ids))).map((u) => u.id));
  let n = 0;
  for (const base of rewards) {
    const box = base.boxCrystals ?? 0;
    const played = base.xp > 0 || base.crystals > 0;
    if (!known.has(base.accountId) || (!played && box <= 0)) continue;
    const fw = firstWin;
    // a box-only stint (below minScore) neither gets nor uses the daily bonus
    const bonus =
      played &&
      !!fw &&
      fw.progression.firstWinMultiplier > 1 &&
      accountWon(fw.result, base.accountId) &&
      (await takeFirstWin(tx, base.accountId, fw.endedAt, fw.progression.dayTimeZone));
    const r = bonus ? withFirstWin(fw.progression, base) : base;
    if (played) {
      await tx
        .update(users)
        .set({ xp: sql`${users.xp} + ${r.xp}`, crystals: sql`${users.crystals} + ${r.crystals}` })
        .where(eq(users.id, r.accountId));
      await log(tx, r.accountId, 'round', r.xp, r.crystals, bonus ? `${key} first-win` : key, now, matchId);
    }
    // supply drop crystals (stage 12b): own journal line, never multiplied
    if (box > 0) {
      await tx
        .update(users)
        .set({ crystals: sql`${users.crystals} + ${box}` })
        .where(eq(users.id, r.accountId));
      await log(tx, r.accountId, 'box', 0, box, key, now, matchId);
    }
    if (progression) await settleRankRewards(tx, r.accountId, progression, now, matchId);
    n++;
  }
  return n;
}

/**
 * Pays the rank rewards due (stage 12a): every rank above `users.rank_paid`
 * up to the rank of the account's XP, one journal line each (`rank`, ref
 * `rank:<n>`). The conditional update of rank_paid (compare-and-set) makes
 * it idempotent: run it twice, or from two places at once, and each reward
 * is paid once. A ladder edit that lowers a rank takes nothing back.
 */
export async function settleRankRewards(tx: Tx, userId: number, p: ProgressionConfig, now: Date, matchId: number | null = null): Promise<RankUp[]> {
  const [u] = await tx.select({ xp: users.xp, rankPaid: users.rankPaid }).from(users).where(eq(users.id, userId)).limit(1);
  if (!u) return [];
  const rank = rankForXp(p, u.xp);
  if (rank <= u.rankPaid) return [];
  const took = await tx
    .update(users)
    .set({ rankPaid: rank })
    .where(and(eq(users.id, userId), eq(users.rankPaid, u.rankPaid)))
    .returning({ id: users.id });
  if (!took.length) return [];
  const out: RankUp[] = [];
  for (let r = Math.max(u.rankPaid, 1) + 1; r <= rank; r++) {
    const crystals = p.ranks[r - 1]?.crystals ?? 0;
    if (crystals > 0) await tx.update(users).set({ crystals: sql`${users.crystals} + ${crystals}` }).where(eq(users.id, userId));
    await log(tx, userId, 'rank', 0, crystals, `rank:${r}`, now, matchId);
    out.push({ rank: r, crystals });
  }
  return out;
}

export type BuyError = 'unknown' | 'owned' | 'rank' | 'crystals' | 'no-account';

/**
 * Buys a hull / turret / paint with the ACTIVE balance version's rank / price.
 * `error` is a machine code (BuyError); the game shows BUY_REFUSAL_TEXT.
 */
export async function buyItem(db: Db, userId: number, kind: unknown, itemId: unknown, now = new Date(), config?: GameConfig): Promise<Result<PlayerProgress>> {
  if (!isItemKind(kind) || typeof itemId !== 'string') return { ok: false, error: 'unknown' };
  const cfg = config ?? (await getActive(db)).json;
  return withEconomyLock(() =>
    db.transaction(
      async (tx): Promise<Result<PlayerProgress>> => {
        const before = await progressOf(tx, userId);
        if (!before) return { ok: false, error: 'no-account' };
        const check = canBuy(cfg, before, kind as ItemKind, itemId);
        if (!check.ok) return { ok: false, error: check.reason };
        const paid = await tx
          .update(users)
          .set({ crystals: sql`${users.crystals} - ${check.price}` })
          .where(and(eq(users.id, userId), gte(users.crystals, check.price)))
          .returning({ id: users.id });
        if (!paid.length) return { ok: false, error: 'crystals' };
        await tx.insert(ownedItems).values({ userId, kind: kind as ItemKind, itemId, price: check.price, createdAt: now });
        await log(tx, userId, 'buy', 0, -check.price, `${kind}:${itemId}`, now);
        return { ok: true, value: (await progressOf(tx, userId))! };
      },
      { behavior: 'immediate' },
    ),
  ).catch((err: unknown) => {
    // the unique (user, item) index: someone else's identical purchase won
    if (String(err).includes('UNIQUE')) return { ok: false, error: 'owned' } as const;
    throw err;
  });
}

export type UpgradeError = 'unknown' | 'unowned' | 'max' | 'order' | 'rank' | 'crystals' | 'no-account';

/**
 * Buys the next modification level (strictly M1 -> M2 -> M3) with the ACTIVE
 * balance version's rank / price. `level` is the level the player expects to
 * get: a stale garage (a double click, two tabs) gets 'order' instead of
 * paying twice. Same lock + transaction as buyItem; the row update is
 * conditional on the old level, the unique index guards the first insert.
 */
export async function upgradeItem(
  db: Db,
  userId: number,
  kind: unknown,
  itemId: unknown,
  level: unknown,
  now = new Date(),
  config?: GameConfig,
): Promise<Result<PlayerProgress>> {
  if ((kind !== 'hull' && kind !== 'weapon') || typeof itemId !== 'string') return { ok: false, error: 'unknown' };
  const want = typeof level === 'number' ? level : Number(level);
  const cfg = config ?? (await getActive(db)).json;
  return withEconomyLock(() =>
    db.transaction(
      async (tx): Promise<Result<PlayerProgress>> => {
        const before = await progressOf(tx, userId);
        if (!before) return { ok: false, error: 'no-account' };
        const check = canUpgrade(cfg, before, kind as ItemKind, itemId, want);
        if (!check.ok) return { ok: false, error: check.reason };
        const paid = await tx
          .update(users)
          .set({ crystals: sql`${users.crystals} - ${check.price}` })
          .where(and(eq(users.id, userId), gte(users.crystals, check.price)))
          .returning({ id: users.id });
        if (!paid.length) return { ok: false, error: 'crystals' };
        const where = and(eq(itemMods.userId, userId), eq(itemMods.kind, kind as ItemKind), eq(itemMods.itemId, itemId));
        if (check.level === 1) {
          await tx.insert(itemMods).values({ userId, kind: kind as ItemKind, itemId, level: 1, updatedAt: now });
        } else {
          const moved = await tx
            .update(itemMods)
            .set({ level: check.level, updatedAt: now })
            .where(and(where, eq(itemMods.level, check.level - 1)))
            .returning({ id: itemMods.id });
          if (!moved.length) throw new Error('UPGRADE_RACE');
        }
        await log(tx, userId, 'upgrade', 0, -check.price, `${kind}:${itemId}@${check.level}`, now);
        return { ok: true, value: (await progressOf(tx, userId))! };
      },
      { behavior: 'immediate' },
    ),
  ).catch((err: unknown) => {
    // someone else's identical upgrade won (unique index on the first level, conditional update later)
    if (String(err).includes('UNIQUE') || String(err).includes('UPGRADE_RACE')) return { ok: false, error: 'order' } as const;
    throw err;
  });
}

const MAX_GRANT = 1_000_000;

/** Admin: gives (delta > 0) or takes (delta < 0) crystals; the balance never goes below 0 (the journal keeps the real change). */
export async function grantCrystals(db: Db, userId: number, deltaRaw: unknown, noteRaw: unknown, now = new Date()): Promise<Result<PlayerProgress>> {
  const delta = typeof deltaRaw === 'number' ? deltaRaw : Number(deltaRaw);
  if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > MAX_GRANT) return { ok: false, error: `Amount must be a non-zero integer within ±${MAX_GRANT}` };
  const note = typeof noteRaw === 'string' ? noteRaw.trim().slice(0, 120) : '';
  return withEconomyLock(() =>
    db.transaction(
      async (tx): Promise<Result<PlayerProgress>> => {
        const before = await progressOf(tx, userId);
        if (!before) return { ok: false, error: 'No such account' };
        const real = Math.max(delta, -before.crystals);
        await tx.update(users).set({ crystals: before.crystals + real }).where(eq(users.id, userId));
        await log(tx, userId, 'grant', 0, real, note, now);
        return { ok: true, value: (await progressOf(tx, userId))! };
      },
      { behavior: 'immediate' },
    ),
  );
}

/** Admin: XP, crystals and purchases back to zero (starter kit only). Logged with the amounts taken. */
export async function resetProgress(db: Db, userId: number, noteRaw: unknown, now = new Date()): Promise<Result<PlayerProgress>> {
  const note = typeof noteRaw === 'string' ? noteRaw.trim().slice(0, 120) : '';
  return withEconomyLock(() =>
    db.transaction(
      async (tx): Promise<Result<PlayerProgress>> => {
        const before = await progressOf(tx, userId);
        if (!before) return { ok: false, error: 'No such account' };
        await tx.delete(ownedItems).where(eq(ownedItems.userId, userId));
        await tx.delete(itemMods).where(eq(itemMods.userId, userId));
        await tx.update(users).set({ xp: 0, crystals: 0, rankPaid: 1 }).where(eq(users.id, userId));
        const items = [
          ...before.hulls.map((h) => `hull:${h}`),
          ...before.weapons.map((w) => `weapon:${w}`),
          ...(before.paints ?? []).map((p) => `paint:${p}`),
          ...Object.entries(before.mods ?? {}).map(([k, l]) => `${k}@${l}`),
        ];
        await log(tx, userId, 'reset', -before.xp, -before.crystals, [note, items.length ? `items: ${items.join(', ')}` : ''].filter(Boolean).join(' · '), now);
        return { ok: true, value: (await progressOf(tx, userId))! };
      },
      { behavior: 'immediate' },
    ),
  );
}

/** When the account last got the first-win-of-the-day bonus (null = never). */
export async function lastWinBonus(db: Db, userId: number): Promise<Date | null> {
  const [u] = await db.select({ at: users.lastWinBonusAt }).from(users).where(eq(users.id, userId)).limit(1);
  return u?.at ?? null;
}

/**
 * What the account earned in rounds (XP; crystals incl. rank rewards and supply drops) and
 * its time in battle, since its last progress reset: the player page turns
 * it into a pace and a forecast (shared playerPace).
 */
export async function earnedSample(db: Db, userId: number): Promise<EarnedSample> {
  const [reset] = await db
    .select({ at: transactions.createdAt })
    .from(transactions)
    .where(and(eq(transactions.userId, userId), eq(transactions.reason, 'reset')))
    .orderBy(desc(transactions.id))
    .limit(1);
  const since = reset?.at ?? new Date(0);
  const [xp] = await db
    .select({ v: sql<number>`coalesce(sum(${transactions.xp}), 0)` })
    .from(transactions)
    .where(and(eq(transactions.userId, userId), eq(transactions.reason, 'round'), gte(transactions.createdAt, since)));
  const [cr] = await db
    .select({ v: sql<number>`coalesce(sum(${transactions.crystals}), 0)` })
    .from(transactions)
    .where(and(eq(transactions.userId, userId), inArray(transactions.reason, ['round', 'rank', 'box']), gte(transactions.createdAt, since)));
  const [ms] = await db
    .select({ v: sql<number>`coalesce(sum(${matchPlayers.playedMs}), 0)` })
    .from(matchPlayers)
    .innerJoin(matches, eq(matches.id, matchPlayers.matchId))
    .where(and(eq(matchPlayers.accountId, userId), eq(matchPlayers.bot, false), gte(matches.endedAt, since)));
  return { xp: Number(xp?.v ?? 0), crystals: Number(cr?.v ?? 0), playedMs: Number(ms?.v ?? 0) };
}

export async function listTransactions(db: Db, userId: number, limit = 50): Promise<TransactionRow[]> {
  return db.select().from(transactions).where(eq(transactions.userId, userId)).orderBy(desc(transactions.id)).limit(limit);
}

export async function listOwned(db: Db, userId: number): Promise<OwnedItemRow[]> {
  return db.select().from(ownedItems).where(eq(ownedItems.userId, userId)).orderBy(ownedItems.id);
}

export async function listMods(db: Db, userId: number): Promise<ItemModRow[]> {
  return db.select().from(itemMods).where(eq(itemMods.userId, userId)).orderBy(itemMods.id);
}
