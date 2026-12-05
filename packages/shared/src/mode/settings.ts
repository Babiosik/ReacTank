import { z } from 'zod';
import { BOT_DIFFICULTIES } from '../config';
import { MAPS, type MapDef } from '../maps';

/** Game modes; each has its rules in MODES (rules.ts). */
export const MODE_IDS = ['tdm'] as const;
export type ModeId = (typeof MODE_IDS)[number];

export const MAX_BATTLE_NAME = 32;
export const MAX_PLAYER_NAME = 16;
export const MIN_TIME_LIMIT_MS = 60_000;
export const MAX_TIME_LIMIT_MS = 60 * 60_000;
export const MAX_KILL_LIMIT = 999;
export const MAX_BOTS_PER_TEAM = 16;

/**
 * Battle settings, chosen in "create battle". The shape is checked here;
 * map-dependent rules (known map, seats per team, at least one limit) in
 * parseMatchSettings. The schema doubles as the stage 5 admin / DB schema.
 */
export const MatchSettingsSchema = z
  .object({
    name: z.string().trim().min(1).max(MAX_BATTLE_NAME),
    mapId: z.string().min(1).max(32),
    mode: z.enum(MODE_IDS),
    /** Team kills that end the round. */
    killLimit: z.number().int().min(1).max(MAX_KILL_LIMIT).optional(),
    /** Round length; the round also ends here if the kill limit is not reached first. */
    timeLimitMs: z.number().int().min(MIN_TIME_LIMIT_MS).max(MAX_TIME_LIMIT_MS).optional(),
    botDifficulty: z.enum(BOT_DIFFICULTIES),
    /** Seats per team. Bots fill every seat no human holds; a human takes a bot's seat. */
    botsPerTeam: z.number().int().min(1).max(MAX_BOTS_PER_TEAM),
  })
  .strict();

export type MatchSettings = z.infer<typeof MatchSettingsSchema>;

export type SettingsResult = { ok: true; settings: MatchSettings } | { ok: false; error: string };

/** Spawn points of each team on a map: team 0 = `P` + `b`, team 1 = `B`. */
export function mapTeamCapacity(def: MapDef): [number, number] {
  let a = 0;
  let b = 0;
  for (const row of def.rows) {
    for (const ch of row) {
      if (ch === 'P' || ch === 'b') a++;
      else if (ch === 'B') b++;
    }
  }
  return [a, b];
}

/** Seats of a team: botsPerTeam, capped by the team's spawns (practice maps can be asymmetric). */
export function teamSeats(settings: MatchSettings, team: number): number {
  return Math.min(settings.botsPerTeam, mapTeamCapacity(MAPS[settings.mapId]!)[team]!);
}

/**
 * Full validation of untrusted settings (server, offline form). Practice maps
 * (MapDef.battle = false) pass only with `allowPractice` (dev shortcuts).
 */
export function parseMatchSettings(input: unknown, opts: { allowPractice?: boolean } = {}): SettingsResult {
  const r = MatchSettingsSchema.safeParse(input);
  if (!r.success) {
    const issue = r.error.issues[0];
    return { ok: false, error: `${issue?.path.join('.') || 'settings'}: ${issue?.message ?? 'invalid'}` };
  }
  const s = r.data;
  const def = MAPS[s.mapId];
  if (!def) return { ok: false, error: `mapId: unknown map '${s.mapId}'` };
  if (!def.battle && !opts.allowPractice) return { ok: false, error: `mapId: '${s.mapId}' is a practice map` };
  if (s.killLimit === undefined && s.timeLimitMs === undefined) {
    return { ok: false, error: 'a kill limit or a time limit is required' };
  }
  const cap = mapTeamCapacity(def);
  const max = def.battle ? Math.min(cap[0], cap[1]) : Math.max(cap[0], cap[1]);
  if (s.botsPerTeam > max) return { ok: false, error: `botsPerTeam: at most ${max} on '${s.mapId}'` };
  return { ok: true, settings: s };
}

/** Defaults of the "create battle" form (and of the dev shortcuts). */
export function defaultMatchSettings(overrides: Partial<MatchSettings> = {}): MatchSettings {
  const mapId = overrides.mapId ?? 'sandbox';
  const def = MAPS[mapId];
  const cap = def ? mapTeamCapacity(def) : [5, 5];
  const seats = def && !def.battle ? Math.max(cap[0]!, cap[1]!) : Math.min(cap[0]!, cap[1]!);
  return {
    name: 'Бій',
    mapId,
    mode: 'tdm',
    killLimit: 20,
    timeLimitMs: 10 * 60_000,
    botDifficulty: 'normal',
    botsPerTeam: seats,
    ...overrides,
  };
}

/** Battle maps for the "create battle" form. */
export function battleMaps(): MapDef[] {
  return Object.values(MAPS).filter((m) => m.battle);
}

/** Display name from untrusted input: no control characters, trimmed, at most MAX_PLAYER_NAME chars. */
export function cleanPlayerName(raw: unknown): string {
  if (typeof raw !== 'string') return 'Гравець';
  // eslint-disable-next-line no-control-regex
  const s = raw.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e]/g, '').trim().slice(0, MAX_PLAYER_NAME).trim();
  return s || 'Гравець';
}
