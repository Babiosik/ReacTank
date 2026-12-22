# Game modes and capture the flag (stage 16a)

## Mode base (`S/mode`)

- `MODE_IDS = ['tdm', 'ctf']`. Each mode has **data** in `MODE_DEFS` (`settings.ts`: its score limit field —
  `killLimit` / `captureLimit` — and default, `supports(map)` = the map has the mode objects it needs) and
  **rules** in `MODES` (`rules.ts`, `ModeRules`: `killScorer` = who is credited with a kill, `killsScore` = kills add
  to the team score, `checkEnd`). Labels: `MODE_NAMES`, `MODE_SHORT`, `MODE_LIMIT_LABELS`.
- `MatchSettings.captureLimit` (1..99). `parseMatchSettings` checks: the map supports the mode, only the mode's own
  score limit is set, and at least it or a time limit. `defaultMatchSettings({ mode })` sets the mode's limit;
  `withMode(s, mode)` switches; `battleMaps(mode)` = battle maps that support it; `mapModes(map)` = modes of a map.
- Maps declare modes by their objects: `modeObjects: [{ type: 'flag', team, x, y }]` (one cell each; `docs/maps.md`).
  Built-in sandbox has both flag bases (corners, away from the spawn zones).
- «Створити бій»: mode first, then only compatible maps, limits of that mode (`G/lobby/CreateBattle.tsx`). Battle list
  shows the mode and `captureLimit` (`BattleMetadata.captureLimit`). Dev: `?offline&mode=ctf`.

## Capture the flag rules (`S/sim/flags.ts`, pure, deterministic)

- `world.flags` (`FlagSystem`): on in a ctf round (`enableFlags`, from `GridMap.flagBases`), paused on the results
  screen. Updated at the end of `stepWorld` (after movement and kills).
- A tank within `ctf.pickupRadius` (and 3 m in height) of the enemy flag on its base / on the ground takes it (one per
  tank). The carrier dies → the flag drops where it died; it fell into the void / died over a hole → straight home
  (`FLAG_VOID`). An own tank touching its dropped flag returns it; untouched `ctf.autoReturnMs` (30 s) → home by
  itself. The carrier on its own base while its own flag is there → capture.
- Events (`value` = flag team | bits): `FlagTake` (`FLAG_FROM_BASE` = a steal), `FlagDrop` (`sourceId` = credited
  killer of the carrier), `FlagReturn` (`tankId -1` = by itself), `FlagCapture`.
- Round: team score = captures; capture limit (default 3) or time; by time more captures win, equal = draw.
- Snapshot: a flag block after the drops (phase, carrier, position, return timer); `PROTOCOL_VERSION` 25. The client
  mirror writes `world.flags` (`S/net/mirror.ts`).

## Points (`S/mode/ctf.ts`, config `ctf` in the balance, admin «Rules»)

- A capture pays `capturePool` (50): `stealShare` (10 %) to who took the flag off the base, `captureShare` (20 %) to
  who brought it home, the rest split by the way home each carrier won — driving distance to the own base on the nav
  grid (`navDistances` from each base, once per round); driving away earns 0, never minus. The sum is always the pool.
- Return by touch `returnScore` (10); killing the enemy carrier `carrierKillBonus` (5) on top of the kill.
- `MatchResult.ctf` = captures / steals / returns by team; participants get `steals` / `captures` / `returns`
  (admin DB columns, match page «Cap / steal / ret»).
- Economy: bot rounds on sandbox (5×5, 5 min, 3 seeds) give about the same score per minute as TDM at ranks 1–20
  (75 / 81, 81 / 81, 109 / 101); at rank 31 CTF is higher (123 / 77) because top TDM bots hide in cover. Score feeds
  rewards as before, so the 12a simulator (mode-agnostic pace) needs no change.

## Bots (`S/bots/objective.ts`)

- `planCtf` picks a goal each think; the brain drives there and keeps shooting what it sees (`ctfOverrides`: urgent
  goals always win, others give way only to an enemy close by — novices get dragged into fights from farther).
- Everyone (rank 1): carry the enemy flag home (urgent), steal (a dash once near: 22–44 m by aggression), pick up a
  dropped enemy flag within 30 m, return the own flag lying within 15 m.
- Mode features (15a skill system, `BOT_FEATURE_MODE`: count — unlock list and sawtooth — only in ctf rounds):
  `ctfRecover` 3 (defenders and attackers within 45 m race to the own dropped flag; a carrier returns it first),
  `ctfDefend` 6 (defenders hold within 12 m of the base, fight only near it), `ctfIntercept` 10 (the enemy carrier is
  the top target; cut off between it and its base), `ctfEscort` 16 (the 2 nearest ride ahead of the own carrier, to
  the side, while the own flag is home), `ctfRoute` 20 (the carrier detours away from enemies on the way home).
- Roles (`assignCtfRoles`, per round): the most cautious 35 % of each team defend, the rest attack.
- Benchmark (rank 24, 8 rounds per row, one team with the feature, one without): all features 11 vs 9 captures and
  +12 % score; intercept 26 vs 18; route 7 vs 0; escort / recover / defend about even (kept for behaviour).

## On screen (`G/render/FlagsView.ts`, `G/render/Overhead.ts`, `S/hud/ctf.ts`)

- Flags and base pads: three InstancedMeshes of 2 instances (cloth tinted by team, pole, pad); a carried flag rides
  on the carrier's interpolated pose; a dropped one leans and pulses.
- Carriers and dropped flags get a team-colored flag marker in the through-walls name layer (an atlas slot, no new
  draw call), for everyone.
- HUD: flag status under the score («на базі» / «везе X» / «лежить · 23 с», own flag blinks when not home), arrows at
  the screen edge toward flags off screen, «до N захоплень» in the goal line. Feed: «X вкрав / підхопив / захопив /
  повернув … прапор», «… прапор повернувся на базу». Callouts «Наш прапор вкрадено!», «Прапор захоплено!». Sounds
  `flag_take` / `flag_alarm` / `flag_drop` / `flag_return` / `flag_capture` (`S/audio/sounds.ts`).
- Tests: `test/ctf.test.ts` (rules, pool, rounds, snapshot, maps / settings, editor checks, bots), `test/ctf-hud.test.ts`,
  `apps/admin/test/map-edit.test.ts` (flag bases).

# Control points (stage 16b)

## Mode, map, settings

- `cp` in `MODE_IDS`; limit `pointLimit` (team score, default 800, 1..9999) or time; `MODE_NAMES` «Контроль точок»
  («КТ»). A map supports it with 3+ `point` mode objects (`docs/maps.md`); `GridMap.controlPoints` = centers in meters,
  radius, sorted by letter. Dev: `?offline&mode=cp`.

## Rules (`S/sim/points.ts`, pure, deterministic)

- `world.points` (`PointSystem`, on in a cp round via `enablePoints(world, nav)`): per point owner (-1 / 0 / 1), signed
  progress (+1 fully blue, -1 fully red), tanks of each team inside (2D radius, 3 m in height), `attacked`.
- Tanks of one team in a circle push the progress toward their end: `1 / cp.captureMs` per ms (8 s for a neutral point
  with one tank), `× (1 + (n − 1) · extraCapperSpeed)` counting at most `maxCappers` (3 → ×2). An enemy point loses its
  owner when the progress crosses 0 (`PointNeutralize`), the pushing team takes it at its end (`PointCapture`); events:
  `tankId -1`, `value = index | team << POINT_TEAM_SHIFT` (team = who did it).
- Both teams inside: frozen. Nobody inside: unchanged (an own point half drained stays own and keeps paying).
- Every `scoreIntervalMs` (1 s) each held point pays `holdScore` (1) to its owner's team score (`points.paid`, Match
  adds it). The round ends at `pointLimit` or time; more score wins, equal = draw.
- `attacked`: an enemy of the owner within `radius + attackMargin` (8 m).
- Snapshot: a point block after the flags (2 bytes per point: owner, attacked, who is inside, progress as i8);
  `PROTOCOL_VERSION` 26. The mirror writes `world.points` (positions from the map).

## Respawn near points (`S/sim/spawn.ts`)

- Timer: `respawnDelay(world)` = `respawnMs` + `cp.respawnExtraMs` (1.5 s) in cp rounds.
- `TankState.spawnChoice`: `SPAWN_AUTO` (-1, default), `SPAWN_BASE` (-2) or a point index. At the respawn
  (`pickRespawn`): a valid pick (own, not attacked, has spots) is used; else the own free point nearest to where the
  tank died by driving distance (nav distance fields per point, built once per round); none → the spawn zone. The pick
  holds for one respawn. Bots use the default.
- Spots: rings around the circle out to `spawnRing` (6 m), room for a big hull, the point's height, outside every
  circle, a short drive from the point; then the 10a choice (free, unseen, one of the 3 farthest from enemies).
- Client: `NetMsg.SpawnChoice` `{ point }` (`Match.spawnChoice` validates the shape; the sim checks at the respawn).
  While dead the picker (`G/ui/SpawnPicker.ts`, model `S/hud/spawnpick.ts`) shows the map thumbnail with the base and
  the own points (attacked = grey), the default picked; click or Q / E (`SPAWN_PICK_KEYS`, reserved, no scheme uses
  them). It adds no delay.

## Points (`S/mode/cp.ts`, config `cp`, admin «Rules»)

- An enemy point taken all the way pays `capturePool` (20): `neutralizeShare` (30 %) at the neutralization, the rest at
  the capture (a neutral point pays only that rest), split among the team's tanks by time in the circle pushing it
  since the team last took that point. A kill in (or from) the circle of an own point: `defenseBonus` (5) on top.
  Holding pays the team, not players.
- `MatchResult.cp` = captures / neutralizes by team; participants `pointCaptures` / `pointNeutralizes` (admin DB
  migration 0015, match page «Cap / neut»).
- Economy (sandbox 5×5, 5 min, 3 seeds, score per player-minute, cp / tdm): rank 1 77 / 82, rank 10 101 / 81, rank 24
  ~130 / 80, rank 31 ~135 / 78. The cp bonuses are only 6–9 of that: bots fight around the points while top TDM bots
  hide in cover (the same effect as in capture the flag). Rewards follow score as before; the 12a simulator is
  mode-agnostic.

## Bots (`S/bots/objective.ts` `planCp`)

- Everyone (rank 1): stay in a circle that is not ours yet (or that the enemy contests); else drive to the nearest
  point that is not ours (novices: a little at random per tank, changing every ~20 s). Point goals turn urgent within
  10 m of the circle; on the way only an enemy within 5–8 m stops the drive. A bot sticks to its point unless another
  is 20 m "nearer". Topping up an own point is never a goal.
- Mode features (15a skill, only in cp rounds): `cpValue` 4 (neutral / weakly held points first), `cpRetake` 8 (back
  to an own point with an enemy inside, within 60 m), `cpDefend` 12 (defenders guard the own point at risk — only while
  the team leads on points), `cpSpread` 16 (an empty point gets no more tanks than speed up its capture), `cpCover` 22
  (a spot in the circle with cover next to it, not on an ally).
- Roles: the most cautious quarter of each team defends (`CP_DEFEND_SHARE`), the rest attack.
- Benchmark (rank 24, team with the feature vs without, sides alternate): all five 10 / 16 wins, +7 % team score;
  `cpRetake` 8 / 12 (+15 %); value / spread / defend / cover about even (kept for behaviour). Rounds of 5 min have 5–29
  captures + neutralizations.

## On screen

- Points reuse the `FlagsView` instanced meshes (no new draw calls): a pad scaled to the circle in the owner's color
  (neutral grey), a smaller pad growing with the leading team's color while it is being taken, a flag in the owner's
  color; the letter is an `Overhead` atlas glyph (through walls, owner's color).
- HUD: point panel under the score (letter + progress bar; from 6 points letters in a progress ring), «до N очок» in the
  goal line, edge arrows toward points being taken. Feed: «Сині захопили точку B», «Точку C нейтралізовано»;
  callouts «Точку A захоплено!» / «Точку A втрачено!»; sounds `point_capture` / `point_neutral` / `point_lost`.
- Tests: `test/cp.test.ts` (rules, rounds, pool, respawn, maps / checks, bots), `test/cp-hud.test.ts`,
  `apps/admin/test/map-edit.test.ts` (points).
