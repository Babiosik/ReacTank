import type { GameConfig } from './types';

/** One changed value between two configs. `undefined` = the field is absent on that side. */
export interface ConfigChange {
  /** Dotted path, e.g. `weapons.kotyhoroshko.reloadMs`; arrays (onHit) compare as a whole. */
  path: string;
  before: unknown;
  after: unknown;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function walk(a: unknown, b: unknown, path: string, out: ConfigChange[]): void {
  if (isPlainObject(a) && isPlainObject(b)) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of keys) walk(a[k], b[k], path ? `${path}.${k}` : k, out);
    return;
  }
  if (Array.isArray(a) && Array.isArray(b) ? JSON.stringify(a) === JSON.stringify(b) : Object.is(a, b)) return;
  out.push({ path, before: a, after: b });
}

/** Field-level differences `from` -> `to` (draft vs active in the admin panel), in key order. */
export function diffConfigs(from: GameConfig, to: GameConfig): ConfigChange[] {
  const out: ConfigChange[] = [];
  walk(from, to, '', out);
  return out;
}
