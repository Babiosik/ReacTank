'use client';

import { diffConfigs, parseGameConfig, type BotProfile, type GameConfig, type HullConfig, type ScoringConfig, type WeaponConfig } from '@tanks/shared';
import { useCallback, useMemo, useState } from 'react';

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
  const setBot = useCallback(
    (id: string, key: keyof BotProfile, v: unknown) =>
      setConfig((c) => ({ ...c, botProfiles: { ...c.botProfiles, [id]: { ...c.botProfiles[id]!, [key]: v } } })),
    [],
  );
  const setRespawn = useCallback((v: number) => setConfig((c) => ({ ...c, respawnMs: v })), []);
  const setScoring = useCallback((key: keyof ScoringConfig, v: unknown) => setConfig((c) => ({ ...c, scoring: { ...c.scoring, [key]: v } })), []);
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
    setBot,
    setRespawn,
    setScoring,
    reset: (c: GameConfig) => {
      setConfig(c);
      setSavedJson(JSON.stringify(c));
    },
    markSaved: () => setSavedJson(JSON.stringify(config)),
  };
}

export type Editor = ReturnType<typeof useEditor>;
