# Low-poly tanks (Tanki Online 2012 inspired)

Browser multiplayer game: 2 players (owner + friend) vs bots. Tank = hull (HP, speed, handling) + turret (changes gameplay).
Commands and layout: `package.json` scripts, `README.md` (run, networking, architecture, bots, quality presets).
Owner talks Ukrainian; code, comments and docs stay English.

## Status

Stages 1–6 done: prototype, data-driven weapons (8 turrets, 3 hulls, status effects), offline bots, terrain heights +
OBB hit boxes + auto-aim, 5v5 sandbox map, authoritative Colyseus multiplayer (prediction, interpolation, hitscan lag
compensation, reconnect), fixes & balance, lobby + battles (TDM rounds, results, restart) + garage, admin panel
(balance versions in SQLite, hot reload mid-match, analytics, overview), accounts (Auth.js, admin / player roles, game
token → account, garage + name in the account), match history (server posts MatchResult, matches / stats / profile
pages, per-version turret efficiency), 5.1 battle HUD (ally HP bars + names, kill feed; replay links removed),
5.2 player score (config weights, Tab / results / admin columns, K/D), 6a sound (procedural synth, registry,
voice pool, positional, volume sliders + M), 6b effects & feel (wrecks, smoke, status fx, shockwave rings, hit
markers, camera shake, low-HP vignette, recoil; budget per preset, no new draw calls), 6c settings menu (React,
lobby + Esc; local + account) and 4 control schemes (mouse aim = absolute turret angle in `TankInput`).
8.0 turret rename (Ukrainian folklore: kotyhoroshko, perun, blud, didky, karachun, mavka, zmii, vii; `description`
in the garage). Old ids only in `S/config/legacy.ts`, used only by migrations (admin DB data migration + backup, guest localStorage).
Next: stage 7 content (maps) when the owner decides.
Git: commit locally to `main`; never `git push` yourself. Private repo = `origin` (main, deploy only from here),
public portfolio repo = `public` (own squashed history, local branch `public`, never commit to it by hand).

## Known issues (backlog)

None open.

## Roadmap

1–6. ~~Prototype, weapons, offline bots, multiplayer, fixes & balance, lobby / battles / garage, admin: balance +
   hot reload + bot profiles, accounts + match history + stats, polish: effects, sound, settings, control schemes~~ (done).
7. Content (open-ended, only after stage 6): new maps, later maybe new modes (CTF) and a map editor.
   Decided: no match replays (cancelled); match history = stats only.

## Hard rules

- **Sim is pure**: `packages/shared` holds types, configs, simulation and bots as pure functions, fixed 30 Hz step, no DOM/three.js. Render interpolates between ticks.
- **Deterministic**: randomness only from the seeded `world.rng`; no `Math.random` / `Date.now` in `packages/shared/src` (enforced by `test/purity.test.ts`).
- **Bots are players**: they only write `TankInput`; behavior is derived from weapon/hull data and `BotProfile`, never from turret ids.
- **Weapons are data**, never per-weapon code: `fire: 'hitscan' | 'projectile' | 'cone' | 'beam'`, `chargeMs?`, `barrels?`, `bounces?`, `aoeRadius?`, `onHit: [{damage} | {heal} | {slow: factor, ms}]`. A new behavior extends the schema; a new weapon is a config entry.
- **Own physics**: circles/OBB collisions, grid walls, raycast for shots and bounces. No physics engine.
- `apps/game` is plain Vite + Three.js, no React in the game loop (React only for the lobby / garage UI, unmounted in battle).
- **Server is authoritative**: clients send only `TankInput` (+ garage / difficulty messages); damage, bots,
  respawns and match stats exist only on the server (counted in `Match` via `StatsHook`, no allocations in the tick). Any wire-format change bumps `PROTOCOL_VERSION`. Offline mode must keep working.
- **Balance = Zod schemas** (`S/config/schema.ts`); config types are `z.infer`. New config field = schema entry (+ form
  metadata in `apps/admin/src/lib/fields.ts`). Ids are fixed (`parseGameConfig`); only values are edited / hot-reloaded.
  Analytics formulas live in `S/config/analytics.ts` (balance) and `S/mode/aggregate.ts` (match history), never in the admin.
- **Roles**: every admin-only Server Action / loader calls `requireAdmin()` (`apps/admin/src/lib/authz.ts`); the proxy
  alone is not enough. Machine APIs (`/api/config/active`, `/api/matches`, `/api/game/*`) need Bearer `ADMIN_TOKEN`.
- Keyboard input uses `KeyboardEvent.code` (works on Ukrainian layout).

## Working efficiently (token budget)

Where things live (`S` = `packages/shared/src`, `G` = `apps/game/src`):
- `S/sim` — world step, tank, weapon, projectile, combat, collision/OBB, raycast, autoaim, events, types.
- `S/bots` — `brain.ts` (FSM), `nav.ts` (A*), `aim.ts` (lead-aiming); `S/config` — turrets, hulls, bot profiles,
  Zod `schema.ts` (+ `parseGameConfig` in index), `analytics.ts` (DPS / TTK), `diff.ts`; `applyConfig` in `S/sim/world.ts`.
- `S/map.ts` + `S/maps` (arena, sandbox) — grid, terrain heights; `S/setup.ts`, `rng.ts`, `math.ts`, `constants.ts`.
- `S/mode` — `MatchSettings` (Zod) + validation, mode rules registry (`MODES`: tdm), stats / `MatchResult` (counters +
  loadout segments), `record.ts` (`MatchRecord` Zod wire format), `aggregate.ts` (summaries, by turret / version, A vs B),
  `scoring.ts` (K/D, score / damage / accuracy formats, ranking — shared by game and admin).
- `S/audio` — `sounds.ts` (registry `SOUNDS` + `SFX` roles; synth params or `file`), `synth.ts`, `voices.ts`
  (VoicePool), `spatial.ts` (gain / pan, engine pitch). Weapons pick sounds via `sound` / `chargeSound` (data).
  `G/audio` — `AudioEngine` (context, buses, voices, loop channels), `BattleAudio` (events + loops), `VolumeControls`.
  Match = one TDM round inside a battle room; MatchResult is the unit for stats.
- `S/fx` — pure effect rules: `FX_BUDGET` per preset, `SlotPool`, `hitMarkerFor`, `CameraShake`, vignette / smoke
  thresholds, colour helpers, `statusColors` (from weapon data). `G/render/Effects.ts` pools, WorldView applies them.
- `S/net` — protocol, byte codecs (snapshot/events/input), `match.ts` (Match), `predict.ts`, `mirror.ts`, `history.ts` (lag comp).
- `G/main.ts` (lobby ↔ battle, hidden dev `?offline&map&seed`), `G/app` — Graphics (renderer, factory, quality), storage,
  `account.ts` (game token session, name / garage synced to the account); `G/game` — BattleSession
  (one battle on screen), loop, keyboard, OfflineMode; `G/net` — OnlineMode, LobbyClient; `G/lobby` — React lobby /
  garage (only UI outside the game loop); `G/render` — WorldView, GaragePreview, models, effects, materials, quality,
  camera, bot debug; `G/render/Overhead.ts` (ally HP bars + names, instanced); `G/ui/Hud.ts`, `G/ui/KillFeedView.ts`;
  `G/perf/AutoQuality.ts`. `S/controls.ts` (schemes → TankInput, `MouseAim`), `S/settings.ts` (`PlayerSettings` Zod +
  `SettingsStore`); `G/app/settings.ts` (store instance), `G/lobby/SettingsMenu.tsx`, input layer `G/game/Keyboard.ts`. `S/hud` — pure HUD rules (bar visibility / color, heal markers, kill feed model, `board.ts` table rows).
- `apps/server` — Colyseus `BattleRoom` (one battle, hot reload on tick boundary, `status()`, token → account in
  `onAuth`, posts rounds) + `LobbyRoom`, `config.ts` (ConfigStore, pull from admin), `accounts.ts` (admin calls,
  `MatchReporter` with retries), `http.ts` (`/api/config|status|reload|account/*`), ticker, `scripts/netsim.ts`, `bot-client.ts`.
- `apps/admin` — Next.js: `src/db` (Drizzle schema/client, `drizzle/` migrations, `data-migrations.ts` = JSON / id rewrites with a backup), `src/lib/versions.ts` (draft →
  publish → rollback), `users.ts` / `tokens.ts` / `authz.ts` / `access.ts`, `matches.ts`, `src/auth.ts` (Auth.js),
  `src/app/actions.ts`, `src/proxy.ts`, `src/app/api/{matches,game}`, `src/components/{balance,stats}`, `e2e/` (Playwright).
- Tests: `packages/shared/test/*.test.ts` (sim, weapons, bots, aim, sight, terrain, net, match, stats, config, hotreload,
  hud, scoring, audio, fx, controls, settings, purity, legacy = aliases + no-traces), `apps/server/test/{room,admin,accounts}.test.ts`, `apps/admin/test/{versions,accounts,migration}.test.ts`,
  e2e `pnpm --filter @tanks/admin e2e` (own ports 3100 / 2610, throwaway DB; `SCREENSHOTS=1` → `docs/screenshots`).

Rules:
- Never read `node_modules`, `dist`, `.vite`, `.next`, `pnpm-lock.yaml` or generated files (`apps/admin/drizzle/meta`).
- Working tree is CRLF on this machine: edit with the Edit/Write tools, not long bash heredocs (they misparse here).
- Search with grep/rg. Read big files (> ~300 lines: `brain.ts`, `nav.ts`, `WorldView.ts`, `snapshot.ts`, `match.ts`, `weapon.ts`, `models.ts`, `BattleSession.ts`, `net.test.ts`, `aim.test.ts`, `README.md`) by line range.
- Don't re-read a file you just edited. Edit in place; never rewrite whole files.
- Tests: while working run only relevant ones (`pnpm --filter <pkg> test -- <pattern>`); full `pnpm test` + `pnpm typecheck` once at the end.
- Keep output short: vitest `--reporter=dot`, logs via `tail`; never print big arrays, snapshots or binary data.
- Never run dev servers with endless logs in the foreground; run them in the background and read only the tail.
- Subagents only for genuinely broad searches; they spend tokens too.
- Before a big refactor (> ~5 files or an architecture change): short plan + ask the owner.
- Reports to the owner: short, in Ukrainian — what was done, what to check by hand.
- Keep this file compact (read every session): details go to `README.md` or `docs/`; here only rules, status, map, links. Collapse finished Roadmap items into one line.

## Performance budget (target: old PC, 4–6 GB DDR3, Intel HD)

30 FPS stable at 720p · ≤ 50–80k triangles and ≤ 100 draw calls per frame · tab memory ≤ ~300–400 MB · pixelRatio ≤ 1.
- Zero allocations in the game loop: object pools, `InstancedMesh` for projectiles/particles.
- Merge static map geometry into a few meshes. One texture atlas ≤ 1024px. Auto-quality: measure FPS, lower render resolution.
- WebGL2 expected; if the friend's machine lacks it, pin Three.js r162 (WebGL1 support).

## Quality presets (`QualityPreset`: low / medium / high / ultra; table in README)

low: Lambert, flat, vertex colors, blob shadow, nothing else · medium: Standard + PMREM, one PCFSoft directional shadow ·
high: + normal maps, CSM, SSAO, bloom (`postprocessing`) · ultra: + dynamic point lights, higher-res shadows, SMAA.
Switchable in settings plus FPS autodetect.
- Create materials only through the preset-aware factory (`MaterialFactory`), never directly in object code.
- Every model has a UV unwrap from day one, even while it only uses vertex colors.
- Heavy textures and normal maps load only for high+; low keeps none in memory.
- Dynamic lights are a fixed pool (4–8) created up front; the light count never changes at runtime (no shader recompiles).
- A preset change is a one-time material rebuild, done outside combat.
