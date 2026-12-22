# Low-poly tanks (prototype)

Lobby → battles (team deathmatch, blue vs red: humans and bots on either team, with a friend together or against
each other, online or alone offline) → garage. Maps are data (JSON, drawn in the admin's map editor and published): **sandbox** — 5v5, a plateau with 4 ramps, houses and a water tower
(the battle map); **arena** — the old practice arena (2 vs 7 plus targets), dev shortcut only (`?map=arena`).

## Screenshots

| | |
|---|---|
| ![Battle: blue vs red on the sandbox map](docs/screenshots/game-battle.png) | ![Scoreboard (Tab)](docs/screenshots/game-scores.png) |
| Battle on the sandbox map (high quality preset, 60 FPS): HUD, team score, kill feed, ally HP bars | Scoreboard: teams, loadouts, K/D, damage, accuracy, streaks |

Admin panel (balance editing with versions and hot reload, match history, stats; demo data from the e2e fixture):

![Admin: balance editor](docs/screenshots/balance.png)

| | |
|---|---|
| ![Admin: match history](docs/screenshots/matches.png) | ![Admin: stats](docs/screenshots/stats.png) |

Shared simulation tests (`pnpm test`, vitest):

![Terminal: vitest run](docs/screenshots/terminal-tests.png)

pnpm monorepo:

| Package | What |
|---|---|
| `packages/shared` | Types, weapon/hull/bot configs, map, **pure 30 Hz simulation** (movement, collisions, raycast, projectiles) and **bots** (A*, FSM, aiming). No DOM/three.js — runs in the browser and in Node. |
| `apps/game` | Vite + plain Three.js client: rendering with interpolation, quality presets, HUD; React only for the lobby / garage UI. |
| `apps/server` | Authoritative Colyseus server: lobby (realtime battle list) + one room per battle running the shared `Match` at 30 Hz, binary snapshots. |
| `apps/admin` | Next.js admin panel: accounts (Auth.js), match history and stats, balance editing with versions (Drizzle + SQLite), hot reload into running battles, server overview. |

## Run

```bash
corepack enable        # once; or use `corepack pnpm ...` everywhere
pnpm install
pnpm dev               # http://localhost:5173 (lobby); dev shortcuts below skip it
pnpm test              # sim, network and server tests (vitest)
pnpm typecheck
pnpm dev:server        # game server on ws://0.0.0.0:2567
pnpm dev:admin         # admin panel on http://localhost:3000 (needs .env, see below)
pnpm dev:all           # server + client + admin in one terminal, prefixed logs (Ctrl+C stops all; works in PowerShell)
pnpm netsim            # bad-network proxy on :2568 (see below)
pnpm bench:bots        # bot difficulty by rank (docs/bots.md)
pnpm build:server      # one-file server bundle: apps/server/dist/server.mjs
```

The page opens the **lobby** and connects to the server at the page's host, port 2567 (override:
`?server=ws://host:port` or `VITE_SERVER_URL`). Without a server the lobby says so and battles run **offline**
(everything in the browser, same rules).

**For developers** (hidden, no UI links to them): `?offline`, `?map=arena` (practice map) and / or `?seed=123` skip
the lobby and start an offline battle with default settings; the seed makes spawns and bot decisions reproducible
while debugging; `&gear=tur,otaman` puts every tank on those hulls (M3) for a perf check. Match replays were
cancelled: a round's seed stays in `MatchResult` / the match page only as data. With `pnpm dev` running:
`/silhouettes.html` (`?bw` = black on white) shows every hull and turret side by side;
`node scripts/silhouettes.mjs` saves it to `docs/silhouettes.png` / `docs/silhouettes-bw.png`;
`node scripts/perf-check.mjs [--quality=low|medium]` runs sandbox 5×5 on the heaviest models with CPU ×6 and checks the
budget (≤ 100 draw calls, ≤ 80k triangles, ≥ 30 FPS).

**Textures** (stage 11, [docs/textures.md](docs/textures.md)): generated once with a local ComfyUI + SDXL base 1.0
(CreativeML Open RAIL++-M, outputs free to use) and the ComfyUI-seamless-tiling nodes:
`node tools/textures/generate.mjs` (variants + seam check + `docs/textures-candidates.png`), pick seeds in
`tools/textures/manifest.json`, then `node tools/textures/build.mjs` (WebP atlases + paint masks). The built atlases
are committed, so playing or building the game needs no Stable Diffusion; any texture can be replaced by a file in
`assets-src/textures/override/`.

## Controls

Four schemes (Settings → Керування): WASD + `< > ?` (classic), WASD + arrows, arrows + Z X C, WASD + mouse.
Always: **Space** fire · **1–4** team quick phrase (config order) · **Tab** scores · **Esc** menu / garage ·
**F1** controls hint (opens by itself only for the first rank and guests) · **F3** bot overlay · **M** mute.
Hull and turret change only in the garage (applied on the next respawn). Details: `docs/gameplay.md`.

## Hulls (stage 10b)

Folklore names like the turrets. HP / speed / turn at M0; M1–M3 add ~+10 % HP, +4 % speed per level. Size =
length × width × height of the hit box, m. Turret mount = where the turret sits (`turretMountX` along the hull from
its center, `turretMountHeight` above the ground): shots, sight and the model all use it.

| id | Name | Role | Silhouette | HP | m/s | °/s | Size | Mass | Mount (x / h) | Rank / 💎 |
|---|---|---|---|---|---|---|---|---|---|---|
| `pereleshnyk` | Перелесник | very light, the fastest | thin low wedge, tail fins | 120 | 13.5 | 135 | 3.1 × 2.4 × 1.35 | 0.55 | −0.15 / 0.9 | 9 / 200 |
| `vovkulaka` | Вовкулака | light, nimble | short, nose turned up | 140 | 12 | 120 | 3.36 × 2.58 × 1.65 | 0.7 | 0 / 1.07 | 3 / 60 |
| `kharakternyk` | Характерник | medium all-rounder (starter) | classic balanced | 200 | 9 | 95 | 4.0 × 3.0 × 2.0 | 1 | 0 / 1.3 | 1 / free |
| `chumak` | Чумак | medium-heavy, tough | wide, flat, low, crates on the deck | 240 | 8 | 85 | 4.3 × 3.4 × 1.8 | 1.2 | 0.1 / 1.17 | 5 / 100 |
| `velet` | Велет | heavy | massive box, segmented side screens | 300 | 6.5 | 70 | 4.72 × 3.6 × 2.2 | 1.5 | 0 / 1.43 | 7 / 150 |
| `tur` | Тур | the heaviest, the slowest | the biggest, horned ram bumper | 380 | 5.2 | 55 | 5.2 × 3.9 × 2.35 | 1.9 | −0.2 / 1.53 | 11 / 250 |
| `otaman` | Отаман | heavy, tall | tall casemate, turret far back, bunchuk | 280 | 7.5 | 75 | 4.6 × 3.2 × 2.6 | 1.4 | −1.1 / 1.9 | 10 / 220 |

Acceleration, braking, suspension and grip follow the same smooth line from Перелесник to Тур (Отаман apart). No hull
is «imba»: admin Balance → Analytics shows a hull index (median TTK × speed^0.75 × turn^0.25 × side area^-0.25) that
stays within 0.88–1.06 of the median for all seven (M0 and M3), and no hull beats another in HP, speed and turn at once
(`hullBalance`, checked in `test/config.test.ts`). Old ids `light` / `medium` / `heavy` → `vovkulaka` /
`kharakternyk` / `velet` (admin data migration `0003_hulls_10b`, guest garage in localStorage).

## Documentation

| Doc | What |
|---|---|
| [docs/gameplay.md](docs/gameplay.md) | lobby, battles, garage, teams, HUD, score, settings, control schemes |
| [docs/architecture.md](docs/architecture.md) | simulation, hull physics, collisions, shots, auto-aim, weapon table |
| [docs/maps.md](docs/maps.md) | map file format, object catalog, map registry / versions, terrain, spawn |
| [docs/modes.md](docs/modes.md) | game modes (registry, settings, map objects), capture the flag and control points: rules, points, respawn, bots, HUD |
| [docs/bots.md](docs/bots.md) | bot FSM, navigation, aiming, skill by rank + features, aggression, difficulty benchmark, F3 overlay |
| [docs/networking.md](docs/networking.md) | `Match`, inputs, snapshots, prediction, interpolation, lag compensation, netsim |
| [docs/rendering.md](docs/rendering.md) | quality presets, visual effects, sound |
| [docs/textures.md](docs/textures.md) | texture pipeline (ComfyUI / SDXL), atlases, surface shader, licence |
| [docs/admin.md](docs/admin.md) | admin panel, balance hot reload, map editor, accounts, match history and stats |
| [docs/progression.md](docs/progression.md) | XP, ranks, crystals, unlock order, modifications, bot gear, paints |
| [docs/deploy.md](docs/deploy.md) | LAN, Tailscale, VPS; private / public repos and releases (private repo only) |
