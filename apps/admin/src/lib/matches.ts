import { compareByScore, createDefaultConfig, mainLoadout, MatchRecordSchema, participantRow, type DropMatchRow, type PlayerMatchRow } from '@tanks/shared';
import { and, desc, eq, gte, inArray, lte, type SQL, sql } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { type MatchPlayerRow, type MatchRow, matches, matchPlayers, users } from '@/db/schema';
import { creditRewards, withEconomyLock } from '@/lib/economy';
import { getActive, type Result } from '@/lib/versions';

/**
 * Match history: the game server posts every finished round (MatchRecord);
 * pages list / filter them and feed the shared aggregation functions.
 */

/** Stores a posted round once (same key again = the stored id). Accounts that no longer exist become guests. */
export async function recordMatch(db: Db, input: unknown): Promise<Result<{ id: number; duplicate: boolean }>> {
  const parsed = MatchRecordSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: 'Invalid match record', errors: parsed.error.issues.slice(0, 5).map((i) => `${i.path.join('.')}: ${i.message}`) };
  }
  const { key, roomId, endedAt, result: r } = parsed.data;
  const [dup] = await db.select({ id: matches.id }).from(matches).where(eq(matches.key, key)).limit(1);
  if (dup) return { ok: true, value: { id: dup.id, duplicate: true } };

  const ids = [...new Set(r.participants.map((p) => p.accountId).filter((x): x is number => x !== null))];
  const known = new Set(ids.length ? (await db.select({ id: users.id }).from(users).where(inArray(users.id, ids))).map((u) => u.id) : []);
  // first win of the day (multiplier / time zone) and rank rewards: the ACTIVE balance version (built-in on an unseeded database)
  const progression = parsed.data.rewards?.length ? await getActive(db).then((v) => v.json.progression, () => createDefaultConfig().progression) : createDefaultConfig().progression;

  // the economy lock: round rewards never interleave with a purchase of the same account
  const out = await withEconomyLock(() => db.transaction(async (tx) => {
    // checked again under the lock: two simultaneous posts of one round store (and pay) it once
    const [again] = await tx.select({ id: matches.id }).from(matches).where(eq(matches.key, key)).limit(1);
    if (again) return { id: again.id, duplicate: true };
    const [m] = await tx
      .insert(matches)
      .values({
        key,
        roomId,
        battleName: r.settings.name,
        mapId: r.settings.mapId,
        mode: r.settings.mode,
        seed: r.seed,
        // stage 15a: bots play by their rank; the column keeps the old difficulty of earlier matches
        botDifficulty: '',
        settings: r.settings,
        durationMs: r.durationMs,
        winner: r.winner,
        score0: r.score[0],
        score1: r.score[1],
        balanceVersion: r.balanceVersion,
        configHash: r.configVersion,
        mapVersion: r.mapVersion,
        endedAt: new Date(endedAt),
        drops: r.drops ?? null,
        ctf: r.ctf ?? null,
        cp: r.cp ?? null,
      })
      .returning({ id: matches.id });
    const matchId = m!.id;
    // A bot whose seat a human took at the start never played: not a participant.
    const played = r.participants.filter((p) => !p.bot || p.leftTick < 0 || p.leftTick > Math.max(p.joinedTick, r.startTick) || p.shots > 0 || p.deaths > 0);
    const rows = played.map((p) => {
      const row = participantRow(matchId, r, p);
      const main = mainLoadout(row);
      return {
        matchId,
        accountId: p.accountId !== null && known.has(p.accountId) ? p.accountId : null,
        name: p.name,
        bot: p.bot,
        team: p.team,
        hullId: main?.hullId ?? '',
        weaponId: main?.weaponId ?? '',
        kills: p.kills,
        deaths: p.deaths,
        damage: Math.round(p.damage),
        healing: Math.round(p.healing),
        shots: p.shots,
        hits: p.hits,
        score: p.score === undefined ? null : Math.round(p.score),
        longestStreak: p.longestStreak ?? null,
        playedMs: row.playedMs,
        boxes: p.boxes,
        boxCrystals: p.boxCrystals,
        buffs: Object.keys(p.buffs).length ? p.buffs : null,
        steals: p.steals ?? 0,
        captures: p.captures ?? 0,
        returns: p.returns ?? 0,
        pointCaptures: p.pointCaptures ?? 0,
        pointNeutralizes: p.pointNeutralizes ?? 0,
        loadouts: row.segments.map((s) => ({ ...s, damage: Math.round(s.damage), healing: Math.round(s.healing) })),
      };
    });
    if (rows.length) await tx.insert(matchPlayers).values(rows);
    // progression: credited with the match row, so a retried post (same key) never pays twice
    await creditRewards(tx, matchId, key, parsed.data.rewards ?? [], new Date(), { result: r, endedAt, progression }, progression);
    return { id: matchId, duplicate: false };
  }));
  return { ok: true, value: out };
}

export interface MatchFilter {
  mapId?: string;
  accountId?: number;
  balanceVersion?: number;
  /** 'win' / 'loss' from the account's side (needs accountId), or a team that won ('0' / '1' / 'draw'). */
  result?: 'win' | 'loss' | 'draw' | '0' | '1';
  from?: Date;
  to?: Date;
  limit?: number;
  offset?: number;
}

function matchWhere(f: MatchFilter): SQL | undefined {
  const c: SQL[] = [];
  if (f.mapId) c.push(eq(matches.mapId, f.mapId));
  if (f.balanceVersion !== undefined) c.push(eq(matches.balanceVersion, f.balanceVersion));
  if (f.from) c.push(gte(matches.endedAt, f.from));
  if (f.to) c.push(lte(matches.endedAt, f.to));
  if (f.accountId !== undefined) {
    const mine = sql`select ${matchPlayers.team} from ${matchPlayers} where ${matchPlayers.matchId} = ${matches.id} and ${matchPlayers.accountId} = ${f.accountId} limit 1`;
    c.push(sql`exists (${mine})`);
    if (f.result === 'win') c.push(sql`${matches.winner} = (${mine})`);
    if (f.result === 'loss') c.push(sql`${matches.winner} >= 0 and ${matches.winner} <> (${mine})`);
  }
  if (f.result === 'draw') c.push(eq(matches.winner, -1));
  if (f.result === '0' || f.result === '1') c.push(eq(matches.winner, Number(f.result)));
  return c.length ? and(...c) : undefined;
}

export interface MatchListItem extends MatchRow {
  /** Accounts that played (names), for the list. */
  humans: { accountId: number | null; name: string; team: number }[];
}

export async function listMatches(db: Db, f: MatchFilter = {}): Promise<{ items: MatchListItem[]; total: number }> {
  const where = matchWhere(f);
  const [{ total }] = (await db.select({ total: sql<number>`count(*)` }).from(matches).where(where)) as [{ total: number }];
  const rows = await db
    .select()
    .from(matches)
    .where(where)
    .orderBy(desc(matches.endedAt), desc(matches.id))
    .limit(f.limit ?? 50)
    .offset(f.offset ?? 0);
  const ids = rows.map((m) => m.id);
  const humans = ids.length
    ? await db
        .select({ matchId: matchPlayers.matchId, accountId: matchPlayers.accountId, name: matchPlayers.name, team: matchPlayers.team })
        .from(matchPlayers)
        .where(and(inArray(matchPlayers.matchId, ids), eq(matchPlayers.bot, false)))
    : [];
  return {
    total,
    items: rows.map((m) => ({ ...m, humans: humans.filter((h) => h.matchId === m.id) })),
  };
}

export async function getMatch(db: Db, id: number): Promise<{ match: MatchRow; players: MatchPlayerRow[] } | null> {
  const [match] = await db.select().from(matches).where(eq(matches.id, id)).limit(1);
  if (!match) return null;
  const players = await db.select().from(matchPlayers).where(eq(matchPlayers.matchId, id));
  return { match, players };
}

/** One team of a stored match, ranked like the game's table: score, kills, K/D (then damage). */
export function teamRows(players: readonly MatchPlayerRow[], team: number): MatchPlayerRow[] {
  return players.filter((p) => p.team === team).sort((a, b) => compareByScore(a, b) || b.damage - a.damage);
}

/** Distinct values for the filter dropdowns. */
export async function matchFacets(db: Db): Promise<{ maps: string[]; versions: number[] }> {
  const maps = await db.selectDistinct({ v: matches.mapId }).from(matches);
  const versions = await db.selectDistinct({ v: matches.balanceVersion }).from(matches);
  return { maps: maps.map((m) => m.v).sort(), versions: versions.map((v) => v.v).sort((a, b) => b - a) };
}

export interface RowFilter {
  accountIds?: number[];
  /** Include bot seats (turret efficiency by version uses them; personal stats don't). */
  bots?: boolean;
  /** Include guests (humans without an account). */
  guests?: boolean;
  balanceVersion?: number;
  since?: Date;
}

/** Participant rows in the shape the shared aggregation expects. */
export async function loadRows(db: Db, f: RowFilter = {}): Promise<PlayerMatchRow[]> {
  const c: SQL[] = [];
  if (f.accountIds) c.push(f.accountIds.length ? inArray(matchPlayers.accountId, f.accountIds) : sql`0`);
  const kinds: SQL[] = [sql`${matchPlayers.accountId} is not null`];
  if (f.bots) kinds.push(eq(matchPlayers.bot, true));
  if (f.guests) kinds.push(sql`(${matchPlayers.bot} = 0 and ${matchPlayers.accountId} is null)`);
  if (!f.accountIds) c.push(sql`(${sql.join(kinds, sql` or `)})`);
  if (f.balanceVersion !== undefined) c.push(eq(matches.balanceVersion, f.balanceVersion));
  if (f.since) c.push(gte(matches.endedAt, f.since));
  const rows = await db
    .select({ p: matchPlayers, winner: matches.winner, balanceVersion: matches.balanceVersion })
    .from(matchPlayers)
    .innerJoin(matches, eq(matches.id, matchPlayers.matchId))
    .where(c.length ? and(...c) : undefined);
  return rows.map(({ p, winner, balanceVersion }) => ({
    matchId: p.matchId,
    balanceVersion,
    accountId: p.accountId,
    bot: p.bot,
    team: p.team,
    won: winner < 0 ? null : winner === p.team,
    playedMs: p.playedMs,
    kills: p.kills,
    deaths: p.deaths,
    damage: p.damage,
    healing: p.healing,
    shots: p.shots,
    hits: p.hits,
    score: p.score,
    segments: p.loadouts,
  }));
}

/** Matches with supply drops (stage 12b) in the shape summarizeDrops expects. */
export async function loadDropRows(db: Db, since?: Date): Promise<DropMatchRow[]> {
  const c: SQL[] = [sql`${matches.drops} is not null`];
  if (since) c.push(gte(matches.endedAt, since));
  const rows = await db
    .select({
      durationMs: matches.durationMs,
      drops: matches.drops,
      accountMs: sql<number>`coalesce(sum(case when ${matchPlayers.accountId} is not null and ${matchPlayers.bot} = 0 then ${matchPlayers.playedMs} else 0 end), 0)`,
      boxCrystals: sql<number>`coalesce(sum(${matchPlayers.boxCrystals}), 0)`,
    })
    .from(matches)
    .leftJoin(matchPlayers, eq(matchPlayers.matchId, matches.id))
    .where(and(...c))
    .groupBy(matches.id);
  return rows.map((r) => ({ durationMs: r.durationMs, drops: r.drops ?? {}, accountMs: Number(r.accountMs), boxCrystals: Number(r.boxCrystals) }));
}
