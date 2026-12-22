import './style.css';
import { createDefaultConfig, DEFAULT_PORT, defaultMatchSettings, MAPS, MODE_IDS, ownedLoadout, ownedPaint, parseMatchSettings, setLoadout, type MatchSettings } from '@tanks/shared';
import { account } from './app/account';
import { Graphics } from './app/Graphics';
import { loadGuestId, loadLoadout, loadName, type Loadout } from './app/storage';
import { BattleSession } from './game/BattleSession';
import type { GameMode } from './game/GameMode';
import { OfflineMode, type OfflineOptions } from './game/OfflineMode';
import { parseTestDrive, prepareTestDrive } from './game/testDrive';
import { mountGarage, mountLobby, mountSettings, type StartRequest } from './lobby/mount';
import { GaragePreview } from './render/GaragePreview';
import { applyTeamColors } from './ui/teamColors';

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
 * debugging. Practice maps are allowed here only. `?gear=tur,otaman` puts
 * every tank on those hulls in turn (perf check with the heaviest models,
 * `scripts/perf-check.mjs`); it also exposes the renderer as `window.__tanks`.
 * `&view=free` = the map editor's 3D preview (fly camera, no tank) on that map.
 * `&mode=ctf` = capture the flag (the map needs both flag bases), `&mode=cp` = control points (3+ points).
 */
function quickBattle(): { settings: MatchSettings; seed?: number; gear: string[]; free: boolean } | null {
  const q = new URLSearchParams(location.search);
  if (!q.has('offline') && !q.has('map') && !q.has('seed')) return null;
  const map = q.get('map');
  const mode = MODE_IDS.find((m) => m === q.get('mode')) ?? 'tdm';
  const parsed = parseMatchSettings(defaultMatchSettings({ mapId: map && MAPS[map] ? map : 'sandbox', mode }), { allowPractice: true });
  const seed = Number(q.get('seed'));
  const gear = (q.get('gear') ?? '').split(',').filter((id) => id && createDefaultConfig().hulls[id]);
  const free = q.get('view') === 'free';
  return parsed.ok ? { settings: parsed.settings, seed: Number.isFinite(seed) && seed > 0 ? seed >>> 0 : undefined, gear, free } : null;
}

async function main(): Promise<void> {
  applyTeamColors();
  const app = document.getElementById('app')!;
  const gfx = new Graphics(app);
  await gfx.init();
  const config = createDefaultConfig();
  const weaponIds = Object.keys(config.weapons);
  const preview = new GaragePreview(gfx.ctx, gfx.factory, config);
  const url = serverUrl();
  let session: BattleSession | null = null;
  let battleMode: GameMode | null = null;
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
  async function startBattle(req: StartRequest, extra: { offline?: OfflineOptions; freeCamera?: boolean } = {}): Promise<void> {
    // Only owned hulls / turrets (the server enforces it online; offline uses the account's purchases or the starter kit).
    const owned = account.ownership();
    const stored = loadLoadout(weaponIds);
    const loadout: Loadout = { ...ownedLoadout(config, owned, stored.hullId, stored.weaponId), paintId: ownedPaint(config, owned, stored.paintId) };
    const join = { name: loadName() || 'Гравець', team: req.team, ...loadout };
    let mode: GameMode;
    if ('offline' in req) {
      mode = new OfflineMode(req.offline, { ...join, progress: structuredClone(owned) }, req.seed, extra.offline);
    } else {
      const { OnlineMode } = await import('./net/OnlineMode');
      // A signed-in player joins as their account (the server verifies the token); else as a guest.
      mode = await OnlineMode.connect(url, 'create' in req ? { create: req.create } : { roomId: req.roomId }, { ...join, token: account.token || undefined, guestId: account.token ? undefined : loadGuestId() });
    }
    unmountLobby?.();
    unmountLobby = null;
    battleMode = mode;
    session = new BattleSession(gfx, app, mode, preview, { onExit: showLobby, mountGarage, mountSettings }, loadout, { freeCamera: extra.freeCamera });
  }

  const drive = parseTestDrive(location.search);
  const quick = drive ? null : quickBattle();
  if (drive) {
    // Map editor test drive / 3D preview: the draft comes through the server (admin accounts only).
    await account.restore(url);
    const p = await prepareTestDrive(drive, (id) => account.mapDraft(url, id), config.hulls);
    if (p.ok) await startBattle({ offline: p.settings }, { offline: p.offline, freeCamera: p.freeCamera });
    else showLobby(p.error);
  } else if (quick) {
    await startBattle({ offline: quick.settings, seed: quick.seed }, quick.free ? { offline: { bench: 'all', banner: '3D-перегляд: WASD — рух, Q / E — вниз / вгору, Shift — швидше, клік і миша — огляд' }, freeCamera: true } : {});
    const m = battleMode as GameMode | null; // set inside startBattle
    if (quick.gear.length && m) {
      const w = m.world;
      w.tanks.forEach((t, i) => t.isStatic || setLoadout(w, t, quick.gear[i % quick.gear.length]!, t.weaponId, 3, 3));
      (window as unknown as { __tanks: unknown }).__tanks = { renderer: gfx.ctx.renderer };
    }
  } else showLobby();
}

void main();
