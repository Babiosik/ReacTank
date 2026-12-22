# Gameplay

Lobby, battles, garage, battle HUD, score, teams, settings and controls. Back to [README](../README.md).

## Lobby, battles, garage (stage 4.6)

- **Бої** tab: the realtime list of battles on the server (name, map, mode, goal, score, time left, players /
  seats, bot rank) — Colyseus `LobbyRoom` + realtime listing of the battle rooms' metadata. «Приєднатися»
  opens the team dialog (humans / bots / seats of blue and red, see «Teams» below) and takes a bot's seat.
- **Створити бій**: name, map (battle maps only; its top-view thumbnail and description under the choice), mode (TDM for now), goal — team kill limit and / or time limit (at
  least one; with both, whichever comes first), seats per team (bots hold every seat no human holds),
  my team (blue / red) and an «Офлайн» toggle (the same settings run locally). The server validates the settings (Zod schema in
  `packages/shared/src/mode/settings.ts`); invalid ones are rejected. The last form is remembered locally.
- **Гараж** tab: hull and turret with a rotating 3D preview and key stats from the config (HP, speed, turn rate /
  damage, reload or continuous fire time, range, traits). Saved in localStorage (accounts come in 5b). The preview
  uses the same renderer and `MaterialFactory` (drawn into the box's screen rectangle with a scissor), only while the
  garage is open.
- **Nickname**: the «Нік» field (saved locally; the server trims and cleans it).
- **A battle's life**: it starts right after creation; join any time. Score = team kills (self-destruction / falls
  give the enemy nothing; a fall into a hole / off an open edge within 3 s of an enemy hit or push is that enemy's kill). Kill limit reached or time up (equal score = draw) → results screen for 15 s (winner;
  kills, deaths, damage, healing per player) → the next round with the same settings and a new seed. A battle with
  no humans closes after 3 minutes.
- **In battle**: score and timer / kill goal at the top, **Tab** — scoreboard, **Esc** — menu (Продовжити / Гараж /
  Вийти в лобі). The garage mid-battle (the only way: no hull / turret keys) changes the loadout on the **next respawn**; the HUD shows what
  is queued. The lobby's React tree is unmounted during a battle (no CPU cost in the game loop).

## Teams, spawn zones, spawn protection (stage 10a)

- **Equal teams**: `TEAM_BLUE` (0) / `TEAM_RED` (1); `TEAM_PLAYERS` / `TEAM_BOTS` are gone. Every team has
  `teamSeats` seats; bots hold each seat no human holds, so both teams stay full when people join / leave.
  `MapDef.teamSize` = seats per team a map allows.
- **Choosing**: the lobby metadata has `teams` (humans / seats per team); «Приєднатися» opens `JoinDialog` with both
  teams; the suggested one (`defaultTeam`: fewer humans, blue on a tie) is the primary button, a full team is
  disabled. «Створити бій» has «Моя команда». Offline the same.
- **Switching**: never mid-round. On the results screen «Перейти до синіх / червоних» (`NetMsg.Team` →
  `Match.requestTeam`, answer `TeamChoice` = the team for the next round) — allowed if that team has a seat next
  round, counting everyone's planned team; pressing «Лишитися» cancels. `nextRound` seats everyone on their planned team.
- **Rejoin**: `Match` remembers the team of whoever left this round by account id, or by `guestId` (random id in the
  guest's localStorage, sent in `JoinOptions`); coming back in the same round puts them on that team whatever they
  pick. A new round (new `Match`) forgets.
- **Colors**: the hull band, overhead names, Tab / results tables, kill feed — by the tank's team (blue / red); the
  player's own row / score stays highlighted. MatchResult / admin store the team as 0 / 1 (shown Blue / Red).
- **Spawn protection**: `spawnProtectionMs` (config, default 2000, admin «Rules»): after a respawn enemies deal no
  damage, no pushes, no slow / burn (`applyOnHit`, `impulseHit`); the tank's first shot (or stream) ends it. Bots
  skip protected targets. `protectMs` is in the snapshot (`PROTOCOL_VERSION` 13); the client blinks hull + turret
  (visibility toggles, ~8 Hz) — no new materials or draw calls.

## Battle HUD: ally bars, names, kill feed (stage 5.1)

- **Ally HP bars** only over teammates (players and bots), never over enemies or the own tank (HP is in the HUD);
  visible through walls; filled with the team's color (HP = bar length) on a dark background. A status cap on the
  left: ice blue = frozen, orange = burning.
- **Team colors** have one source, `TEAM_COLORS` (`S/mode/rules.ts`): `G/ui/teamColors.ts` sets the CSS
  `--team0/--team1` from it at startup (Tab board, kill feed, lobby), `teamRgb` gives names and bars the same RGB.
  Esc menu → «Смужки HP союзників»: always (default) / only damaged allies (saved locally).
- **Heal weapons** (any turret with `heal` in `onHit` — data, not ids): wounded allies' bars get a green frame, the
  ally you are healing right now a pulsing one. No screen-edge arrows, no floating damage numbers.
- **Names** over every other tank (players by name, bots as «Бот»), camera-facing; enemy names are depth-tested
  (hidden behind walls), names farther than `NAME_MAX_DIST` (55 m) are hidden. Name color = the tank's team color
  (blue / red, allies and enemies alike).
- **Kill feed** top right: «Killer [turret] Victim», newest first, max 5, each fades out after 6 s; names in their
  team's color, rows with me highlighted. Turret = its config `name`; afterburn kills credit the killer's turret;
  no killer (self-destruct / fall) → «Victim [💥]». Fed by sim `Kill` events — online at playback time
  (interpolation delay), like the effects.
- Rules are pure and tested in `S/hud` (`overhead.ts`, `killfeed.ts`). Rendering: `G/render/Overhead.ts` — one
  instanced billboard mesh for all bars + two for names (allies through walls / enemies depth-tested), per-instance
  attributes, view-space billboarding in the shader, only frustum-visible tanks written, zero allocations per frame.
  Names come from a 1024×768 canvas atlas (names + quick chat bubbles) redrawn only when the roster changes (checked 1×/s). The kill feed is a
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

## Kill streaks

- **Counting** (`S/mode/streaks.ts`, `StreakTracker` inside `Match`, so server and offline share it): kills in a row
  without dying, per tank, only for credited kills (the ones that score: no self / team kills; dummies don't count).
  Any death resets the victim's streak. A new round is a new Match, so streaks and first blood start over.
- **Wire**: the result rides in the Kill event's existing `value` (f32): killer's streak (bits 0–7), the victim's
  streak this kill ended (8–15), first blood (bit 16). `PROTOCOL_VERSION` 15.
- **Callouts** are balance data (`GameConfig.streaks`, admin Balance → Rules): milestones at exact thresholds
  (3 «Розгін!», 5 «Нестримний!», 7 «Лють!», 10 «Легенда степу!»), «Перша кров!» (the round's first credited kill),
  «Обірвав серію!» (killing a tank on a streak ≥ `endedMin` = 5). Older balance versions get the defaults.
- **Own** callouts: big centered text (~2 s CSS fade, `.hud-streak`) + the `streak` UI sound instead of the kill
  confirm. **Others'** (allies and enemies): only a tag next to the killer in the kill feed.
- **Longest streak** of the round: `ParticipantStats.longestStreak` → `MatchResult` / `MatchRecord` (optional for
  older records), «Серія» column in Tab / results, «Streak» column on the admin match page (`match_players.longest_streak`,
  null = «—» for older rounds).

## Team quick chat

- **Phrases** are balance data (`GameConfig.quickChat`, admin Balance → Rules): «За мною!», «Потрібне лікування!»
  (`request: 'heal'`), «Відступаємо!», «Дякую!»; up to 4 (`MAX_QUICK_PHRASES`; older versions with more are cut to
  the first 4), `cooldownMs` 2000. Older versions get the defaults.
- **Keys**: **1–4** send phrase 1–4 at once (config order; `QUICK_CHAT_KEYS`, no menu). They are in `RESERVED_KEYS`
  (Space, F1, F3, Tab, Esc, M, 1–4), which no control scheme may use — `test/quickchat.test.ts`. The F1 hint lists
  the phrases with their keys; also Settings → Керування.
- **Network**: C→S `QuickChat {phrase}` → `Match.quickChat` (valid index, one per cooldown per player in world ticks,
  `NetPlayer.lastChatTick`) → S→C `QuickChatEvent {tankId, phrase}` to `Match.chatAudience` = connected players of the
  author's team (author included). Offline the same `Match.quickChat`, delivered locally. `PROTOCOL_VERSION` 16.
- **Bots**: a heal request makes every allied bot whose weapon heals (onHit data) favour the author as patient for
  `HEAL_CALL_MS` (6 s, within 3× sight range, even at full HP; `requestHealing` in `S/bots`).
- **Show**: a bubble with the phrase over the author for 3 s (white box tinted with the team color, from the name
  atlas — now 1024×768: 32 name slots + phrase slots — drawn in the allies' name layer: no new draw call),
  a «Name: phrase» row in the kill feed (italic, light blue), the `quick_chat` UI sound (Settings → Звук can turn it off).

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
- Always: Space fire · 1–4 team phrase · Tab scoreboard · Esc menu · F1 hint with the ACTIVE scheme's keys (opens by
  itself for 10 s at every round start only for the first rank, Новобранець, and guests / offline without an account —
  `helpOnStart`; everyone else toggles it with F1) · F3 bot overlay (offline) · M mute. Hull / turret only in the garage.
  Physical keys (`KeyboardEvent.code`), so a Ukrainian layout works too.

## Supply drops

Online only: boxes fall on parachutes to a marked spot; drive over one to take it (bots take them only in passing).
«Кристал» (+1) every ~25 s, «Скарб» (+100, announced «Скоро впаде скарб!», a light pillar on medium+) about once per
2.5 h of battle. Crystals go to signed-in accounts only. Buff boxes (no announcement, some buff every ~50 s): «Сила»
(red, star: damage and healing ×1.5), «Броня» (blue, shield: incoming damage ×0.5, burn too), «Швидкість» (yellow,
chevrons: speed, acceleration, turning ×1.35) — 15 s each, the same one again restarts the timer; «Аптечка» (green,
cross: +50% HP, not taken at full HP). A buffed tank glows in the buff colour (enemies see it too); own buffs show as
icons with a timer over the HP bar. Rules and data: `docs/progression.md` «Supply drops» / «Buff drops».
