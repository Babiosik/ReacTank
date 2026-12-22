import { z } from 'zod';
import { MAX_RANKS } from '../config/schema';
import { MAPS, type MapDef } from '../maps';
import { MIN_CONTROL_POINTS } from '../maps/format';

/** Game modes; each has its rules in MODES (rules.ts). */
export const MODE_IDS = ['tdm', 'ctf', 'cp'] as const;
export type ModeId = (typeof MODE_IDS)[number];

/** Round limits a mode may use (besides the time limit, which every mode has). */
export const MODE_LIMITS = ['killLimit', 'captureLimit', 'pointLimit'] as const;
export type ModeLimit = (typeof MODE_LIMITS)[number];

/**
 * What a mode needs from settings and maps (data; the rules are in MODES):
 * its score limit field and default, and the mode objects a map must have.
 */
export interface ModeDef {
  /** The score limit of this mode ("kills" / "captures"). */
  limit: ModeLimit;
  defaultLimit: number;
  /** A map supports the mode (its objects are there). */
  supports(def: MapDef): boolean;
}

const hasBothFlags = (def: MapDef) => [0, 1].every((t) => (def.modeObjects ?? []).some((o) => o.type === 'flag' && o.team === t));

const hasPoints = (def: MapDef) => (def.modeObjects ?? []).filter((o) => o.type === 'point').length >= MIN_CONTROL_POINTS;

export const MODE_DEFS: Record<ModeId, ModeDef> = {
  tdm: { limit: 'killLimit', defaultLimit: 20, supports: () => true },
  ctf: { limit: 'captureLimit', defaultLimit: 3, supports: hasBothFlags },
  cp: { limit: 'pointLimit', defaultLimit: 800, supports: hasPoints },
};

/** Modes a map supports (team deathmatch always). */
export function mapModes(def: MapDef): ModeId[] {
  return MODE_IDS.filter((m) => MODE_DEFS[m].supports(def));
}

export const MAX_BATTLE_NAME = 32;
export const MAX_PLAYER_NAME = 16;
export const MIN_TIME_LIMIT_MS = 60_000;
export const MAX_TIME_LIMIT_MS = 60 * 60_000;
export const MAX_KILL_LIMIT = 999;
export const MAX_CAPTURE_LIMIT = 99;
export const MAX_POINT_LIMIT = 9999;
export const MAX_BOTS_PER_TEAM = 16;

/** Settings saved before stage 15a carry `botDifficulty` (easy / normal / hard): bots play by their rank now, the field is dropped. */
function dropLegacy(v: unknown): unknown {
  if (typeof v !== 'object' || v === null || Array.isArray(v) || !('botDifficulty' in v)) return v;
  const { botDifficulty: _, ...rest } = v as Record<string, unknown>;
  return rest;
}

/**
 * Battle settings, chosen in "create battle". The shape is checked here;
 * map-dependent rules (known map, seats per team, at least one limit) in
 * parseMatchSettings. The schema doubles as the stage 5 admin / DB schema.
 */
export const MatchSettingsSchema = z.preprocess(dropLegacy, z
  .object({
    name: z.string().trim().min(1).max(MAX_BATTLE_NAME),
    mapId: z.string().min(1).max(32),
    mode: z.enum(MODE_IDS),
    /** Team kills that end the round (team deathmatch). */
    killLimit: z.number().int().min(1).max(MAX_KILL_LIMIT).optional(),
    /** Flag captures that end the round (capture the flag). */
    captureLimit: z.number().int().min(1).max(MAX_CAPTURE_LIMIT).optional(),
    /** Team score (held control points pay every second) that ends the round (control points). */
    pointLimit: z.number().int().min(1).max(MAX_POINT_LIMIT).optional(),
    /** Round length; the round also ends here if the kill limit is not reached first. */
    timeLimitMs: z.number().int().min(MIN_TIME_LIMIT_MS).max(MAX_TIME_LIMIT_MS).optional(),
    /** Seats per team. Bots fill every seat no human holds; a human takes a bot's seat. */
    botsPerTeam: z.number().int().min(1).max(MAX_BOTS_PER_TEAM),
    /**
     * Rank (1-based) of whoever created the battle, fixed at creation (the
     * creator leaving changes nothing): bot ranks are rolled around it. Set
     * by the server from the creator's account (guest = 1) / offline from the
     * local account; whatever a client sends is overwritten. Missing = 1.
     */
    creatorRank: z.number().int().min(1).max(MAX_RANKS).optional(),
    /**
     * Dev only (admin): every bot plays with the skill of this rank (its own
     * rank, name and gear stay). The server drops it unless the creator is an
     * admin; offline it comes from the hidden test drive switch.
     */
    botSkillRank: z.number().int().min(1).max(MAX_RANKS).optional(),
  })
  .strict());

export type MatchSettings = z.infer<typeof MatchSettingsSchema>;

const LIMIT_WORDS: Record<ModeLimit, string> = { killLimit: 'kill', captureLimit: 'capture', pointLimit: 'score' };

export type SettingsResult ={ ok: true; settings: MatchSettings } | { ok: false; error: string };

/** Seats each team can have on a map [blue, red] (MapDef.teamSize). */
export function mapTeamCapacity(def: MapDef): [number, number] {
  return [def.teamSize[0], def.teamSize[1]];
}

/** Seats of a team: botsPerTeam, capped by the map's team size (practice maps can be asymmetric). */
export function teamSeats(settings: MatchSettings, team: number, def: MapDef = MAPS[settings.mapId]!): number {
  return Math.min(settings.botsPerTeam, mapTeamCapacity(def)[team]!);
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
  const mode = MODE_DEFS[s.mode];
  if (!mode.supports(def)) return { ok: false, error: `mapId: '${s.mapId}' has no ${s.mode} objects` };
  for (const l of MODE_LIMITS) {
    if (l !== mode.limit && s[l] !== undefined) return { ok: false, error: `${l}: not a ${s.mode} limit` };
  }
  if (s[mode.limit] === undefined && s.timeLimitMs === undefined) {
    return { ok: false, error: `a ${LIMIT_WORDS[mode.limit]} limit or a time limit is required` };
  }
  const cap = mapTeamCapacity(def);
  const max = def.battle ? Math.min(cap[0], cap[1]) : Math.max(cap[0], cap[1]);
  if (s.botsPerTeam > max) return { ok: false, error: `botsPerTeam: at most ${max} on '${s.mapId}'` };
  return { ok: true, settings: s };
}

/** Defaults of the "create battle" form (and of the dev shortcuts); limits follow the mode. */
export function defaultMatchSettings(overrides: Partial<MatchSettings> = {}): MatchSettings {
  const mapId = overrides.mapId ?? 'sandbox';
  const def = MAPS[mapId];
  const cap = def ? mapTeamCapacity(def) : [5, 5];
  const seats = def && !def.battle ? Math.max(cap[0]!, cap[1]!) : Math.min(cap[0]!, cap[1]!);
  const mode = overrides.mode ?? 'tdm';
  const md = MODE_DEFS[mode];
  return {
    name: 'Бій',
    mapId,
    mode,
    [md.limit]: md.defaultLimit,
    timeLimitMs: 10 * 60_000,
    botsPerTeam: seats,
    ...overrides,
  };
}

/** Settings switched to another mode: the old mode's score limit gives way to the new one's default. */
export function withMode(s: MatchSettings, mode: ModeId): MatchSettings {
  const { killLimit: _k, captureLimit: _c, pointLimit: _p, ...rest } = s;
  const md = MODE_DEFS[mode];
  return { ...rest, mode, [md.limit]: md.defaultLimit };
}

/** Battle maps for the "create battle" form (of a mode: only the maps that support it). */
export function battleMaps(mode?: ModeId): MapDef[] {
  return Object.values(MAPS).filter((m) => m.battle && (!mode || MODE_DEFS[mode].supports(m)));
}

/** Display name from untrusted input: no control characters, trimmed, at most MAX_PLAYER_NAME chars. */
export function cleanPlayerName(raw: unknown): string {
  if (typeof raw !== 'string') return 'Гравець';
  // eslint-disable-next-line no-control-regex
  const s = raw.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e]/g, '').trim().slice(0, MAX_PLAYER_NAME).trim();
  return s || 'Гравець';
}
