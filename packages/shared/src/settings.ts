import { z } from 'zod';
import { CONTROL_SCHEMES, DEFAULT_SCHEME } from './controls';

/**
 * Player settings (stage 6c): graphics, sound, interface, controls. One Zod
 * schema shared by the game (local storage + account sync) and the admin
 * (stored as JSON on the account). Every field falls back to its default on
 * its own, so an old or half-broken blob never wipes the rest.
 */
export const QUALITY_CHOICES = ['auto', 'low', 'medium', 'high', 'ultra'] as const;

const vol = (d: number) => z.number().min(0).max(1).catch(d);
const bool = (d: boolean) => z.boolean().catch(d);

export const GraphicsSettingsSchema = z.object({
  quality: z.enum(QUALITY_CHOICES).catch('auto'),
  /** Manual render scale (ignored while quality = auto: auto-quality drives it). */
  renderScale: z.number().min(0.5).max(1).catch(1),
  showFps: bool(true),
});

export const AudioSettingsSchema = z.object({
  master: vol(0.8),
  sfx: vol(1),
  engine: vol(0.7),
  ui: vol(0.8),
  muted: bool(false),
  /** Sound of team quick chat phrases (the bubble and the feed row stay). */
  quickChatSound: bool(true),
});

export const InterfaceSettingsSchema = z.object({
  shake: bool(true),
  vignette: bool(true),
  enemyNames: bool(true),
  allyBars: z.enum(['always', 'damaged']).catch('always'),
});

export const ControlSettingsSchema = z.object({
  scheme: z.enum(CONTROL_SCHEMES).catch(DEFAULT_SCHEME),
  mouseSensitivity: z.number().min(0.2).max(3).catch(1),
});

const section = <T extends z.ZodObject>(s: T) => s.catch(() => s.parse({}));

export const PlayerSettingsSchema = z.object({
  graphics: section(GraphicsSettingsSchema),
  audio: section(AudioSettingsSchema),
  ui: section(InterfaceSettingsSchema),
  controls: section(ControlSettingsSchema),
});

export type PlayerSettings = z.infer<typeof PlayerSettingsSchema>;
export type GraphicsSettings = PlayerSettings['graphics'];
export type AudioSettings = PlayerSettings['audio'];
export type InterfaceSettings = PlayerSettings['ui'];
export type ControlSettings = PlayerSettings['controls'];
export type SettingsSection = keyof PlayerSettings;

/** Anything (stored JSON, account reply) → complete, valid settings. */
export function parseSettings(input: unknown): PlayerSettings {
  const r = PlayerSettingsSchema.safeParse(input && typeof input === 'object' ? input : {});
  return r.success ? r.data : PlayerSettingsSchema.parse({});
}

export function defaultSettings(): PlayerSettings {
  return parseSettings({});
}

/** Partial update of some sections; the result is re-validated. */
export type SettingsPatch = { [K in SettingsSection]?: Partial<PlayerSettings[K]> };

export function mergeSettings(base: Readonly<PlayerSettings>, patch: SettingsPatch): PlayerSettings {
  return parseSettings({
    graphics: { ...base.graphics, ...patch.graphics },
    audio: { ...base.audio, ...patch.audio },
    ui: { ...base.ui, ...patch.ui },
    controls: { ...base.controls, ...patch.controls },
  });
}

/** Key-value storage the store persists to (localStorage in the browser, a Map in tests). */
export interface SettingsStorage {
  get(key: string): string | null;
  set(key: string, value: string): void;
}

export const SETTINGS_KEY = 'tanks.settings';

/**
 * The one copy of the settings on a client. Guests: local storage only.
 * Signed in: the account is the source of truth (`adopt` on login / restore),
 * local storage stays a cache, every change is also handed to `remote`
 * (the account save, debounced by the caller).
 */
export class SettingsStore {
  private value: PlayerSettings;
  /** Bumped on every change (useSyncExternalStore). */
  version = 0;
  remote: ((s: PlayerSettings) => void) | null = null;
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly storage: SettingsStorage,
    /** Builds settings when nothing is stored yet (e.g. from pre-6c keys). */
    legacy: () => unknown = () => ({}),
  ) {
    const raw = storage.get(SETTINGS_KEY);
    let stored: unknown = null;
    try {
      stored = raw ? JSON.parse(raw) : null;
    } catch {
      stored = null;
    }
    this.value = parseSettings(stored ?? legacy());
  }

  get current(): Readonly<PlayerSettings> {
    return this.value;
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** A local change: stored, pushed to the account (if any), listeners notified. */
  update(patch: SettingsPatch): void {
    this.value = mergeSettings(this.value, patch);
    this.persist();
    this.remote?.(this.value);
    this.changed();
  }

  /** Settings from the account replace the local ones (not echoed back). */
  adopt(input: unknown): void {
    if (input === null || input === undefined) return;
    this.value = parseSettings(input);
    this.persist();
    this.changed();
  }

  private persist(): void {
    this.storage.set(SETTINGS_KEY, JSON.stringify(this.value));
  }

  private changed(): void {
    this.version++;
    for (const fn of this.listeners) fn();
  }
}
