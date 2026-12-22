import { cleanPlayerName, MAX_PLAYER_NAME, parseStoredLoadout, PLAYABLE_HULLS, type SettingsStorage } from '@tanks/shared';

/**
 * Local preferences. Name and garage are a cache of the account when signed
 * in (app/account.ts keeps them in sync), the only copy for a guest. Every
 * access survives a blocked storage.
 */
const KEYS = {
  // quality / allyBars / audio / shake: pre-6c, read once into `tanks.settings` (see legacySettings)
  quality: 'tanks.quality',
  loadout: 'tanks.loadout',
  name: 'tanks.name',
  lastBattle: 'tanks.lastBattle',
  token: 'tanks.token',
  guestId: 'tanks.guestId',
  allyBars: 'tanks.allyBars',
  audio: 'tanks.audio',
  shake: 'tanks.shake',
} as const;

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage unavailable */
  }
}

/**
 * Pre-6c separate keys → the first PlayerSettings (read once, when no
 * `tanks.settings` exists yet; parseSettings fills in the rest).
 */
export function legacySettings(): unknown {
  let audio: unknown = {};
  try {
    audio = JSON.parse(read(KEYS.audio) ?? '{}');
  } catch {
    /* corrupt value */
  }
  return {
    graphics: { quality: read(KEYS.quality) ?? undefined },
    audio,
    ui: { shake: read(KEYS.shake) !== 'off', allyBars: read(KEYS.allyBars) === 'damaged' ? 'damaged' : 'always' },
  };
}

/** localStorage behind the shared SettingsStore. */
export const localSettingsStorage: SettingsStorage = { get: read, set: write };

export interface Loadout {
  hullId: string;
  weaponId: string;
  /** Picked paint (stage 9c); absent = the default one. Checked against ownership where used. */
  paintId?: string;
}

function storedPaint(raw: string | null): string | undefined {
  try {
    const v = raw ? (JSON.parse(raw) as { paintId?: unknown }).paintId : undefined;
    return typeof v === 'string' ? v : undefined;
  } catch {
    return undefined;
  }
}

/** Guest garage; a pre-8.0 turret id is moved to the new one (and saved back), unknown -> default. */
export function loadLoadout(weaponIds: readonly string[]): Loadout {
  const l = parseStoredLoadout(read(KEYS.loadout), PLAYABLE_HULLS, weaponIds, { hullId: 'kharakternyk', weaponId: weaponIds[0] ?? '' });
  const raw = read(KEYS.loadout);
  const paintId = storedPaint(raw);
  const loadout: Loadout = paintId ? { hullId: l.hullId, weaponId: l.weaponId, paintId } : { hullId: l.hullId, weaponId: l.weaponId };
  if (l.migrated) saveLoadout(loadout);
  return loadout;
}

export function saveLoadout(l: Loadout): void {
  write(KEYS.loadout, JSON.stringify(l));
}

export function loadName(): string {
  const v = read(KEYS.name);
  return v ? cleanPlayerName(v) : '';
}

export function saveName(name: string): void {
  write(KEYS.name, name.slice(0, MAX_PLAYER_NAME));
}

/** The last "create battle" form, to prefill it next time. */
export function loadLastBattle(): unknown {
  try {
    return JSON.parse(read(KEYS.lastBattle) ?? 'null');
  } catch {
    return null;
  }
}

export function saveLastBattle(v: unknown): void {
  write(KEYS.lastBattle, JSON.stringify(v));
}

/**
 * Random id of this browser for guest play: leaving a battle and coming back
 * in the same round puts a guest back on their old team. Not a secret.
 */
export function loadGuestId(): string {
  let id = read(KEYS.guestId) ?? '';
  if (!/^[a-z0-9-]{8,64}$/i.test(id)) {
    id = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `g${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
    write(KEYS.guestId, id);
  }
  return id;
}

/** Game token of the signed-in account (empty = guest). */
export function loadToken(): string {
  return read(KEYS.token) ?? '';
}

export function saveToken(token: string): void {
  if (token) write(KEYS.token, token);
  else {
    try {
      localStorage.removeItem(KEYS.token);
    } catch {
      /* storage unavailable */
    }
  }
}
