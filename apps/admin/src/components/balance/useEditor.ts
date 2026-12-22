'use client';

import {
  diffConfigs,
  parseGameConfig,
  type BotSkillConfig,
  type DropsConfig,
  type GameConfig,
  type HullConfig,
  type PaintConfig,
  type ProgressionConfig,
  type RankConfig,
  type ScoringConfig,
  type CpConfig,
  type CtfConfig,
  type StreaksConfig,
  type QuickChatConfig,
  type WeaponConfig,
} from '@tanks/shared';
import { useCallback, useMemo, useState } from 'react';
import { setDropTypeField, type DropTypeFields } from '@/lib/fields';

/** Removes keys set to undefined (an emptied optional field = "use the default"). */
function compact<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
}

/**
 * Editor state of one balance config: the working copy, its validation
 * (shared Zod schema via parseGameConfig, errors keyed by dotted path) and
 * its diff against the active version.
 */
export function useEditor(active: GameConfig, initial: GameConfig) {
  const [config, setConfig] = useState(initial);
  const [savedJson, setSavedJson] = useState(() => JSON.stringify(initial));

  const validation = useMemo(() => parseGameConfig(config), [config]);
  const errors = useMemo(() => {
    const m = new Map<string, string>();
    if (!validation.ok) {
      for (const e of validation.errors) {
        const i = e.indexOf(': ');
        const path = i > 0 ? e.slice(0, i) : '';
        if (!m.has(path)) m.set(path, i > 0 ? e.slice(i + 2) : e);
      }
    }
    return m;
  }, [validation]);
  const changes = useMemo(() => diffConfigs(active, config), [active, config]);
  const dirty = useMemo(() => JSON.stringify(config) !== savedJson, [config, savedJson]);

  const setWeapon = useCallback(
    (id: string, key: keyof WeaponConfig, v: unknown) =>
      setConfig((c) => ({ ...c, weapons: { ...c.weapons, [id]: compact({ ...c.weapons[id]!, [key]: v }) } })),
    [],
  );
  const setHull = useCallback(
    (id: string, key: keyof HullConfig, v: unknown) => setConfig((c) => ({ ...c, hulls: { ...c.hulls, [id]: compact({ ...c.hulls[id]!, [key]: v }) } })),
    [],
  );
  const setPaint = useCallback(
    (id: string, key: keyof PaintConfig, v: unknown) => setConfig((c) => ({ ...c, paints: { ...c.paints, [id]: { ...c.paints[id]!, [key]: v } } })),
    [],
  );
  /** Bot skill (stage 15a): any edit of the botSkill block. */
  const setBotSkill = useCallback((fn: (s: BotSkillConfig) => BotSkillConfig) => setConfig((c) => ({ ...c, botSkill: fn(c.botSkill) })), []);
  const setRule = useCallback((key: 'respawnMs' | 'spawnProtectionMs' | 'fallCreditMs', v: number) => setConfig((c) => ({ ...c, [key]: v })), []);
  const setScoring = useCallback((key: keyof ScoringConfig, v: unknown) => setConfig((c) => ({ ...c, scoring: { ...c.scoring, [key]: v } })), []);
  const setCtf = useCallback((key: keyof CtfConfig, v: unknown) => setConfig((c) => ({ ...c, ctf: { ...c.ctf, [key]: v } })), []);
  const setCp = useCallback((key: keyof CpConfig, v: unknown) => setConfig((c) => ({ ...c, cp: { ...c.cp, [key]: v } })), []);
  const setStreaks = useCallback((key: keyof Omit<StreaksConfig, 'tiers'>, v: unknown) => setConfig((c) => ({ ...c, streaks: { ...c.streaks, [key]: v } })), []);
  /** Edits milestone i; `null` removes it, i = length adds one (threshold +2). */
  const setStreakTier = useCallback(
    (i: number, v: Partial<StreaksConfig['tiers'][number]> | null) =>
      setConfig((c) => {
        const tiers = c.streaks.tiers;
        if (v === null) return { ...c, streaks: { ...c.streaks, tiers: tiers.filter((_, j) => j !== i) } };
        if (i >= tiers.length) return { ...c, streaks: { ...c.streaks, tiers: [...tiers, { kills: (tiers[tiers.length - 1]?.kills ?? 1) + 2, text: 'Серія!', ...v }] } };
        return { ...c, streaks: { ...c.streaks, tiers: tiers.map((t, j) => (j === i ? { ...t, ...v } : t)) } };
      }),
    [],
  );
  const setQuickChatCooldown = useCallback((v: number) => setConfig((c) => ({ ...c, quickChat: { ...c.quickChat, cooldownMs: v } })), []);
  /** Edits phrase i; `null` removes it, i = length adds one. */
  const setPhrase = useCallback(
    (i: number, v: Partial<QuickChatConfig['phrases'][number]> | null) =>
      setConfig((c) => {
        const list = c.quickChat.phrases;
        const phrases =
          v === null ? list.filter((_, j) => j !== i) : i >= list.length ? [...list, { text: 'Нова фраза', ...v }] : list.map((p, j) => (j === i ? { ...p, ...v } : p));
        return { ...c, quickChat: { ...c.quickChat, phrases } };
      }),
    [],
  );
  const setProgression = useCallback(
    (key: keyof Omit<ProgressionConfig, 'ranks'>, v: unknown) => setConfig((c) => ({ ...c, progression: { ...c.progression, [key]: v } })),
    [],
  );
  const setBotGear = useCallback(
    (key: keyof ProgressionConfig['botGear'], v: unknown) => setConfig((c) => ({ ...c, progression: { ...c.progression, botGear: { ...c.progression.botGear, [key]: v } } })),
    [],
  );
  const setDrops = useCallback(
    (key: keyof Omit<DropsConfig, 'types'>, v: unknown) => setConfig((c) => ({ ...c, drops: { ...c.drops, [key]: v } })),
    [],
  );
  /** A drop type field; content fields are flattened for the form (DropTypeFields). */
  const setDropType = useCallback(
    (id: string, key: keyof DropTypeFields, v: unknown) =>
      setConfig((c) => {
        const t = c.drops.types[id];
        if (!t) return c;
        const next = setDropTypeField(t, key, v);
        return { ...c, drops: { ...c.drops, types: { ...c.drops.types, [id]: next } } };
      }),
    [],
  );
  const setRank = useCallback(
    (i: number, key: keyof RankConfig, v: unknown) =>
      setConfig((c) => ({ ...c, progression: { ...c.progression, ranks: c.progression.ranks.map((r, j) => (j === i ? { ...r, [key]: v } : r)) } })),
    [],
  );
  /** Adds a rank after the last one (XP threshold +50%), or removes rank i. */
  const addRank = useCallback(
    () =>
      setConfig((c) => {
        const last = c.progression.ranks[c.progression.ranks.length - 1]!;
        const rank: RankConfig = { name: 'Новий ранг', xp: Math.max(last.xp + 100, Math.round(last.xp * 1.5)), icon: last.icon, grade: last.grade, crystals: last.crystals };
        return { ...c, progression: { ...c.progression, ranks: [...c.progression.ranks, rank] } };
      }),
    [],
  );
  const removeRank = useCallback(
    (i: number) => setConfig((c) => ({ ...c, progression: { ...c.progression, ranks: c.progression.ranks.filter((_, j) => j !== i) } })),
    [],
  );
  /** First error at or below a path (a field, or an onHit list). */
  const errorAt = useCallback(
    (path: string) => {
      for (const [p, msg] of errors) if (p === path || p.startsWith(`${path}.`)) return msg;
      return undefined;
    },
    [errors],
  );

  return {
    config,
    valid: validation.ok,
    errors,
    errorAt,
    changes,
    dirty,
    setWeapon,
    setHull,
    setPaint,
    setBotSkill,
    setRule,
    setScoring,
    setCtf,
    setCp,
    setStreaks,
    setStreakTier,
    setQuickChatCooldown,
    setPhrase,
    setProgression,
    setBotGear,
    setDrops,
    setDropType,
    setRank,
    addRank,
    removeRank,
    /** Whole-config edit (e.g. withBuiltInEconomy). */
    apply: (fn: (c: GameConfig) => GameConfig) => setConfig(fn),
    reset: (c: GameConfig) => {
      setConfig(c);
      setSavedJson(JSON.stringify(c));
    },
    markSaved: () => setSavedJson(JSON.stringify(config)),
  };
}

export type Editor = ReturnType<typeof useEditor>;
