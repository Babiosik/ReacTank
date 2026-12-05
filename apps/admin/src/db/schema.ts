import type { GameConfig, MatchSettings, PlayerSettings, SegmentRow } from '@tanks/shared';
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

export const ROLES = ['admin', 'player'] as const;
export type Role = (typeof ROLES)[number];

/** Garage choice kept in the account (replaces the game's localStorage). */
export interface Garage {
  hullId: string;
  weaponId: string;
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
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (t) => [uniqueIndex('users_login_idx').on(t.login)],
);

export type User = typeof users.$inferSelect;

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
    endedAt: integer('ended_at', { mode: 'timestamp_ms' }).notNull(),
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
    playedMs: integer('played_ms').notNull(),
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
