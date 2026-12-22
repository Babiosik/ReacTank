import type { CpStats, CtfStats, DropCounts, GameConfig, MapData, MatchSettings, PlayerSettings, SegmentRow } from '@tanks/shared';
import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

/**
 * Balance versions. At most one row is the draft (publishedAt = null), exactly
 * one published row is active (the game server runs it). Publishing turns
 * the draft into the active version; a rollback publishes a copy of an older
 * version, so version ids only grow and history is never rewritten.
 *
 * Portable on purpose: only generic column kinds (int / text / json /
 * timestamp / boolean), all queries through Drizzle, so moving to Postgres is
 * a pg-core twin of this file (jsonb, timestamp, boolean) and a new driver.
 */
export const configVersions = sqliteTable(
  'config_versions',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    json: text('json', { mode: 'json' }).$type<GameConfig>().notNull(),
    comment: text('comment').notNull().default(''),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
    publishedAt: integer('published_at', { mode: 'timestamp_ms' }),
    isActive: integer('is_active', { mode: 'boolean' }).notNull().default(false),
  },
  (t) => [index('config_versions_active_idx').on(t.isActive), index('config_versions_published_idx').on(t.publishedAt)],
);

export type ConfigVersion = typeof configVersions.$inferSelect;

/**
 * Map versions (stage 13a), the same workflow per map: at most one draft
 * (publishedAt = null) and at most one active published row per `mapId`.
 * A map without an active row is archived (not offered for new battles).
 * The row id is the map's version number the game sees (MatchResult.mapVersion).
 */
export const mapVersions = sqliteTable(
  'map_versions',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    mapId: text('map_id').notNull(),
    json: text('json', { mode: 'json' }).$type<MapData>().notNull(),
    comment: text('comment').notNull().default(''),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
    /** Last draft autosave. */
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
    publishedAt: integer('published_at', { mode: 'timestamp_ms' }),
    isActive: integer('is_active', { mode: 'boolean' }).notNull().default(false),
    /** Top-view PNG (data URL), made when the version is published (stage 13b); null for drafts. */
    thumb: text('thumb'),
  },
  (t) => [index('map_versions_map_idx').on(t.mapId), index('map_versions_active_idx').on(t.isActive)],
);

export type MapVersion = typeof mapVersions.$inferSelect;

export const ROLES = ['admin', 'player'] as const;
export type Role = (typeof ROLES)[number];

/** Garage choice kept in the account (replaces the game's localStorage). */
export interface Garage {
  hullId: string;
  weaponId: string;
  /** Picked paint (stage 9c); absent = the default one. */
  paintId?: string;
}

/** Accounts: the admin (balance, bots, accounts) and players (matches, stats, own garage). */
export const users = sqliteTable(
  'users',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    login: text('login').notNull(),
    /** In-game display name. */
    name: text('name').notNull(),
    role: text('role', { enum: ROLES }).notNull().default('player'),
    /** `scrypt$<salt>$<hash>` (see lib/password.ts). */
    passwordHash: text('password_hash').notNull(),
    garage: text('garage', { mode: 'json' }).$type<Garage>(),
    /** Game settings (graphics, sound, interface, controls): `PlayerSettings` from @tanks/shared. */
    settings: text('settings', { mode: 'json' }).$type<PlayerSettings>(),
    /** Progression (stage 9a): total XP (rank = GameConfig.progression thresholds) and crystal balance (never negative). */
    xp: integer('xp').notNull().default(0),
    crystals: integer('crystals').notNull().default(0),
    /** When the last first-win-of-the-day bonus was credited (null = never); the day boundary is progression.dayTimeZone. */
    lastWinBonusAt: integer('last_win_bonus_at', { mode: 'timestamp_ms' }),
    /** Highest rank whose reward is paid (stage 12a): rewards above it up to the XP's rank are still due. */
    rankPaid: integer('rank_paid').notNull().default(1),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (t) => [uniqueIndex('users_login_idx').on(t.login)],
);

export type User = typeof users.$inferSelect;

/** Kinds of bought items ('paint' since stage 9c; plain text column, no migration needed). */
export const ITEM_KINDS = ['hull', 'weapon', 'paint'] as const;

/** Bought hulls / turrets (free starter items are not stored: they come from the config). */
export const ownedItems = sqliteTable(
  'owned_items',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ITEM_KINDS }).notNull(),
    itemId: text('item_id').notNull(),
    /** Crystals paid. */
    price: integer('price').notNull(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (t) => [uniqueIndex('owned_items_user_item_idx').on(t.userId, t.kind, t.itemId)],
);

export type OwnedItemRow = typeof ownedItems.$inferSelect;

/**
 * Bought modification level per (account, item) (stage 9b). Separate from
 * owned_items: free starter items are owned by rank and have no row there,
 * but can still be upgraded. No row = M0.
 */
export const itemMods = sqliteTable(
  'item_mods',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ITEM_KINDS }).notNull(),
    itemId: text('item_id').notNull(),
    /** 1..3 (M1..M3). */
    level: integer('level').notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (t) => [uniqueIndex('item_mods_user_item_idx').on(t.userId, t.kind, t.itemId)],
);

export type ItemModRow = typeof itemMods.$inferSelect;

export const TRANSACTION_REASONS = ['round', 'rank', 'buy', 'upgrade', 'grant', 'reset', 'box'] as const;
export type TransactionReason = (typeof TRANSACTION_REASONS)[number];

/** Economy journal: every XP / crystal change of an account (round reward, purchase, admin grant / reset). */
export const transactions = sqliteTable(
  'transactions',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    reason: text('reason', { enum: TRANSACTION_REASONS }).notNull(),
    xp: integer('xp').notNull(),
    crystals: integer('crystals').notNull(),
    /** round: match key; buy: `hull:kharakternyk`; upgrade: `weapon:perun@2`; grant / reset: admin note. */
    ref: text('ref').notNull().default(''),
    /** The match row of a round reward. */
    matchId: integer('match_id').references(() => matches.id, { onDelete: 'set null' }),
    /** Balances after the change. */
    xpAfter: integer('xp_after').notNull(),
    crystalsAfter: integer('crystals_after').notNull(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (t) => [index('transactions_user_idx').on(t.userId, t.createdAt)],
);

export type TransactionRow = typeof transactions.$inferSelect;

/** One finished TDM round (MatchResult), posted by the game server. */
export const matches = sqliteTable(
  'matches',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    /** Idempotency key from the server (a retried POST is stored once). */
    key: text('key').notNull(),
    roomId: text('room_id').notNull(),
    battleName: text('battle_name').notNull(),
    mapId: text('map_id').notNull(),
    mode: text('mode').notNull(),
    seed: integer('seed').notNull(),
    botDifficulty: text('bot_difficulty').notNull(),
    settings: text('settings', { mode: 'json' }).$type<MatchSettings>().notNull(),
    durationMs: integer('duration_ms').notNull(),
    /** 0 / 1, -1 = draw. */
    winner: integer('winner').notNull(),
    score0: integer('score0').notNull(),
    score1: integer('score1').notNull(),
    /** Admin balance version (config_versions.id; 0 = the server's built-in config). */
    balanceVersion: integer('balance_version').notNull(),
    /** FNV hash of the balance JSON the round ran with. */
    configHash: text('config_hash').notNull(),
    /** Map version (map_versions.id; 0 = the built-in map / rounds before stage 13a). */
    mapVersion: integer('map_version').notNull().default(0),
    endedAt: integer('ended_at', { mode: 'timestamp_ms' }).notNull(),
    /** Supply drops by type id (stage 12b); null when drops were off / older rounds. */
    drops: text('drops', { mode: 'json' }).$type<Record<string, DropCounts>>(),
    /** Capture the flag totals by team (stage 16a); null in other modes / older rounds. */
    ctf: text('ctf', { mode: 'json' }).$type<CtfStats>(),
    /** Control points totals by team (stage 16b); null in other modes / older rounds. */
    cp: text('cp', { mode: 'json' }).$type<CpStats>(),
  },
  (t) => [
    uniqueIndex('matches_key_idx').on(t.key),
    index('matches_ended_idx').on(t.endedAt),
    index('matches_version_idx').on(t.balanceVersion),
  ],
);

export type MatchRow = typeof matches.$inferSelect;

/** A participant of a match: an account, a guest or a bot seat. */
export const matchPlayers = sqliteTable(
  'match_players',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    matchId: integer('match_id')
      .notNull()
      .references(() => matches.id, { onDelete: 'cascade' }),
    accountId: integer('account_id').references(() => users.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    bot: integer('bot', { mode: 'boolean' }).notNull(),
    team: integer('team').notNull(),
    /** Loadout used the longest (the full history is in `loadouts`). */
    hullId: text('hull_id').notNull(),
    weaponId: text('weapon_id').notNull(),
    kills: integer('kills').notNull(),
    deaths: integer('deaths').notNull(),
    damage: integer('damage').notNull(),
    healing: integer('healing').notNull(),
    shots: integer('shots').notNull(),
    hits: integer('hits').notNull(),
    /** Ranking points; null for rounds recorded before scoring existed (shown as "—"). */
    score: integer('score'),
    /** Most kills in a row; null for rounds recorded before kill streaks (shown as "—"). */
    longestStreak: integer('longest_streak'),
    playedMs: integer('played_ms').notNull(),
    /** Supply drops picked up and their crystals credited (stage 12b; 0 for guests / bots / older rounds). */
    boxes: integer('boxes').notNull().default(0),
    boxCrystals: integer('box_crystals').notNull().default(0),
    /** Buff / medkit drops picked up by drop type id (stage 12c); null for older rounds. */
    buffs: text('buffs', { mode: 'json' }).$type<Record<string, number>>(),
    /** Capture the flag (stage 16a): enemy flags stolen off their base, captured, own flags returned (0 elsewhere). */
    steals: integer('steals').notNull().default(0),
    captures: integer('captures').notNull().default(0),
    returns: integer('returns').notNull().default(0),
    /** Control points (stage 16b): points this player helped capture / neutralize (0 elsewhere). */
    pointCaptures: integer('point_captures').notNull().default(0),
    pointNeutralizes: integer('point_neutralizes').notNull().default(0),
    /** Loadout segments with their own counters (turret changes during the match). */
    loadouts: text('loadouts', { mode: 'json' }).$type<SegmentRow[]>().notNull(),
  },
  (t) => [index('match_players_match_idx').on(t.matchId), index('match_players_account_idx').on(t.accountId)],
);

export type MatchPlayerRow = typeof matchPlayers.$inferSelect;

/** Applied data migrations (src/db/data-migrations.ts): JSON / id rewrites that SQL migrations cannot express. */
export const dataMigrations = sqliteTable('data_migrations', {
  id: text('id').primaryKey(),
  appliedAt: integer('applied_at', { mode: 'timestamp_ms' }).notNull(),
  /** Backup file made right before it ran ('' = none: empty or non-file database). */
  backup: text('backup').notNull().default(''),
});
