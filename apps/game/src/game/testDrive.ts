import {
  defaultMatchSettings,
  listMaps,
  MAX_RANKS,
  parseMapData,
  parseMatchSettings,
  setMaps,
  type HullConfig,
  type MatchSettings,
} from '@tanks/shared';
import type { OfflineOptions } from './OfflineMode';

/**
 * Map editor test drive / 3D preview (stage 13b): the editor opens the game
 * with `?map=draft:<id>` (+ `bots=0|1`, or `view=free`; `botRank=N` = every bot
 * plays with the skill of rank N, the admin Bots page dev switch). The game fetches
 * that map's draft through its server with the player's game token (admin
 * accounts only, checked by the panel), installs it in this tab only and
 * starts an offline battle on it. Nothing is published.
 */
export interface TestDriveRequest {
  mapId: string;
  /** bots = a normal offline battle; alone = every other tank benched; free = fly camera, no tank. */
  kind: 'bots' | 'alone' | 'free';
  /** Dev switch (stage 15a): every bot plays with the skill of this rank. */
  botRank?: number;
}

const DRAFT = /^draft:([a-z0-9][a-z0-9-]{0,31})$/;

export function parseTestDrive(search: string): TestDriveRequest | null {
  const q = new URLSearchParams(search);
  const m = DRAFT.exec(q.get('map') ?? '');
  if (!m) return null;
  const rank = Number(q.get('botRank'));
  const botRank = Number.isInteger(rank) && rank >= 1 && rank <= MAX_RANKS ? rank : undefined;
  return { mapId: m[1]!, kind: q.get('view') === 'free' ? 'free' : q.get('bots') === '0' ? 'alone' : 'bots', ...(botRank ? { botRank } : {}) };
}

export type DraftReply = { map: unknown } | { error: string };

export type PreparedTestDrive =
  | { ok: true; settings: MatchSettings; offline: OfflineOptions; freeCamera: boolean }
  | { ok: false; error: string };

/**
 * Fetches the draft (`fetchDraft` = the account call), validates it against
 * the hulls the battle runs with, puts it into this tab's map registry in
 * place of the published map of the same id, and builds the battle settings.
 */
export async function prepareTestDrive(
  req: TestDriveRequest,
  fetchDraft: (mapId: string) => Promise<DraftReply>,
  hulls: Record<string, HullConfig>,
): Promise<PreparedTestDrive> {
  const reply = await fetchDraft(req.mapId);
  if ('error' in reply) return { ok: false, error: reply.error };
  const parsed = parseMapData(reply.map, hulls);
  if (!parsed.ok) return { ok: false, error: `Чернетка мапи з помилками: ${parsed.errors.slice(0, 2).join('; ')}` };
  const map = parsed.map;
  if (map.id !== req.mapId) return { ok: false, error: `Сервер прислав іншу мапу (${map.id})` };
  setMaps([...listMaps().filter((e) => e.map.id !== map.id), { version: 0, map }]);
  const s = parseMatchSettings(defaultMatchSettings({ mapId: map.id, ...(req.botRank ? { botSkillRank: req.botRank } : {}) }), { allowPractice: true });
  if (!s.ok) return { ok: false, error: s.error };
  if (req.kind === 'free') {
    return {
      ok: true,
      settings: s.settings,
      freeCamera: true,
      offline: { bench: 'all', banner: `3D-перегляд «${map.name}»: WASD — рух, Q / E — вниз / вгору, Shift — швидше, клік і миша — огляд, Esc — меню` },
    };
  }
  return {
    ok: true,
    settings: s.settings,
    freeCamera: false,
    offline: { bench: req.kind === 'alone' ? 'bots' : undefined, banner: `Тест-драйв чернетки «${map.name}»${req.kind === 'alone' ? ' (без ботів)' : req.botRank ? ` · боти як на званні ${req.botRank}` : ''}` },
  };
}
