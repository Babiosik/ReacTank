import { z } from 'zod';
import { MatchSettingsSchema } from './settings';
import type { MatchResult } from './stats';
import type { AccountReward } from '../progression';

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
  /** Modification levels (stage 9b); absent in older records = M0. */
  hullLevel: z.number().int().min(0).max(3).optional(),
  weaponLevel: z.number().int().min(0).max(3).optional(),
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
  /** Rank shown in the round (stage 9a); absent in older records. */
  rank: z.number().int().min(0).max(64).optional(),
  /** Longest kill streak; absent in rounds recorded before streaks (shown as "—"). */
  longestStreak: z.number().int().min(0).max(999).optional(),
  loadouts: z.array(LoadoutStatsSchema).max(256),
  /** Supply drops picked up / their crystals credited (stage 12b); absent in older records = 0. */
  boxes: z.number().int().min(0).max(100_000).default(0),
  boxCrystals: z.number().int().min(0).max(1_000_000).default(0),
  /** Buff / medkit drops picked up by drop type id (stage 12c); absent in older records = none. */
  buffs: z.record(z.string().max(32), z.number().int().min(0).max(100_000)).default({}),
  /** Capture the flag (stage 16a); absent in older records / other modes = 0. */
  steals: z.number().int().min(0).max(10_000).default(0),
  captures: z.number().int().min(0).max(10_000).default(0),
  returns: z.number().int().min(0).max(10_000).default(0),
  /** Control points (stage 16b); absent in older records / other modes = 0. */
  pointCaptures: z.number().int().min(0).max(10_000).default(0),
  pointNeutralizes: z.number().int().min(0).max(10_000).default(0),
  ...counters,
});

const teamPair = z.tuple([z.number().int().min(0).max(10_000), z.number().int().min(0).max(10_000)]);

const DropCountsSchema = z.object({
  picked: z.number().int().min(0),
  bots: z.number().int().min(0),
  expired: z.number().int().min(0),
});

export const MatchResultSchema = z.object({
  settings: MatchSettingsSchema,
  seed: z.number().int().min(0),
  configVersion: z.string().max(16),
  balanceVersion: z.number().int().min(0),
  /** Rounds posted before stage 13a have none: built-in map. */
  mapVersion: z.number().int().min(0).default(0),
  startTick: z.number().int().min(0),
  endTick: z.number().int().min(0),
  durationTicks: z.number().int().min(0),
  durationMs: z.number().int().min(0),
  winner: z.number().int().min(-1).max(1),
  score: z.tuple([z.number().int().min(0), z.number().int().min(0)]),
  participants: z.array(ParticipantSchema).max(64),
  drops: z.record(z.string().max(32), DropCountsSchema).optional(),
  ctf: z.object({ captures: teamPair, steals: teamPair, returns: teamPair }).optional(),
  cp: z.object({ captures: teamPair, neutralizes: teamPair }).optional(),
});

export const MatchRecordSchema = z.object({
  /** Idempotency key: the same round posted twice (retry) is stored once. */
  key: z.string().min(1).max(128),
  roomId: z.string().max(64),
  /** Wall-clock end of the round, ms since epoch (set by the server). */
  endedAt: z.number().int().positive(),
  result: MatchResultSchema,
  /**
   * Progression rewards the server computed for this round (roundRewards):
   * credited by the admin together with the match, so once per key. Absent = none.
   */
  rewards: z
    .array(
      z.object({
        accountId: z.number().int().positive(),
        xp: z.number().int().min(0).max(1_000_000),
        crystals: z.number().int().min(0).max(1_000_000),
        /** Supply drop crystals (stage 12b), not multiplied by the first win; absent in older records = 0. */
        boxCrystals: z.number().int().min(0).max(1_000_000).optional(),
      }),
    )
    .max(64)
    .optional(),
});

export type MatchRecord = z.infer<typeof MatchRecordSchema>;

// Compile-time check: a MatchResult is a valid payload.
export function toMatchRecord(key: string, roomId: string, endedAt: number, result: MatchResult, rewards: AccountReward[] = []): MatchRecord {
  return { key, roomId, endedAt, result, rewards } satisfies MatchRecord;
}
