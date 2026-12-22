import type { HullConfig } from '../config/types';
import type { GridMap } from '../map';
import arenaJson from './arena.json' with { type: 'json' };
import { buildGridMap } from './build';
import { mapDataOrThrow, parseMapData, type MapData } from './format';
import sandboxJson from './sandbox.json' with { type: 'json' };

export * from './format';
export * from './build';
export * from './ascii';
export * from './limits';
export * from './symmetry';
export * from './thumbnail';
export * from './houses';

/** A map definition = a map file (see `format.ts`). */
export type MapDef = MapData;

/**
 * Built-in maps (JSON files in this folder): offline mode, the admin's first
 * seed, and the server's maps until it has pulled the published ones.
 */
export const BUILTIN_MAPS: Record<string, MapData> = {
  sandbox: mapDataOrThrow(sandboxJson),
  arena: mapDataOrThrow(arenaJson),
};

/**
 * Maps known to this process: the built-ins until `setMaps` installs another
 * set (the game server: the admin's published maps; the game client: the
 * server's list). Entries are never mutated, only replaced, so a battle that
 * holds a map object keeps playing it whatever gets published later.
 */
export const MAPS: Record<string, MapData> = { ...BUILTIN_MAPS };
/** Admin version of each map in MAPS (0 = built-in). */
export const MAP_VERSIONS: Record<string, number> = Object.fromEntries(Object.keys(BUILTIN_MAPS).map((id) => [id, 0]));

/** Thumbnail PNG of each map in MAPS that has one (data URL, made when the admin publishes it). */
export const MAP_THUMBS: Record<string, string> = {};

/** A map with its admin version (0 = built-in): what the admin publishes and the server lists. */
export interface VersionedMap {
  version: number;
  map: MapData;
  /** Top-view PNG as a data URL (stage 13b; built-ins have none: the lobby draws them). */
  thumb?: string;
}

/** Longest accepted thumbnail data URL (a 160 px PNG is a few KB). */
const MAX_THUMB_CHARS = 200_000;
const thumbOk = (t: unknown): t is string => typeof t === 'string' && t.startsWith('data:image/png;base64,') && t.length <= MAX_THUMB_CHARS;

/** Replaces the known maps (validated by the caller). An empty set keeps the built-ins. */
export function setMaps(entries: readonly VersionedMap[]): void {
  const list: readonly VersionedMap[] = entries.length ? entries : Object.values(BUILTIN_MAPS).map((map) => ({ version: 0, map }));
  for (const id of Object.keys(MAPS)) delete MAPS[id];
  for (const id of Object.keys(MAP_VERSIONS)) delete MAP_VERSIONS[id];
  for (const id of Object.keys(MAP_THUMBS)) delete MAP_THUMBS[id];
  for (const e of list) {
    MAPS[e.map.id] = e.map;
    MAP_VERSIONS[e.map.id] = e.version;
    if (e.thumb) MAP_THUMBS[e.map.id] = e.thumb;
  }
}

/**
 * Validates a `{ maps: [{ version, map }] }` body (admin `/api/maps/active`,
 * game server `/api/maps`). Invalid entries are dropped and reported; never throws.
 */
export function parseMapList(body: unknown, hulls?: Record<string, HullConfig>): { maps: VersionedMap[]; errors: string[] } {
  const maps: VersionedMap[] = [];
  const errors: string[] = [];
  const list = (body as { maps?: unknown } | null)?.maps;
  if (!Array.isArray(list)) return { maps, errors: ['no map list'] };
  for (const e of list as { version?: unknown; map?: unknown; thumb?: unknown }[]) {
    const version = e?.version;
    if (typeof version !== 'number' || !Number.isInteger(version) || version < 0) {
      errors.push('a map without a version');
      continue;
    }
    const r = parseMapData(e.map, hulls);
    if (r.ok) maps.push(thumbOk(e.thumb) ? { version, map: r.map, thumb: e.thumb } : { version, map: r.map });
    else errors.push(`${(e.map as { id?: string } | undefined)?.id ?? '?'} v${version}: ${r.errors.slice(0, 3).join('; ')}`);
  }
  return { maps, errors };
}

/** The known maps with their versions, battle maps first (lists, `/api/maps`). */
export function listMaps(): VersionedMap[] {
  return Object.values(MAPS)
    .sort((a, b) => Number(b.battle) - Number(a.battle) || a.name.localeCompare(b.name))
    .map((map) => {
      const thumb = MAP_THUMBS[map.id];
      return thumb ? { version: MAP_VERSIONS[map.id] ?? 0, map, thumb } : { version: MAP_VERSIONS[map.id] ?? 0, map };
    });
}

export const DEFAULT_MAP = 'sandbox';

/** The grid map of a map definition (allocates; once per battle). */
export function loadMap(def: MapData, hulls?: Record<string, HullConfig>): GridMap {
  return buildGridMap(def, hulls);
}
