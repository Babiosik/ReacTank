import './style.css';
import { createDefaultConfig, DEFAULT_PORT, defaultMatchSettings, MAPS, parseMatchSettings, type MatchSettings } from '@tanks/shared';
import { account } from './app/account';
import { Graphics } from './app/Graphics';
import { loadLoadout, loadName, type Loadout } from './app/storage';
import { BattleSession } from './game/BattleSession';
import type { GameMode } from './game/GameMode';
import { OfflineMode } from './game/OfflineMode';
import { mountGarage, mountLobby, mountSettings, type StartRequest } from './lobby/mount';
import { GaragePreview } from './render/GaragePreview';

const LOBBY_BG = 0x141a21;

/**
 * Server address: `?server=ws://host:port`, else VITE_SERVER_URL, else this
 * page's host on port 2567 (the usual LAN / Tailscale setup). The lobby
 * copes with an unreachable server (offline battles still work).
 */
function serverUrl(): string {
  const q = new URLSearchParams(location.search);
  const v = q.get('server')?.trim();
  if (v) return v;
  const env = (import.meta.env.VITE_SERVER_URL as string | undefined)?.trim();
  if (env) return env;
  return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.hostname || 'localhost'}:${DEFAULT_PORT}`;
}

/**
 * Hidden dev shortcuts (no UI links them): `?offline`, `?map=arena` and / or
 * `?seed=123` skip the lobby and start an offline battle with default
 * settings; the seed makes spawns and bot decisions reproducible for
 * debugging. Practice maps are allowed here only.
 */
function quickBattle(): { settings: MatchSettings; seed?: number } | null {
  const q = new URLSearchParams(location.search);
  if (!q.has('offline') && !q.has('map') && !q.has('seed')) return null;
  const map = q.get('map');
  const parsed = parseMatchSettings(defaultMatchSettings({ mapId: map && MAPS[map] ? map : 'sandbox' }), { allowPractice: true });
  const seed = Number(q.get('seed'));
  return parsed.ok ? { settings: parsed.settings, seed: Number.isFinite(seed) && seed > 0 ? seed >>> 0 : undefined } : null;
}

async function main(): Promise<void> {
  const app = document.getElementById('app')!;
  const gfx = new Graphics(app);
  await gfx.init();
  const config = createDefaultConfig();
  const weaponIds = Object.keys(config.weapons);
  const preview = new GaragePreview(gfx.ctx, gfx.factory, config);
  const url = serverUrl();
  let session: BattleSession | null = null;
  let unmountLobby: (() => void) | null = null;

  /** Back to the lobby: the battle is torn down, the React lobby mounts again. */
  const showLobby = (message?: string) => {
    session?.dispose();
    session = null;
    // The lobby is transparent over the canvas: clear it to the lobby background.
    const clear = () => {
      const r = gfx.ctx.renderer;
      r.setRenderTarget(null);
      r.setClearColor(LOBBY_BG, 1);
      r.clear();
    };
    gfx.onPresetApplied = clear;
    clear();
    unmountLobby?.();
    unmountLobby = mountLobby(app, { serverUrl: url, config, preview, gfx, message, onStart: startBattle });
  };

  /** From the lobby (or a dev shortcut). Throws on failure so the lobby can show why. */
  async function startBattle(req: StartRequest): Promise<void> {
    const loadout: Loadout = loadLoadout(weaponIds);
    const join = { name: loadName() || 'Гравець', team: req.team, ...loadout };
    let mode: GameMode;
    if ('offline' in req) {
      mode = new OfflineMode(req.offline, join, req.seed);
    } else {
      const { OnlineMode } = await import('./net/OnlineMode');
      // A signed-in player joins as their account (the server verifies the token); else as a guest.
      mode = await OnlineMode.connect(url, 'create' in req ? { create: req.create } : { roomId: req.roomId }, { ...join, token: account.token || undefined });
    }
    unmountLobby?.();
    unmountLobby = null;
    session = new BattleSession(gfx, app, mode, preview, { onExit: showLobby, mountGarage, mountSettings }, loadout);
  }

  const quick = quickBattle();
  if (quick) await startBattle({ offline: quick.settings, seed: quick.seed });
  else showLobby();
}

void main();
