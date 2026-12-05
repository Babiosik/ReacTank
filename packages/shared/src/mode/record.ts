import { z } from 'zod';
import { MatchSettingsSchema } from './settings';
import type { MatchResult } from './stats';

/**
 * Wire format of a finished round sent by the game server to the admin panel
 * (`POST /api/matches`). The admin validates it with this schema; the schema
 * mirrors MatchResult (stats.ts), so drift is caught by `satisfies` below.
 */
const counters = {
  kills: z.number().int().min(0),
  deaths: z.number().int().min(0),
  damage: z.number().min(0),
  healing: z.number().min(0),
  shots: z.number().int().min(0),
  hits: z.number().int().min(0),
};

const LoadoutStatsSchema = z.object({
  hullId: z.string().min(1).max(32),
  weaponId: z.string().min(1).max(32),
  fromTick: z.number().int().min(0),
  ...counters,
});

const ParticipantSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().max(64),
  team: z.number().int().min(0).max(1),
  bot: z.boolean(),
  accountId: z.number().int().positive().nullable(),
  tankId: z.number().int(),
  joinedTick: z.number().int(),
  leftTick: z.number().int(),
  /** Optional: rounds recorded before scoring existed have none (shown as "—", never recomputed). */
  score: z.number().min(0).optional(),
  loadouts: z.array(LoadoutStatsSchema).max(256),
  ...counters,
});

export const MatchResultSchema = z.object({
  settings: MatchSettingsSchema,
  seed: z.number().int().min(0),
  configVersion: z.string().max(16),
  balanceVersion: z.number().int().min(0),
  startTick: z.number().int().min(0),
  endTick: z.number().int().min(0),
  durationTicks: z.number().int().min(0),
  durationMs: z.number().int().min(0),
  winner: z.number().int().min(-1).max(1),
  score: z.tuple([z.number().int().min(0), z.number().int().min(0)]),
  participants: z.array(ParticipantSchema).max(64),
});

export const MatchRecordSchema = z.object({
  /** Idempotency key: the same round posted twice (retry) is stored once. */
  key: z.string().min(1).max(128),
  roomId: z.string().max(64),
  /** Wall-clock end of the round, ms since epoch (set by the server). */
  endedAt: z.number().int().positive(),
  result: MatchResultSchema,
});

export type MatchRecord = z.infer<typeof MatchRecordSchema>;

// Compile-time check: a MatchResult is a valid payload.
export function toMatchRecord(key: string, roomId: string, endedAt: number, result: MatchResult): MatchRecord {
  return { key, roomId, endedAt, result } satisfies MatchRecord;
}
