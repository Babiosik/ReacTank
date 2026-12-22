import { BUY_REFUSAL_TEXT, GUEST_PROGRESS, UPGRADE_REFUSAL_TEXT, type UpgradeRefusal, type BuyRefusal, type ItemKind, type PlayerProgress, type PlayerSettings, type RewardMessage } from '@tanks/shared';
import { apiUrl } from '../net/serverConfig';
import { settings } from './settings';
import { loadToken, saveLoadout, saveName, saveToken, type Loadout } from './storage';

/** The signed-in account as the game sees it. */
export interface Account {
  id: number;
  name: string;
  role: string;
  garage: Loadout | null;
  /** null until this account saved settings once (then the local ones are uploaded). */
  settings?: unknown;
  /** XP, crystals, bought items (authoritative copy on the server; shown here). */
  progress: PlayerProgress;
}

const SAVE_DEBOUNCE_MS = 700;

interface Reply {
  token?: string;
  user?: Account;
  error?: string;
  /** map-draft: the map file. */
  map?: unknown;
}

/**
 * Account session of the game (stage 5b). The game talks only to its game
 * server, which forwards to the admin panel (`/api/account/*`). Signed in:
 * the account is the source of truth for the name and the garage, and the
 * local storage is a cache the rest of the game keeps reading; every change
 * is written back to the account. Guests keep playing on local storage.
 * Offline battles never need any of this.
 */
class AccountSession {
  token = loadToken();
  user: Account | null = null;
  /** Bumped on every change (useSyncExternalStore). */
  version = 0;
  private readonly listeners = new Set<() => void>();
  private serverUrl = '';
  private pending: { name?: string; garage?: Loadout; settings?: PlayerSettings } = {};
  private flushTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    // Every settings change goes to the account while signed in.
    settings.remote = (s) => this.save({ settings: s });
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private changed(): void {
    this.version++;
    for (const fn of this.listeners) fn();
  }

  private async call(method: 'POST' | 'PUT', path: string, body: unknown): Promise<{ status: number; reply: Reply }> {
    try {
      const res = await fetch(apiUrl(this.serverUrl, path), {
        method,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(5000),
      });
      return { status: res.status, reply: ((await res.json().catch(() => ({}))) as Reply) ?? {} };
    } catch {
      return { status: 0, reply: { error: 'сервер недоступний' } };
    }
  }

  /** Account → local cache (name, garage, settings). An account without settings gets the local ones. */
  private adopt(user: Account): void {
    user.progress ??= { ...GUEST_PROGRESS, hulls: [], weapons: [], mods: {} };
    this.user = user;
    saveName(user.name);
    if (user.garage) saveLoadout(user.garage);
    if (user.settings) settings.adopt(user.settings);
    else this.save({ settings: settings.current as PlayerSettings });
  }

  /** Restores the saved session (lobby start). A rejected token signs out; an unreachable server keeps it for later. */
  async restore(serverUrl: string): Promise<void> {
    this.serverUrl = serverUrl;
    if (!this.token) return;
    const { status, reply } = await this.call('POST', '/api/account/me', { token: this.token });
    if (status === 200 && reply.user) this.adopt(reply.user);
    else if (status === 401) this.logout();
    this.changed();
  }

  /** Returns an error message, or null on success. */
  async login(serverUrl: string, login: string, password: string): Promise<string | null> {
    this.serverUrl = serverUrl;
    const { status, reply } = await this.call('POST', '/api/account/login', { login, password });
    if (status !== 200 || !reply.token || !reply.user) {
      return status === 401 ? 'Невірний логін або пароль' : status === 503 ? 'Акаунти вимкнені на цьому сервері' : (reply.error ?? `помилка ${status}`);
    }
    this.token = reply.token;
    saveToken(reply.token);
    this.adopt(reply.user);
    this.changed();
    return null;
  }

  /** A map's draft for the editor's test drive (stage 13b): admin accounts only (the panel checks the role). */
  async mapDraft(serverUrl: string, mapId: string): Promise<{ map: unknown } | { error: string }> {
    this.serverUrl = serverUrl;
    if (!this.token) return { error: 'Увійди в лобі акаунтом адміністратора, щоб відкрити чернетку мапи' };
    const { status, reply } = await this.call('POST', '/api/account/map-draft', { token: this.token, mapId });
    if (status === 200 && reply.map) return { map: reply.map };
    if (status === 403) return { error: 'Чернетки мап відкриває лише адміністратор' };
    if (status === 401) return { error: 'Сесія закінчилась, увійди знову' };
    return { error: reply.error ?? `помилка ${status}` };
  }

  /** What the garage / battle may use: the account's progress, or a guest's starter kit. */
  ownership(): Readonly<PlayerProgress> {
    return this.user?.progress ?? GUEST_PROGRESS;
  }

  /** Buys a hull / turret (the server checks rank and crystals). Returns an error message, or null. */
  async buy(kind: ItemKind, id: string): Promise<string | null> {
    if (!this.user || !this.token) return 'Увійди в акаунт, щоб купувати';
    const { status, reply } = await this.call('POST', '/api/account/buy', { token: this.token, kind, id });
    if (status === 200 && reply.user) {
      this.user.progress = reply.user.progress;
      this.changed();
      return null;
    }
    if (status === 401) {
      this.logout();
      return 'Сесія закінчилась, увійди знову';
    }
    return BUY_REFUSAL_TEXT[reply.error as BuyRefusal] ?? reply.error ?? `помилка ${status}`;
  }

  /** Buys the next modification level of an owned item (the server checks order, rank and crystals). Error message or null. */
  async upgrade(kind: ItemKind, id: string, level: number): Promise<string | null> {
    if (!this.user || !this.token) return 'Увійди в акаунт, щоб покращувати';
    const { status, reply } = await this.call('POST', '/api/account/upgrade', { token: this.token, kind, id, level });
    if (status === 200 && reply.user) {
      this.user.progress = reply.user.progress;
      this.changed();
      return null;
    }
    if (status === 401) {
      this.logout();
      return 'Сесія закінчилась, увійди знову';
    }
    return UPGRADE_REFUSAL_TEXT[reply.error as UpgradeRefusal] ?? reply.error ?? `помилка ${status}`;
  }

  /** Round reward from the battle server: totals for the lobby (the server keeps the real ones). */
  applyReward(r: RewardMessage): void {
    if (!this.user) return;
    this.user.progress = { ...this.user.progress, xp: r.totalXp, crystals: r.totalCrystals };
    if (r.lastWinBonusAt !== undefined) this.user.progress.lastWinBonusAt = r.lastWinBonusAt;
    this.changed();
  }

  logout(): void {
    this.token = '';
    this.user = null;
    saveToken('');
    this.changed();
  }

  /** Name / garage / settings change: local cache now, the account in the background (signed in only). */
  save(patch: { name?: string; garage?: Loadout; settings?: PlayerSettings }): void {
    if (patch.name !== undefined) saveName(patch.name);
    if (patch.garage) saveLoadout(patch.garage);
    if (!this.user || !this.token) return;
    if (patch.garage) this.user.garage = patch.garage;
    // Typing a name sends one request once the typing stops, not one per key.
    Object.assign(this.pending, patch);
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = setTimeout(() => this.flush(), SAVE_DEBOUNCE_MS);
  }

  private flush(): void {
    const patch = this.pending;
    this.pending = {};
    this.flushTimer = null;
    if (!this.token) return;
    void this.call('PUT', '/api/account/me', { token: this.token, ...patch }).then(({ status, reply }) => {
      if (status === 200 && reply.user && this.user) this.user.name = reply.user.name;
    });
  }
}

export const account = new AccountSession();
