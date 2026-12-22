# Admin panel, accounts, match history

Back to [README](../README.md).

## Admin panel and balance hot reload (stage 5a)

`apps/admin` — Next.js (App Router, Server Components, Server Actions), Drizzle ORM on SQLite (`@libsql/client`, no
native modules), Tailwind + shadcn/ui, Recharts. Setup: `cp .env.example .env` (repo root, read by the server and the
panel), set `ADMIN_PASSWORD` and a long random `ADMIN_TOKEN`, then `pnpm dev:all` and open http://localhost:3000.
The database (`apps/admin/data/admin.db`) is created, migrated and seeded on first use: version 1 = the built-in
`createDefaultConfig()`.

- **Overview**: game server online / offline, balance version it runs, tick cost, snapshot size, and the active battles
  (settings, score, time left, players) — from the server's `GET /api/status`, refreshed every 3 s.
- **Balance**: turret and hull tables, a form per entry (angles in degrees, units shown), live validation with the
  shared Zod schema, diff against the active version, **Publish** with a comment, **History** with **Roll back**.
  **Analytics** from pure functions in `packages/shared/src/config/analytics.ts`: burst / sustained DPS, the TTK
  matrix «turret × hull» (cells 1.5× faster / slower than the column median are highlighted) with a **hull index**
  row (`hullBalance`: median TTK × speed^0.75 × turn^0.25 × side area^-0.25 relative to the median hull; amber
  outside 0.8–1.25 or when another hull beats it in HP, speed and turn at once), DPS by distance.
- **Bots**: bot skill by rank (stage 15a, [bots.md](bots.md)): rank 1 / top rank value of every parameter, feature
  unlock ranks, sawtooth reset, aggression retreat range; «Calculate» runs the difficulty benchmark on the draft in Web
  Workers (chart «effective difficulty by rank» with the unlocks); dev test drive «bots as at rank N». Same draft as
  the balance page.
- **Economy** (stage 12a): the economy simulator over the same draft (draft vs active, goal checks, charts) and the
  Economy tab (rewards, ranks with rewards, «Apply built-in economy»). Details: [progression](progression.md#economy-stage-12a).
- Versions (`config_versions`): one draft at a time → publish → rollback = a copy of an older version published as a
  new one (ids only grow, history is append-only). Ids of turrets / hulls / profiles are fixed: only values change
  (snapshots encode them by index, the client has a model per id).
- Login: accounts (stage 5b, below).

**Hot reload.** The admin owns the DB; the game server has none. On start it pulls `GET <ADMIN_URL>/api/config/active`
(Bearer `ADMIN_TOKEN`; if the panel is down it runs the built-in balance and retries every 10 s). Publish → the panel
`POST`s `<GAME_SERVER_URL>/api/reload` → the server pulls the active config, validates it (`parseGameConfig`) and
every battle applies it on its next tick boundary (`Match.applyConfig` → `applyConfig` in the sim: HP keeps its ratio,
hull shape updates and overlaps resolve by collisions next tick, weapon state resets, bots get the new profile). Each
client gets `ConfigUpdate { version, tick, config }`; its mirror world and predictor switch on the first snapshot of
that tick, so prediction replays from the server's state with the server's numbers (bit-exact again — see
`packages/shared/test/hotreload.test.ts`). `Welcome` carries the config too (join, reconnect, new round). The lobby
garage reads `GET /api/config` (public) when it opens and every 15 s. Offline battles always use the built-in config.
`apps/server/scripts/bot-client.ts` — a headless player for trying it: `pnpm --filter @tanks/server exec tsx
scripts/bot-client.ts --seconds 120`, then publish and watch its log.

Game server HTTP API (same port as the WebSocket): `GET /api/config`, `GET /api/maps` (public), `GET /api/status` and
`POST /api/reload` (`?scope=maps`: maps only; Bearer `ADMIN_TOKEN`; disabled without it).

## Accounts, match history and stats (stage 5b)

![Matches](screenshots/matches.png)

**Accounts.** Auth.js (Credentials, JWT session cookie) over the `users` table, passwords hashed with scrypt.
Roles: `admin` (balance, bots, accounts) and `player` (overview, matches, stats, own profile). The first admin is
created on the first start from `ADMIN_LOGIN` / `ADMIN_PASSWORD`; further accounts on the **Accounts** page. Roles are
checked three times: `src/proxy.ts` (pages, from the JWT), every Server Action and the page loaders
(`src/lib/authz.ts`, role re-read from the DB), and the machine APIs (Bearer `ADMIN_TOKEN`). Set a long `AUTH_SECRET`.

**Game ↔ account.** The game talks only to its game server, which forwards to the panel (the panel may sit on the
owner's PC only): lobby **Увійти** → `POST <server>/api/account/login` → panel `/api/game/login` → a signed game
token (HMAC, 30 days, `src/lib/tokens.ts`) kept in localStorage. Joining a battle sends `token` in `JoinOptions`
(protocol v5); `BattleRoom.onAuth` verifies it at `/api/game/verify` and the player plays as the account (its name,
`accountId` in the stats). No / bad token or panel down → a guest (stats as «Guest»). Signed in, the nick and the garage
live in the account (`PUT /api/account/me`, local storage is only a cache); offline battles are unchanged.

**Match records.** One record = one TDM round (`MatchResult`). `Match` counts everything from inside the tick without
allocations: kills / deaths / damage / healing / **shots / hits** (a shot that damaged or healed any tank counts once —
AOE and pierce included; cone / beam turrets count a shot per firing tick) per participant and per **loadout segment**
(a garage change applied on respawn starts a new segment, so per-turret stats are exact). At the round end the
server posts `MatchRecord` (Zod schema in `S/mode/record.ts`) to the panel's `POST /api/matches` (idempotent key
`room:seed:startTick`); panel down → retries after 1 / 5 / 15 s, then a log line — the battle never notices. Rounds
without humans are not stored. Tables `matches` + `match_players` (loadout history as JSON). The in-game results screen
shows hits / shots, accuracy and the turrets each player drove.

**Pages.** **Matches**: filters (map, player, won / lost, balance version), a match page with both teams, loadouts,
accuracy, the balance version and the seed (data only, no replays). **Stats**: player A vs B (together, against each other, same team), win rate, K/D,
damage / healing per minute, accuracy, favourite turrets / hulls, per-turret table, and **turret efficiency by
balance version** (chart + table: did a rebalance help?). **Profile** (`/players/[id]`, own `/profile` with name /
password). All formulas live in `packages/shared/src/mode/aggregate.ts`.

| | |
|---|---|
| ![Match](screenshots/match.png) | ![Stats](screenshots/stats.png) |
| ![Profile](screenshots/profile.png) | ![Accounts](screenshots/accounts.png) |

**Tests.** `packages/shared/test/stats.test.ts` (a full bot battle writes consistent stats, segments, accuracy dedupe,
aggregation), `apps/admin/test/accounts.test.ts` (a player can't change the balance through any action, machine APIs
need the token, a bot battle is stored once with correct numbers), `apps/server/test/accounts.test.ts` (token → account,
guest, login forwarding, retry policy). E2E (Playwright, own ports and a throwaway seeded DB, runs next to your dev
servers): `pnpm --filter @tanks/admin e2e` — admin signs in, changes a damage, publishes, the game server's
`/api/status` reports the new version; a player can't open the balance. `SCREENSHOTS=1` also refreshes
`docs/screenshots`. First time: `pnpm --filter @tanks/admin exec playwright install chromium`.

**Supply drops (stage 12b)**: Economy tab → «Supply drops» card (timers, per-type content / timing / look, the box
crystals a typical player gets per hour); Stats → «Supply drops» (humans vs bots per type, expired, drop crystals per
account hour) to tune the frequency; journal reason `box` on the player page. Buff / medkit types (stage 12c) show
their multiplier / duration or repair share in the same card and appear in Stats per type (picked per battle hour).
Details: `docs/progression.md`.

## Maps (stage 13a)

Page **Maps** (admin only; `requireAdmin` in the pages and every map action). The list shows every map with its
active version, «draft» and «practice» badges; **New map** (id, name, size, cell size → a blank map with outer walls
and two spawn strips, opened as a draft) and **Import JSON** (a map file becomes its map's draft — new or existing).

Editor (`src/components/maps`: `edit.ts` = pure edit model and operations, tested in `test/map-edit.test.ts`;
`draw.ts` = canvas; `MapEditor.tsx`): top view, levels in shades of green, cliff edges, walls, ramps with arrows,
objects, blue / red zones, the draggable Тур silhouette (scale). Tools (keys): **B** height brush (0–9 pick the level,
`[` `]` brush size), **W** wall, **K** cliff, **H** hole, **U** house (drag a rectangle; a click picks a house; «House style»,
«Another variant» = new seed, the kept look is saved with the map; houses next to each other get different seeds),
**A** ramp (drag from the foot to the top; it rises to the level past its end, or to
the selected one), **O** object (Q turns 90°), **P** spawn zone (X switches team), **E** eraser (walls, zones, ramps,
objects; keeps the level), **F** fill (Shift = zone), **S** select (drag to move, Alt+drag copies, Delete,
Ctrl+C / X / V), **T** Тур (Q turns). Ctrl+Z / Ctrl+Y (80 steps), wheel zoom, Space / middle-drag pans. Right panel:
name, description, team sizes, wall height, cliff height, killZ (empty = auto), «No cliffs» (open edges: removes / puts
back the cliff ring), «In Create battle», levels (meters or «from hull» + turret share, surface),
live schema errors, warnings (spawn room, Тур can't reach the other zone — nav check), autosave of the draft (1.2 s
after a change, only when valid), Publish (comment), Export JSON (`<id>.json`, canonical: commit it to
`S/maps/` to make it a built-in), Discard draft, versions with Roll back, Archive (out of new battles; keeps one
battle map).

Map size (stage 13a.6, `test/map-resize.test.ts`): **Resize…** dialog = width / height in cells (+ meters, Тур
lengths) and a 9-point anchor; a cut shows red on the map (cells, ramps, objects, targets) and the button turns into
«Cut and resize». A stroke of height / wall / spawn, a ramp or an object outside the map grows it to that cell (the
free field around the map). **Auto-frame** (on by default): when every border cell is a cliff, the frame moves to the
new edge (one more cell past a stroke), inner cliffs / walls stay; off = they stay as drawn. New maps start with a
cliff ring. **Crop to content** removes empty
edges (level 0, nothing on them; the frame ring is kept). Everything moves together (`resizeMap`: layers, ramps,
objects, targets / allies, the Тур marker, the view); one undo step. Limits are data (`MAP_SIZE` in
`S/maps/limits.ts`): 8–160 cells per side; above 12k cells (ground ≈ 24k triangles) or 16k nav cells the panel warns
the map is heavy.

Canvas rendering (`EditorRenderer` in `draw.ts`): a 1-px-per-cell image and a screen-sized offscreen static layer
(cells, cliffs, grid, ramps, objects); a stroke repaints only its cells' rect, pan / zoom repaints the layer, the
overlay (cursor, previews, Тур, resize preview) is drawn over a blit each frame. Strokes change the model in place
and paint via `requestAnimationFrame` (at most once a frame); React state and undo get the stroke once, on release.
The visible canvas is resized only when its box or `devicePixelRatio` changes and painted in the same task (the old
black flicker: a new `ResizeObserver` on every render reset `canvas.width`). 156×156 map, fast brush: ~0.7 ms per
frame, no blank frames.

Stage 13b (smart editor, details in [maps.md](maps.md) «Checks, symmetry, thumbnails»): the panel **Checks** lists
live errors (red) and warnings (amber) 0.4 s after a change, highlighted on the canvas (one image per result,
`highlightImage` in `draw.ts`); a click shows that one alone and centers the view on it. Errors disable Publish and
the server refuses them too. **Symmetry**: Off / Mirror X / Mirror Y / 180° — brush, eraser, fill, ramps and objects
get their mirrored twin (zones swap teams; select / paste are not mirrored); the axes and the mirrored brush are drawn
dashed. **Check symmetry** paints the differing cells magenta (the selected mode, Mirror X when off). **Try it**:
Test drive (with bots), Alone (every other tank benched), 3D preview (fly camera, no tank) save the draft and open
`<GAME_URL>/?map=draft:<id>&bots=1|0` or `&view=free` in a new tab. The game asks its server
`POST /api/account/map-draft { token, mapId }` → the panel's `/api/game/map-draft` (Bearer) → `mapForTestDrive`:
admin accounts only (401 / 403 otherwise), the draft or else the active version; the game installs it in that tab
only and starts an offline battle (`G/game/testDrive.ts`, `OfflineOptions.bench`, `FreeCamera`). Needs the game
signed in with an admin account. Publishing stores a PNG thumbnail with the version.

Data: `map_versions` (`src/lib/maps.ts`), one draft and one active row per map, row id = version; first run seeds the
built-in maps. `GET /api/maps/active` (Bearer) serves `{ maps: [{ version, map }] }`; publish / rollback / archive call
the game server's `POST /api/reload?scope=maps`. Running battles keep their map; `matches.map_version` records it.
e2e: `e2e/maps.spec.ts` (new map → draw → autosave → undo → publish → the server lists it; `MAP_SHOT=<png>` saves a
picture of the editor).
