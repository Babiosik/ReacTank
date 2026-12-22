# Low-poly tanks (Tanki Online 2012 inspired)

Browser multiplayer game: 2 players (owner + friend) vs bots. Tank = hull (HP, speed, handling) + turret (changes gameplay).
Commands: `package.json` scripts; `README.md` = run + docs index; feature docs in `docs/*.md` (read only the one you need).
Owner talks Ukrainian; code, comments and docs stay English.

## Status

Stages 1–6, 8.0–8.1 (folklore turret ids, ramps / physics), 9a–9c (progression, mods, paints), 10a (blue / red teams,
spawn, 32 ranks), 10b (7 folklore hulls, `turretMount`, distinct silhouettes), 11 (SD textures, sky, 21 paints), kill streaks, team quick chat (keys 1–4), first win of the day, bot ranks / nicknames, 12 (paint mapping + SD mask fix, 3 new patterns, F1 hint only for rank 1; own non-directional patterns for Ковила /
Буревій / Грім with the `direction.mjs` check), 12a (economy: simulator, rank rewards, prices / unlocks by rank 25, admin Economy page), 12b (supply drops: crystal / treasure, parachute, account-only crystals), 12c (buff drops: power / armor / speed / medkit, `S/sim/buffs.ts`), 13a (maps as data: JSON format, object catalog, map resize,
admin map editor + versions, server pulls published maps), 13b (smart editor: live map checks block publishing,
symmetric drawing + check, test drive / 3D preview of a draft for admins, PNG thumbnails in the lobby), 14 (map format 2:
cliffs, holes + falls into the void with kill credit, open edges, procedural houses, uneven walls), 15a (bot skill by
the bot's own rank: no easy / normal / hard, `config.botSkill` params + feature unlock ranks + sawtooth, aggression
trait, difficulty benchmark `pnpm bench:bots` + admin Bots chart, dev `botSkillRank`), 15b (bot tactics `S/bots/tactics.ts`:
push off ledges / ram, buffs, grouping, dodge, cover + Вій from cover, high ground / flanks; sawtooth 0.2, `perf:bots`),
16a (mode base `MODE_DEFS` + capture the flag: map `modeObjects`, `S/sim/flags.ts`, pool points `S/mode/ctf.ts`, bot
`S/bots/objective.ts` + mode features, `FlagsView`, HUD), 16b (control points: map `point` objects, `S/sim/points.ts`,
pool `S/mode/cp.ts`, respawn near own points + picker Q / E, `planCp` + mode features) done; `PROTOCOL_VERSION` 26.
History: `git log`. Next: content (7).

## Git

Commit locally to `main`; never `git push` yourself. Private repo = `origin` (main, deploy only from here),
public portfolio repo = `public` (own squashed history, local branch `public`, never commit to it by hand).

## Known issues (backlog)

None open.

## Roadmap

1–6, 8–14, 15a–b, 16a (CTF), 16b (control points) done. 7. Content (open-ended): new maps (the owner, in the editor). Decided: no match replays; match history = stats only.

## Hard rules

- **Sim is pure**: `packages/shared` holds types, configs, simulation and bots as pure functions, fixed 30 Hz step, no DOM/three.js. Render interpolates between ticks.
- **Deterministic**: randomness only from the seeded `world.rng`; no `Math.random` / `Date.now` in `packages/shared/src` (enforced by `test/purity.test.ts`).
- **Bots are players**: they only write `TankInput`; behavior is derived from weapon/hull data and `BotProfile`, never from turret ids.
- **Weapons are data**, never per-weapon code: `fire: 'hitscan' | 'projectile' | 'cone' | 'beam'`, `chargeMs?`, `barrels?`, `bounces?`, `aoeRadius?`, `onHit: [{damage} | {heal} | {slow: factor, ms}]`. A new behavior extends the schema; a new weapon is a config entry.
- **Own physics**: circles/OBB collisions, grid walls, raycast for shots and bounces. No physics engine.
- `apps/game` is plain Vite + Three.js, no React in the game loop (React only for the lobby / garage UI, unmounted in battle).
- **Server is authoritative**: clients send only `TankInput` (+ garage messages); damage, bots,
  respawns and match stats exist only on the server (counted in `Match` via `StatsHook`, no allocations in the tick). Any wire-format change bumps `PROTOCOL_VERSION`. Offline mode must keep working.
- **Balance = Zod schemas** (`S/config/schema.ts`); config types are `z.infer`. New config field = schema entry (+ form
  metadata in `apps/admin/src/lib/fields.ts`). Ids are fixed (`parseGameConfig`); only values are edited / hot-reloaded.
  Analytics formulas live in `S/config/analytics.ts` (balance) and `S/mode/aggregate.ts` (match history), never in the admin.
- **Roles**: every admin-only Server Action / loader calls `requireAdmin()` (`apps/admin/src/lib/authz.ts`); the proxy
  alone is not enough. Machine APIs (`/api/config/active`, `/api/maps/active`, `/api/matches`, `/api/game/*`) need Bearer `ADMIN_TOKEN`.
- Keyboard input uses `KeyboardEvent.code` (works on Ukrainian layout).

## Working efficiently (token budget)

Docs (one topic each, read only what the task needs): `docs/gameplay.md` (lobby, battles, garage, teams, HUD, score,
settings, controls) · `docs/modes.md` (mode registry, capture the flag) · `docs/textures.md` (ComfyUI pipeline, atlases, surface shader) · `docs/architecture.md` (sim, physics, collisions, shots, auto-aim, weapon table) · `docs/maps.md`
(terrain, spawn) · `docs/bots.md` · `docs/networking.md` (+ netsim) · `docs/rendering.md` (quality presets, effects, sound) ·
`docs/admin.md` (panel, hot reload, accounts, match history) · `docs/progression.md` (XP, ranks, unlocks, mods, bot gear,
paints) · `docs/deploy.md` (LAN / Tailscale / VPS, private / public release).

Where things live (`S` = `packages/shared/src`, `G` = `apps/game/src`):
- `S/sim` — world step, tank, weapon, projectile, combat, collision/OBB, raycast, autoaim, events, types,
  `physics.ts` (ground contact, tilt, sway, pushes, `barrelPose`, `tiltPad`), `gear.ts` (`tankWeapon` / `tankHull` from
  the resolved mods table), `spawn.ts` (`pickSpawn`), `combat.ts` (damage, `fallKill` + blame window), `drops.ts` (supply drops: spots, timers, pickup; config `S/config/drops.ts`), `buffs.ts` (drop buffs: slots per stat, multipliers), `flags.ts` (capture the flag rules), `points.ts` (control points),
  `spawn.ts` also respawn near points (`pickRespawn`, `respawnDelay`).
- `S/bots` — `brain.ts` (FSM, `think`, `applyTactics`), `tactics.ts` (15b spot / maneuver searches), `drive.ts` (per-tick steering / turret / trigger), `nav.ts` (A*), `aim.ts`
  (lead-aiming), `skill.ts` (`resolveBotSkill`: rank → `BotProfile`, features, sawtooth, `rollTeamAggression`), `bench.ts`
  (difficulty benchmark, not re-exported by `bots/index`; script `apps/server/scripts/bench-bots.ts`, admin worker
  `components/balance/bench.worker.ts`); `S/config` — turrets, hulls, bot skill (`DEFAULT_BOT_SKILL`), paints, Zod `schema.ts` (+ `parseGameConfig`, unlock schedule
  in index), `mods.ts` (resolve table, `buildMods`), `analytics.ts` (DPS / TTK / `hullBalance`), `diff.ts`, `legacy.ts`
  (pre-8.0 turret ids, pre-10b hull ids, migrations only), `migrate10a.ts` (`builtInUnlocks`); `applyConfig` in `S/sim/world.ts`.
  Hull `turretMountX` / `turretMountHeight` = turret pivot (sim `barrelPose` / `pivotX`, render `turretX` / `turretY`).
- `S/map.ts` (`GridMap`, cell queries) + `S/maps`: `format.ts` (Zod map file, `parseMapData`, `mapToJson`, `blankMap`),
  `build.ts` (`buildGridMap`), `index.ts` (built-in `*.json`, registry `MAPS` / `setMaps` / `MAP_THUMBS`), `houses.ts` (`designHouse`), `ascii.ts` (test-only
  ASCII maps), `checks.ts` (`checkMap`: errors / warnings + cells), `symmetry.ts`, `thumbnail.ts`; object catalog `S/config/objects.ts`, house styles `S/config/houses.ts`; `S/setup.ts`, `rng.ts`, `math.ts`, `constants.ts`. Details: `docs/maps.md`.
- `S/paint/patterns.ts` (paint pattern atlas; `sdMasks.ts` generated), `G/render/paintShader.ts` (medium+ paint shader patch).
- Textures: `tools/textures` (manifest — not in `assets-src`, which is read-denied —, `generate.mjs` → ComfyUI,
  `build.mjs` → `apps/game/public/textures/*.webp`), `S/texture` (atlas layout, `heightToNormal`),
  `G/render/surfaceShader.ts` (per-vertex `surf` layers, world / model UVs), `G/render/sky.ts` (procedural sky).
- `S/mode` — `MatchSettings` (Zod) + validation, mode data `MODE_DEFS` + rules `MODES` (tdm, ctf, cp; `ctf.ts` / `cp.ts` = mode points), stats / `MatchResult` (counters +
  loadout segments), `record.ts` (`MatchRecord` Zod wire format), `aggregate.ts` (summaries, by turret / version, A vs B),
  `scoring.ts` (K/D, score / damage / accuracy formats, ranking — shared by game and admin).
- `S/progression` — ranks from XP, `roundRewards`, `ownsItem` / `canBuy` / `ownedLoadout`, mods (`canUpgrade`, `ownedModLevel`),
  `botgear.ts` (bot rank around `creatorRank`, identity per battle, gear per round), `botnames.ts` (parts in `S/config/botNames.ts`), `firstwin.ts` (daily first-win bonus, Kyiv day), `economy.ts` (`simulateEconomy`, rank rewards, `playerPace`), rank icons (SVG path data), paints (`ownedPaint` / `defaultPaint`);
  defaults in `S/config/progression.ts`, economy estimates in `S/config/analytics.ts`. Admin `src/lib/economy.ts`.
- `S/audio` — `sounds.ts` (registry `SOUNDS` + `SFX` roles; synth params or `file`), `synth.ts`, `voices.ts`
  (VoicePool), `spatial.ts` (gain / pan, engine pitch). Weapons pick sounds via `sound` / `chargeSound` (data).
  `G/audio` — `AudioEngine` (context, buses, voices, loop channels), `BattleAudio` (events + loops), `VolumeControls`.
  Match = one TDM round inside a battle room; MatchResult is the unit for stats.
- `S/fx` — pure effect rules: `FX_BUDGET` per preset, `SlotPool`, `hitMarkerFor`, `CameraShake`, vignette / smoke
  thresholds, colour helpers, `statusColors` (from weapon data). `G/render/Effects.ts` pools, WorldView applies them.
- `S/net` — protocol, byte codecs (snapshot/events/input), `match.ts` (Match), `player.ts` (NetPlayer: input jitter
  buffer, rate limit, upload loss), `predict.ts`, `mirror.ts`, `history.ts` (lag comp).
- `G/main.ts` (lobby ↔ battle, hidden dev `?offline&map&seed`), `G/app` — Graphics (renderer, factory, quality), storage,
  `account.ts` (game token session, name / garage synced to the account); `G/game` — BattleSession
  (one battle on screen), loop, keyboard, OfflineMode; `G/net` — OnlineMode, LobbyClient; `G/lobby` — React lobby /
  garage (only UI outside the game loop); `G/render` — WorldView, GaragePreview, models, effects, materials, quality,
  camera, bot debug, `DropsView` (instanced drops); `G/render/Overhead.ts` (ally HP bars + names, instanced); `G/render/relief.ts` (uneven walls, cliffs + skirt, void drops), `G/render/houses.ts`; `G/ui/Hud.ts`, `G/ui/KillFeedView.ts`;
  `G/perf/AutoQuality.ts`. `S/controls.ts` (schemes → TankInput, `MouseAim`), `S/settings.ts` (`PlayerSettings` Zod +
  `SettingsStore`); `G/app/settings.ts` (store instance), `G/lobby/SettingsMenu.tsx`, input layer `G/game/Keyboard.ts`. `S/hud` — pure HUD rules (bar visibility / color, heal markers, kill feed model, `board.ts` table rows, `help.ts` hint on start, `drops.ts` drop texts, `ctf.ts` / `cp.ts` mode feed / panel, `spawnpick.ts` respawn place picker; UI `G/ui/SpawnPicker.ts`).
- `apps/server` — Colyseus `BattleRoom` (one battle, hot reload on tick boundary, `status()`, token → account in
  `onAuth`, posts rounds) + `LobbyRoom`, `config.ts` (ConfigStore, pull from admin), `accounts.ts` (admin calls,
  `MatchReporter` with retries), `http.ts` (`/api/config|status|reload|account/*`), ticker, `scripts/netsim.ts`, `bot-client.ts`.
- `apps/admin` — Next.js: `src/db` (Drizzle schema/client, `drizzle/` migrations, `data-migrations.ts` = JSON / id rewrites with a backup), `src/lib/versions.ts` (draft →
  publish → rollback), `src/lib/maps.ts` (map versions, same workflow per map), `src/components/maps` (editor: `edit.ts`
  pure model, `draw.ts` canvas, `MapEditor.tsx`), `users.ts` / `tokens.ts` / `authz.ts` / `access.ts`, `matches.ts`, `src/auth.ts` (Auth.js),
  `src/app/actions.ts`, `src/proxy.ts`, `src/app/api/{matches,game}`, `src/components/{balance,stats}`, `e2e/` (Playwright).
- Tests: `packages/shared/test/*.test.ts` (sim, weapons, bots, aim, sight, terrain, net (server side) / net-client
  (reconciliation, interpolation; helpers in `net-helpers.ts`), match, stats, config, hotreload,
  hud, scoring, audio, fx, controls, settings, physics, progression, economy (simulator goals, rank rewards), mods, paints, teams (teams / spawn / protection),
  hulls (line, turret mount / muzzle, bots per hull), botfeatures (15b: each tactic on its test map + one rank below), botskill (rank → features / params, sawtooth, aggression, novice
  never stuck, benchmark curve; old difficulty names in `bot-helpers.ts`), drops (spots, pickup, treasure, rewards), buffs (effects, timers, medkit, prediction), botgear (bot ranks / gear / names), purity, legacy = aliases + no-traces,
  maps (format, export / import, JSON built-ins = ASCII originals in grid / nav / bot battle; old parser in `test/fixtures`), mapchecks (13b + 14 checks), holes (14: falls, kill credit, cliffs, bots / drops near holes, houses, format upgrade)),
  `apps/game/test/paint.test.ts` (MaterialFactory paint, no atlas on low, texture atlases per preset, tank `surf`), `tools/textures/seam.test.mjs`, `models.test.ts` (hull / turret models vs config), `relief.test.ts` (uneven walls / cliffs stay in their cells, houses), `join.test.tsx` / `teamColors.test.ts` / `rankup.test.ts`
  (happy-dom: lobby join flow, modals outside clip-path `.panel`; CSS team vars), `testDrive.test.ts` (draft URL, bench), `apps/server/test/{room,admin,accounts}.test.ts` (admin: balance + map publish), `apps/admin/test/{versions,accounts,migration,economy,maps,map-edit}.test.ts`,
  e2e `pnpm --filter @tanks/admin e2e` (own ports 3100 / 2610, throwaway DB; `SCREENSHOTS=1` → `docs/screenshots`).
  With `pnpm dev` running: `node scripts/silhouettes.mjs` (docs/silhouettes*.png), `node scripts/perf-check.mjs`
  (sandbox 5×5 heaviest models, CPU ×6, budget check), `node scripts/paints-check.mjs` (every paint on 3 hulls →
  docs/paints-check.png); paint seed sheet `node tools/textures/paint-candidates.mjs` → docs/paints-candidates.png.

Rules:
- Never read `node_modules`, `dist`, `.vite`, `.next`, `pnpm-lock.yaml`, `*.db`, `docs/**/*.png` or generated files
  (`apps/admin/drizzle/meta`); `.claude/settings.json` denies them.
- Working tree is CRLF on this machine: edit with the Edit/Write tools, not long bash heredocs (they misparse here).
- Search with grep/rg. Read big files (> ~300 lines: `match.ts`, `brain.ts`, `nav.ts`, `WorldView.ts`, `snapshot.ts`,
  `weapon.ts`, `models.ts`, `BattleSession.ts`, `aim.test.ts`, `lobby.css`, `style.css`) by line range.
- Don't re-read a file you just edited. Edit in place; never rewrite whole files.
- Tests while working: `pnpm test:changed` (only tests touched by uncommitted changes, every package) or
  `pnpm --filter <pkg> test -- <pattern>`; full `pnpm test` + `pnpm typecheck` once at the end.
- Keep output short: vitest is quiet by default (dot reporter, console only from failing tests), logs via `tail`; never
  print big arrays, snapshots or binary data.
- Never run dev servers with endless logs in the foreground; run them in the background and read only the tail.
- Subagents only for genuinely broad searches; they spend tokens too.
- Before a big refactor (> ~5 files or an architecture change): short plan + ask the owner.
- Reports to the owner: short, in Ukrainian — what was done, what to check by hand.
- Keep this file compact (read every session): feature details go to `docs/<topic>.md` (README = run + index); here
  only rules, status (2–3 lines), map, links. Finished Roadmap items stay one line.

## Performance budget (target: old PC, 4–6 GB DDR3, Intel HD)

30 FPS stable at 720p · ≤ 50–80k triangles and ≤ 100 draw calls per frame · tab memory ≤ ~300–400 MB · pixelRatio ≤ 1.
- Zero allocations in the game loop: object pools, `InstancedMesh` for projectiles/particles.
- Merge static map geometry into a few meshes. Textures: low none, medium ≤ 2 atlases ≤ 1024 px, high+ ≤ 2048 px + normals. Auto-quality: measure FPS, lower render resolution.
- WebGL2 expected; if the friend's machine lacks it, pin Three.js r162 (WebGL1 support).

## Quality presets (`QualityPreset`: low / medium / high / ultra; table in `docs/rendering.md`)

low: Lambert, flat, vertex colors, blob shadow, nothing else · medium: Standard + PMREM, one PCFSoft directional shadow ·
high: + normal maps, texture normals, CSM, SSAO, bloom (`postprocessing`) · ultra: + dynamic point lights, higher-res shadows, SMAA.
Switchable in settings plus FPS autodetect.
- Create materials only through the preset-aware factory (`MaterialFactory`), never directly in object code.
- Every model has a UV unwrap from day one, even while it only uses vertex colors.
- Heavy textures and normal maps load only for high+; low keeps none in memory. Surface textures go only through
  `MaterialFactory` (`injectSurface`), never add draw calls; ground UVs are world-space (no triplanar).
- Dynamic lights are a fixed pool (4–8) created up front; the light count never changes at runtime (no shader recompiles).
- A preset change is a one-time material rebuild, done outside combat.
