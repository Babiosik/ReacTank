# Low-poly tanks (prototype)

Lobby → battles (team deathmatch vs bots, with a friend online or alone offline) → garage. Maps: **sandbox** —
5v5, a raised plateau with 4 ramps in the middle (the battle map); **arena** — the old practice arena (2 vs 7 plus
targets), dev shortcut only (`?map=arena`).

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
pnpm build:server      # one-file server bundle: apps/server/dist/server.mjs
```

The page opens the **lobby** and connects to the server at the page's host, port 2567 (override:
`?server=ws://host:port` or `VITE_SERVER_URL`). Without a server the lobby says so and battles run **offline**
(everything in the browser, same rules).

**For developers** (hidden, no UI links to them): `?offline`, `?map=arena` (practice map) and / or `?seed=123` skip
the lobby and start an offline battle with default settings; the seed makes spawns and bot decisions reproducible
while debugging. Match replays were cancelled: a round's seed stays in `MatchResult` / the match page only as data.

## Lobby, battles, garage (stage 4.6)

- **Бої** tab: the realtime list of battles on the server (name, map, mode, goal, score, time left, players /
  seats, bot difficulty) — Colyseus `LobbyRoom` + realtime listing of the battle rooms' metadata. «Приєднатися»
  takes a bot's seat; the «Команда» picker sets the preferred team (default: the one with fewer humans).
- **Створити бій**: name, map (battle maps only), mode (TDM for now), goal — team kill limit and / or time limit (at
  least one; with both, whichever comes first), bot difficulty, seats per team (bots hold every seat no human holds),
  and an «Офлайн» toggle (the same settings run locally). The server validates the settings (Zod schema in
  `packages/shared/src/mode/settings.ts`); invalid ones are rejected. The last form is remembered locally.
- **Гараж** tab: hull and turret with a rotating 3D preview and key stats from the config (HP, speed, turn rate /
  damage, reload or continuous fire time, range, traits). Saved in localStorage (accounts come in 5b). The preview
  uses the same renderer and `MaterialFactory` (drawn into the box's screen rectangle with a scissor), only while the
  garage is open.
- **Nickname**: the «Нік» field (saved locally; the server trims and cleans it).
- **A battle's life**: it starts right after creation; join any time. Score = team kills (self-destruction / falls
  give the enemy nothing). Kill limit reached or time up (equal score = draw) → results screen for 15 s (winner;
  kills, deaths, damage, healing per player) → the next round with the same settings and a new seed. A battle with
  no humans closes after 3 minutes.
- **In battle**: score and timer / kill goal at the top, **Tab** — scoreboard, **Esc** — menu (Продовжити / Гараж /
  Вийти в лобі). The garage mid-battle (also 1–8 / H) changes the loadout on the **next respawn**; the HUD shows what
  is queued. The lobby's React tree is unmounted during a battle (no CPU cost in the game loop).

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
  matrix «turret × hull» (cells 1.5× faster / slower than the column median are highlighted), DPS by distance.
- **Bots**: the easy / normal / hard profiles; same draft as the balance page.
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

Game server HTTP API (same port as the WebSocket): `GET /api/config` (public), `GET /api/status` and
`POST /api/reload` (Bearer `ADMIN_TOKEN`; disabled without it).

## Accounts, match history and stats (stage 5b)

![Matches](docs/screenshots/matches.png)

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
| ![Match](docs/screenshots/match.png) | ![Stats](docs/screenshots/stats.png) |
| ![Profile](docs/screenshots/profile.png) | ![Accounts](docs/screenshots/accounts.png) |

**Tests.** `packages/shared/test/stats.test.ts` (a full bot battle writes consistent stats, segments, accuracy dedupe,
aggregation), `apps/admin/test/accounts.test.ts` (a player can't change the balance through any action, machine APIs
need the token, a bot battle is stored once with correct numbers), `apps/server/test/accounts.test.ts` (token → account,
guest, login forwarding, retry policy). E2E (Playwright, own ports and a throwaway seeded DB, runs next to your dev
servers): `pnpm --filter @tanks/admin e2e` — admin signs in, changes a damage, publishes, the game server's
`/api/status` reports the new version; a player can't open the balance. `SCREENSHOTS=1` also refreshes
`docs/screenshots`. First time: `pnpm --filter @tanks/admin exec playwright install chromium`.

## Battle HUD: ally bars, names, kill feed (stage 5.1)

- **Ally HP bars** only over teammates (players and bots), never over enemies or the own tank (HP is in the HUD);
  visible through walls; green → yellow → red. A status cap on the left: ice blue = frozen, orange = burning.
  Esc menu → «Смужки HP союзників»: always (default) / only damaged allies (saved locally).
- **Heal weapons** (any turret with `heal` in `onHit` — data, not ids): wounded allies' bars get a green frame, the
  ally you are healing right now a pulsing one. No screen-edge arrows, no floating damage numbers.
- **Names** over every other tank (players by name, bots as «Бот»), camera-facing; enemy names are depth-tested
  (hidden behind walls), names farther than `NAME_MAX_DIST` (55 m) are hidden.
- **Kill feed** top right: «Killer [turret] Victim», newest first, max 5, each fades out after 6 s; ally names green,
  enemy names red, rows with me highlighted. Turret = its config `name`; afterburn kills credit the killer's turret;
  no killer (self-destruct / fall) → «Victim [💥]». Fed by sim `Kill` events — online at playback time
  (interpolation delay), like the effects.
- Rules are pure and tested in `S/hud` (`overhead.ts`, `killfeed.ts`). Rendering: `G/render/Overhead.ts` — one
  instanced billboard mesh for all bars + two for names (allies through walls / enemies depth-tested), per-instance
  attributes, view-space billboarding in the shader, only frustum-visible tanks written, zero allocations per frame.
  Names come from a 1024×512 canvas atlas redrawn only when the roster changes (checked 1×/s). The kill feed is a
  pool of 5 DOM rows rewritten only on a change (`G/ui/KillFeedView.ts`). Cost: ~0.5 µs per frame for 10 tanks, +3
  draw calls.

## Player score and K/D (stage 5.2)

- **Score** ranks players inside a team. Weights are balance data (`GameConfig.scoring`, edited on the admin
  Balance → Rules tab, published / hot-reloaded with the config): `kill` 10 per kill, `damage` 0.1 per HP,
  `heal` 0.15 per HP (a bit above damage so support players don't rank last). Each point uses the weights in effect
  when it was earned.
- Fair counting, no farming: damage = HP actually removed (no overkill), healing = HP actually restored (healing a
  full tank gives nothing); nothing for damage to yourself / allies, for static targets (dummies, the half-HP practice
  ally) or for a self-kill. Counted in `Match` (the `StatsHook`, no allocations), the same code offline and on the
  server; stored in `MatchResult.participants[].score` next to the raw counters. `PROTOCOL_VERSION` 6.
- **In-game tables** (Tab and results, one component): Player · Loadout (current hull · turret) · Score (sorted by it,
  then kills, then K/D) · K/D «2.5 (10/4)» (no deaths → ratio = kills) · Damage «1240» or «1240 / +380» (healing in
  green) · Accuracy «62%» or «—». My row highlighted; my current score is under the team score in the HUD.
- **Admin**: the match page has Score and K/D columns (ranked by score); stats / profile show score per round and
  K/D; head to head compares both. Rounds recorded before scoring have no score (`match_players.score` null) and show
  «—»; they are never recomputed and are left out of the averages. Balance versions saved before scoring get the
  default weights when read.
- Formatting and ranking rules live in `S/mode/scoring.ts` (shared by game and admin), table rows in `S/hud/board.ts`.

## Sound (stage 6a)

- **Zero files**: every sound is synthesized at load (sfxr-style, `S/audio/synth.ts`: oscillator / noise layers,
  envelope, pitch slide, vibrato, one-pole filters; deterministic, own seeded rng) into a 22 kHz `AudioBuffer`, one
  sound per task so loading never stalls a frame. Loops cross-fade their tail into the head (no click on wrap).
- **Registry** `S/audio/sounds.ts` (`SOUNDS`): id → `{ synth | file, bus, volume, loop?, priority, range?, spamMs? }`.
  To replace a sound with a recording, put e.g. `apps/game/public/sounds/cannon.ogg` there and change that entry to
  `file: 'sounds/cannon.ogg'`; no game code changes. Role sounds (hits, explosion, kill, respawn, engine, UI) are named
  in `SFX`.
- **Weapons are data**: `WeaponConfig.sound` (a one-shot for discrete weapons, a loop for cone / beam) and
  `chargeSound` (looping hum for `chargeMs`, its pitch rises with charge progress). The Zod schema checks the id
  exists and the kind fits; the admin has a select for both. Balance versions saved before sounds get defaults by
  fire kind when read.
- **Client** `G/audio`: `AudioEngine` (one per page) creates the `AudioContext` on the first click / key (autoplay
  rules); buses master → sfx / engine / ui; 16 pre-built one-shot voices (gain → stereo pan) allocated by
  `VoicePool` (`S/audio/voices.ts`: free slot first, else steal the weakest = lowest priority, then quietest, then
  oldest, only for a stronger sound; same sound within its `spamMs` dropped). 8 separate loop channels (engines,
  streams, charge hums) follow the game each frame with smoothed gain / pan / pitch. Only the one-shot source node is
  created per play (Web Audio sources are single-use).
- **Positional**: cheap manual math, not `PannerNode`/HRTF (`S/audio/spatial.ts`): listener at the own tank facing
  the camera yaw; gain (1 − t)² from 6 m to the sound's range; pan = sideways component, centered near the listener.
- `BattleAudio` plays events from the same hook as the visual effects, so online they line up with the interpolated
  picture; the own shot sounds at once with the local muzzle flash. Engines: own always, other tanks only the 3
  nearest; pitch / loudness follow speed. Hits on me are louder and non-positional; «kill confirmed» when I kill;
  round-end jingle (win / lose / draw); UI click on every button.
- **Volume**: master / effects / engine / UI sliders and «mute» in the settings menu (stage 6c); **M** toggles mute
  anywhere (a muted context is suspended: no CPU).

## Visual effects and feel (stage 6b)

- **No new draw calls**: everything goes through the existing `Effects` pools (`G/render/Effects.ts`): one
  `InstancedMesh` of 768 particles (slots handed out by `SlotPool`, `S/fx`: free slot first, else the oldest is
  recycled), one of lines (beams / tracers), the fixed point-light pool (ultra). Particle primitives: `burst`,
  `spray` (rate per second), `ring` (flat shockwave), `glow` (swelling flash), `stream` (particles flowing a → b).
- **Budget per preset** (`FX_BUDGET` in `S/fx`): count / rate multiplier low 0.35 · medium 0.7 · high / ultra 1, wreck
  time 3 / 4 / 5 s. Measured offline on sandbox 5v5 at low with a full particle pool: ≤ 34 draw calls, effects update
  ≈ 0.02 ms / frame.
- **Colours come from weapon data** (`color`): muzzle flash / sparks are lightened weapon colours, the splash shockwave
  ring uses the blast radius (`aoeRadius` in the Explode event), shells with `bounces` leave a glowing trail, the
  charge glow (`chargeMs`) tints the barrel. Status colours on tanks (fire, frost) come from the first weapon with a
  `burn` / `slow` onHit (`statusColors`). Healing beams: particles flow target → shooter in the weapon colour,
  draining beams shooter → target, reddened. Hot cone streams (burn onHit) rise, cold ones sink.
- **Destruction**: explosion + ring + flash; the turret is blown off, tumbles and bounces; the hull stays as a charred
  wreck with dying embers and smoke, sinks into the ground over its last second and is hidden until the respawn (the
  per-tank meshes are the pool, so nothing is allocated). Respawn: ring + glow + rising sparks.
- Hits: bright metal sparks on tanks, a dust puff + a few sparks on walls (Vii shots ending on walls too). Tanks below 30 % HP
  smoke (`smokeRate`); burning tanks get flame tongues, frozen ones frost particles + the blue tint.
- **Feel**: hit marker (X at the impact point, bigger red X for a kill) only for my confirmed Hit / Kill events
  (`hitMarkerFor`: the server's events online, never the local muzzle prediction; continuous weapons send no Hit
  events, so only their kills show it). Camera shake (`CameraShake`: trauma, decays, offset ∝ trauma²) from blasts /
  kills within 22 m and from hits on me; **«Тряска камери»** in the settings, on by default. Red
  pulsing vignette below 35 % HP (`lowHpVignette`, CSS only; can be turned off in the settings). Recoil: turret slides back and the hull rocks (visual only).

## Playing together

The server is authoritative: the simulation and the bots run only there, clients send inputs. One Colyseus room =
one battle (settings in the room metadata). When a player leaves, the bot takes the seat back (after a 20 s
reconnect window).

### Same LAN

On your PC (the host):

```bash
pnpm dev:all           # = pnpm dev:server + pnpm dev in one terminal; Vite listens on 0.0.0.0:5173
```

You open `http://localhost:5173`, create a battle; the friend opens `http://<your-LAN-IP>:5173` (`ipconfig` shows the
IP) and joins it from the list. Windows asks to allow Node through the firewall the first time: allow it on private networks (ports 5173 and 2567).

### Over the internet with Tailscale (friend connects to your PC)

1. Both install [Tailscale](https://tailscale.com) and log in to the same tailnet (or share your machine with the
   friend from the admin console).
2. On your PC: `pnpm dev:all`; `tailscale ip -4` prints your address (100.x.y.z), or use the
   MagicDNS name.
3. The friend opens `http://100.x.y.z:5173` (the lobby points the WebSocket at the same host, port 2567).

No port forwarding; traffic is end-to-end encrypted by Tailscale. A match is ~55 kbit/s down per player.

### A cheap VPS

```bash
pnpm build:server                                  # -> apps/server/dist/server.mjs (deps bundled)
VITE_SERVER_URL=wss://tanks-ws.example.com pnpm build   # client -> apps/game/dist
```

Copy `server.mjs` to the VPS (Node 20+, any 512 MB box), run `PORT=2567 node server.mjs` (as a systemd service,
or `pm2`). Serve `apps/game/dist` as static files. With a domain, Caddy does TLS for both (browsers on an https page
need `wss://`):

```
tanks.example.com    { root * /srv/tanks; file_server }
tanks-ws.example.com { reverse_proxy localhost:2567 }
```

Without a domain: plain `http://<vps-ip>` for the static files and build the client with
`VITE_SERVER_URL=ws://<vps-ip>:2567` (open port 2567 in the VPS firewall).

### Bad network for manual testing

```bash
pnpm dev:server
pnpm netsim -- --latency 75 --jitter 25 --loss 5   # one-way ms, ±ms, % of inputs/snapshots dropped
```

Open `http://localhost:5173/?server=ws://localhost:2568`. The HUD (bottom left) shows ping, snapshot loss ↓, input
loss ↑ (reported by the server), players, and the size of the last prediction correction when it is noticeable.

What to check by hand: driving feels instant at 150 ms; no rubber-banding when driving alone; other tanks move
smoothly; your own muzzle flash is immediate while hits/explosions come from the server; with `--loss 10` it degrades
gracefully; killing the server tab or `pnpm dev:server` shows "перепідключення…" and the game resumes.

## Networking (`packages/shared/src/net`, `apps/server`, `apps/game/src/net`)

- **`Match`** (shared, transport-agnostic) = **one TDM round**: world + bots, team seats, mode rules (registry
  `MODES` in `mode/rules.ts`: kill scoring and end-of-round check, time counted in ticks), participant stats (kills,
  deaths, damage, healing — via a `StatsHook` the sim calls, no allocations), the results phase, input jitter buffer,
  validation, lag compensation, snapshot/event encoding. `nextRound(seed)` builds the next round with the same
  settings, humans keep team and garage. The finished round is a **`MatchResult`** (settings, seed, `configVersion`
  hash, duration, winner, per-participant stats) — the unit stats are kept in (stage 5 stores it). Offline play
  drives the same `Match` with local input. `BattleRoom` (Colyseus) only moves bytes and calls `step()` from a
  drift-free fixed ticker (absolute schedule + accumulator; rebases after a long stall). Tests drive `Match` directly.
- **Inputs** (C→S, 30/s): `seq` + quantized axes + flags; each packet repeats the last 3 unacked inputs, so a lost
  packet costs nothing. The server validates (clamped to −1..1, seqs must increase, token-bucket rate limit, Colyseus
  `maxMessagesPerSecond`), buffers them and applies **one per tick in seq order**, not just the latest — so the
  client's replay matches. An empty buffer repeats the last input; a backlog > 2 for 0.5 s is trimmed (latency stays low).
- **Snapshots** (S→C, every 2nd tick = 15 Hz, own binary format over `DataView`): tanks (31 B each: pose quantized to
  5 mm / 1e-4 rad, HP, timers, statuses), shells (9 B), score, round phase, players; plus the receiver's own tank as exact doubles
  and its last applied input `ackSeq`. Sandbox 5v5: **~415 B per snapshot** (max 456 B), server **~0.08 ms/tick**.
  `PROTOCOL_VERSION` is bumped on any wire change and on sim/config changes an old client would mispredict.
  Events (shots, hits, explosions, kills, …) go in a separate message per snapshot interval. JSON messages: `Welcome`
  (settings, seed, tanks; a new one starts each round), `Scoreboard` (on change, ≤ 2/s), `RoundEnd` (MatchResult).
- **Prediction / reconciliation** (`Predictor`): the own tank runs `stepTankMotion` — the exact movement steps of
  `stepWorld` — so without outside influence the prediction is bit-identical to the server. On each snapshot it
  resets to the server state at `ackSeq` and replays the unacked inputs; the drawn pose stays continuous and the
  difference decays over ~100 ms. Teleports (death, respawn, > 4 m) snap.
- **Interpolation** (`SnapshotBuffer`, `ClockSync`): other tanks and shells are drawn 100 ms in the past between the
  two surrounding snapshots; events are released when the view reaches their tick. Own shots show muzzle flash /
  recoil / Vii charge locally right away; damage is server-only. Shells keep the direction between the two
  snapshots, so fast ones are drawn as tracers online too.
- **Lag compensation** (hitscan only, Vii, `PoseHistory`): a ring buffer of tank poses for the last 300 ms. Each
  input packet carries the server tick the client was drawing (`viewTick`); when that player's hitscan fires, the other
  tanks are moved back to that (interpolated) moment for the hit test, then restored. That is the moment the player
  actually saw — RTT + interpolation delay back, more precise than RTT/2 — clamped to 300 ms. Projectiles are not
  compensated.
- **Reconnect**: the Colyseus SDK reconnects automatically; the server keeps the tank idle for 20 s, then a bot takes
  it. A failed reconnect returns to the lobby.

## Settings and control schemes (stage 6c)

**Settings menu** (React, `G/lobby/SettingsMenu.tsx`): lobby header «Налаштування» and Esc → «Налаштування» in battle.
Graphics (quality auto / low … ultra, manual render scale, FPS box), sound (master / effects / engine / UI, mute),
interface (camera shake, low-HP vignette, enemy names, ally HP bars), controls (scheme + mouse sensitivity).
- One Zod schema `PlayerSettings` (`S/settings.ts`), every field falls back to its default on its own.
  `SettingsStore` keeps the one copy on the client: localStorage `tanks.settings` (first start reads the pre-6c keys
  `tanks.quality / audio / shake / allyBars`); signed in, the account is the source of truth (`users.settings`,
  JSON, migration 0003): adopted on login / restore, every change sent back (debounced `PUT /api/account/me`); an
  account without settings gets the local ones. Graphics, audio and the battle session subscribe to the store.
- An open menu never pauses the battle (online it can't); the tank just gets idle input.

**Control schemes** (`S/controls.ts`, data: key codes per action + hint lines), default for new players **2**:
1. WASD + `<` `>` (turret) + `?` (center) — the original · 2. WASD + ← → (turret) + ↓ / ↑ (center) ·
3. arrows + Z X (turret) + C (center) · 4. WASD + mouse: pointer lock (click the battle), mouse turns the turret,
left button fires, C centers the turret; Esc frees the cursor and opens the menu.
- The input layer (`G/game/Keyboard.ts`) tracks held codes + mouse and calls `sampleScheme` → `TankInput`.
- Mouse aim is an **absolute turret target angle relative to the hull** in `TankInput` (`aimTurret`, `aimAngle`, u16
  on the wire, `PROTOCOL_VERSION` 7). The sim turns the turret toward it the shortest way, limited by
  `turretTurnRate` (`updateTurret`), the same code on the server and in prediction. Hull-relative on purpose: A / D
  turn the turret and the camera with the hull. A world angle made the turret fight the hull turn (hull 95°/s vs
  turret 70–120°/s), so the view swung and drifted back after the key was released. The client's `MouseAim` never
  leads the turret by more than 90° (the camera follows the turret, the cursor is hidden). Bots never set it.
- Always: Space fire · Tab scoreboard · Esc menu · 1–8 turret · H hull (both on the next respawn) · F1 hint with the
  ACTIVE scheme's keys (shown 10 s at every round start) · F3 bot overlay (offline) · M mute.
  Physical keys (`KeyboardEvent.code`), so a Ukrainian layout works too.

## Architecture notes

- **Terrain.** The map is a grid with a height field: floor, `^` plateau (2 m), ramps `R L D U` (by the
  direction they rise; a run blends between the floors at its ends) and walls (top = 2.6 m above the
  highest floor next to them). Tanks have `z` and fall off ledges with gravity; ground more than
  `CLIMB_HEIGHT` (1 m) above a tank blocks it, so cliffs are walls from below and ramps are drivable.
- **Box colliders.** Tanks are oriented boxes (`length × width × height` in the hull config) against wall /
  cliff cells and each other (SAT; cell seams are ignored so boxes slide along walls). Tanks on different
  levels don't collide. The same box is the 3D hit box for shells, rails, cones, beams and AOE.
- **Shots are 3D.** They leave at `z + muzzleHeight` and raycast the height field (`raycastTerrain`), so
  plateau edges and walls block them and a shot can pass over a wall from high ground. A 500 m/s shell
  covers ~17 m per tick; every tick it raycasts its whole segment, so nothing is tunnelled through.
- **Auto-aim** (`sim/autoaim.ts`, `aimShot`; the same pure function for players, bots, server and prediction;
  the turret never moves, only the shot):
  - *Horizontal* (`autoAimYaw`): an enemy whose center is within this angle of the turret, with nothing in the
    way, gets the shot aimed at its center; smallest angular offset wins, then the nearest. Kotyhoroshko / Perun /
    Didky 3°, Blud 2° (direct shot only), Vii 1.5°. Not for cone/beam (they have `coneAngle`).
  - *Vertical* (`autoAimPitch` up, `autoAimPitchDown` down): then the shot pitches toward that tank (or the
    nearest enemy box under the crosshair). Shooting off the plateau at a tank 5 m below needs ~27°, so shells
    and the hitscan aim up to 15° (Vii 12°) up and 30° down. It tries the box center, then higher and lower points,
    so a tank half hidden behind a plateau edge is hit where it shows instead of the edge eating the shot.
    Cone/beam weapons accept targets within `max(pitch limit, coneAngle / 2)` vertically.
- **Terrain-hugging shells** (`groundHug`, Blud 1.2 m): unless auto-aim locked onto a target, the shell flies
  at this height above the ground: climbs ramps, drops off ledges, and reflects off walls and cliffs higher than
  `CLIMB_HEIGHT` (`raycastHug`). After any bounce it hugs too. So a Blud shell fired off the plateau bounces off
  the low lowland walls instead of sailing over them, and the path after a bounce stays at tank height.

- `stepWorld(world)` advances one fixed tick; inputs go in via `setInput(tank, input)`, results come out as
  pooled `world.events`. Tanks keep `prev*` pose for render interpolation. `setupMatch` fills a world the same way
  offline and on the server, so a seed means the same match in both.
- Weapons are data (`packages/shared/src/config`): `fire`, `chargeMs`, `barrels`, `bounces`, `aoeRadius`,
  `pierce`, `coneAngle`, `energy*`, `onHit: [{damage} | {heal} | {slow, ms} | {burn, max, decay}]`.
  Amounts are per hit for discrete weapons and per second for continuous ones (cone/beam).

| Turret | fire | Speed / reload | Notes |
|---|---|---|---|
| Котигорошко (`kotyhoroshko`) | projectile | 500 m/s, 1 s | plain shell, no splash; drawn as a tracer |
| Перун (`perun`) | projectile | 400 m/s, 1.5 s | AOE 4 m with falloff; tracer |
| Блуд (`blud`) | projectile | 44 m/s, 0.65 s | 5 bounces, terrain-hugging |
| Дідьки (`didky`) | projectile | 47.3 m/s, 0.255 s | 2 alternating barrels |
| Карачун (`karachun`) | cone | energy | damage + slow; puts out fire |
| Мавка (`mavka`) | beam | energy | locks a target: damages enemies, heals allies |
| Змій (`zmii`) | cone | energy | damage + afterburn that keeps hurting and fades; thaws frost |
| Вій (`vii`) | hitscan | 2.667 s + 0.855 s charge | the charge can't be cancelled, pierces (×0.5 per target) |

  Each turret has a one-line `description` (data, shown under the name in the garage).
  **Stage 8.0 rename** (Ukrainian folklore): the pre-8.0 ids live only in `packages/shared/src/config/legacy.ts`
  (aliases) and are used only by migrations: the admin DB (`apps/admin/src/db/data-migrations.ts`, run by
  `prepareDb` on the first start after an automatic `VACUUM INTO` backup in `data/backups/`, recorded in
  `data_migrations`, idempotent) and the guest garage in localStorage (`parseStoredLoadout`). The server and
  the protocol never map old ids: a config with them fails `parseGameConfig`, a garage message is ignored.

  Fast shells are drawn as tracers: the same instanced ball stretched back along the flight
  (`projectileSpeed` × 12 ms), so no extra draw calls.

  Hulls: light (fast, 140 HP), medium (200 HP), heavy (slow, 300 HP). The arena has an allied dummy
  at half HP (map symbol `A`) to test healing.
- Practice targets are just static tanks (`hull: dummy`, team 99) — bots will reuse the same entity.

### Bots (`packages/shared/src/bots`)

A bot is a function that fills the same `TankInput` a player does; the sim can't tell them apart.
Call `updateBots(sys, world)` right before `stepWorld(world)`.

- **Deterministic.** The only randomness is `world.rng` (mulberry32, seeded via `createWorld(config, map, seed)`).
  `Math.random`, `Date.now`, DOM and Node APIs are banned in `packages/shared/src` — `test/purity.test.ts` greps for them.
- **Thinking vs driving.** Each bot *thinks* at `profile.thinkHz` (10 Hz = every 3rd tick, staggered by tank id):
  perception, state machine, path planning, fire decision. It *drives* every tick: steering toward the next
  waypoint, a rate-controlled turret with a dead zone (compensating hull rotation), trigger when aligned.
- **States:** `patrol` → `chase` (last seen position) → `attack` (hold the preferred distance, circle the target,
  back off if too close) → `retreat` (low HP: a spot away from the threat, preferably out of its sight; back after
  a pause), plus `support` for heal weapons (drive to the most wounded ally and heal it).
- **Targets:** nearest visible enemy, weighted toward low HP, sticky.
- **Line of sight** (`sightMask`, `canSee`): 3D rays from the muzzle to 5 points inside the target's hit box
  (center, halfway to the front/back/sides). Visible = the center, or 3 of the other 4: the nose of a hull poking
  out of cover is not enough. (The old check stopped the ray a hull radius short of the center, so a tank parked
  right behind a corner counted as visible: that is why bots shot players who still thought they were in cover.)
  Sight is judged at `thinkHz` and re-checked on the tick the trigger is pulled.
- **Reaction:** `reactionMs` runs on every new sighting: a new target, or the same one coming back into view
  after > 250 ms out of sight (before, only switching targets restarted it, so a player re-emerging from cover got
  shot at once). `profile.prefire` (hard only): for 1.5 s after losing sight the bot fires at the spot where the
  target vanished; easy/normal never fire at a target they can't see. Networking does not make bots early: the
  server has a player *behind* their own predicted view (inputs reach it RTT/2 later), never ahead.
- **Navigation:** A* on a nav grid (each wall cell split 3×3), 8 directions, no corner cutting; every nav cell
  stores its distance to the nearest wall, so one grid serves every hull radius. Paths are string-pulled
  (skip points with a clear straight drive), recomputed on a timer or when the goal moves, and all buffers are
  preallocated (zero allocations per tick). Stuck detection: barely moved for 1.2 s → back up, replan.
- **Aiming is derived from weapon data, never from turret ids:** projectile → intercept by `projectileSpeed`;
  charged hitscan → where the target will be when `chargeMs` ends (keeps tracking during the charge, and only
  commits if the target's sideways drift is small); cone/beam → keep the target inside `coneAngle` and `range`,
  with energy hysteresis so it never runs into overheating. No shot if a wall or an ally is in the line of fire
  (except a heal weapon aimed at that ally). Preferred distance comes from `range`, `fire`, `aoeRadius` and
  the profile's aggression, so a new turret needs no bot code.
- **Difficulty is data:** `BotProfile { reactionMs, aimErrorRad, thinkHz, retreatHpRatio, aggression, sightRange, prefire }`
  in `config.botProfiles` (`easy` / `normal` / `hard`) — to be edited from the admin panel in stage 5.
- **F3 overlay:** one `LineSegments` (one draw call): white path with goal cross, a diamond above each bot
  colored by state (grey patrol, yellow chase, red attack, blue retreat, green support), a line to its target,
  sight rays to the target's 5 box points (green clear / red blocked), a white starburst while the bot has just
  spotted it, plus a text list (seed, HP, state, target, how long it has seen it, reaction left, pre-fire).
  Hidden = not updated at all.
- **Auto-aim vs aim error:** the 3° horizontal auto-aim also catches some of the bots' aim error, so easy bots
  got `aimErrorRad` 6° → 6.5°, which keeps their hit rate where it was (tested: 87% vs 86% before).
- **Heights:** the nav grid stores ground height; A* never steps up a cliff (ramps only), clearance counts
  unclimbable ground as an obstacle, line of sight and line of fire are 3D (muzzle to box, over the terrain,
  within the weapon's auto-aim).
- **Avoidance:** while following a path a bot bends its route away from nearby tanks; in a head-on jam the
  higher id yields, so bots don't drive into each other.
- Map symbols: `B` enemy bot, `b` allied bot. Hull and turret are picked from the seeded RNG.
- Measured in Node: 10 bots on the sandbox ≈ 0.085 ms per tick (sim + bots), 8 bots on the arena ≈ 0.04 ms.

### Quality presets (`apps/game/src/render/quality.ts`)

| | low | medium | high | ultra |
|---|---|---|---|---|
| Material | Lambert, flat, vertex colors | Standard + PMREM env | + normal maps | same |
| Shadows | blob | 1 directional (PCF) | CSM ×3 | CSM 2048 |
| Post | — | — | SSAO + bloom | + SMAA |
| Point lights pool | 0 | 0 | 0 | 6 (fixed) |
| Max pixel ratio / height | 1 / 720p | 1 / 1080p | 1.5 | 2 |

- Materials are created only by `MaterialFactory` (meshes bind to a key); a preset change is one rebuild.
- `postprocessing` and CSM are dynamically imported — not even downloaded on low/medium.
- Normal maps are generated only for high+ and disposed when going lower.
- "Auto" picks a start level from the GPU name, then `AutoQuality` lowers render scale (down to 60 %) and
  then the preset when FPS < 28.
- Three.js r187 requires WebGL2. If a target PC only has WebGL1, pin `three@0.162` (+ matching `postprocessing`).

