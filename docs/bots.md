# Bots (`packages/shared/src/bots`)

Capture the flag goals, mode features and roles (stage 16a): `docs/modes.md` «Bots». Control points (16b): `docs/modes.md`
«Control points · Bots».

Back to [README](../README.md).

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
- **Targets:** nearest visible enemy, sticky; with the targeting feature, enemies in reach are weighted toward low
  HP and toward ones allies are near (focus fire).
- **Line of sight** (`sightMask`, `canSee`): 3D rays from the muzzle to 5 points inside the target's hit box
  (center, halfway to the front/back/sides). Visible = the center, or 3 of the other 4: the nose of a hull poking
  out of cover is not enough. (The old check stopped the ray a hull radius short of the center, so a tank parked
  right behind a corner counted as visible: that is why bots shot players who still thought they were in cover.)
  Sight is judged at `thinkHz` and re-checked on the tick the trigger is pulled.
- **Reaction:** `reactionMs` runs on every new sighting: a new target, or the same one coming back into view
  after > 250 ms out of sight (before, only switching targets restarted it, so a player re-emerging from cover got
  shot at once). Pre-fire (the `charge` feature, rank 29): for 1.5 s after losing sight the bot fires at the spot
  where the target vanished; before it a bot never fires at a target it can't see. Networking does not make bots early: the
  server has a player *behind* their own predicted view (inputs reach it RTT/2 later), never ahead.
- **Navigation:** A* on a nav grid (each wall cell split 3×3), 8 directions, no corner cutting; every nav cell
  stores its distance to the nearest wall, so one grid serves every hull radius. Paths are string-pulled
  (skip points with a clear straight drive), recomputed on a timer or when the goal moves, and all buffers are
  preallocated (zero allocations per tick). Stuck detection: barely moved for 1.2 s → back up, replan; stuck again
  at the same spot (4 m, 15 s) → 5 s of careful driving (no corner cutting), 4 times → a new goal. Never stuck for good.
- **Aiming is derived from weapon data, never from turret ids:** projectile → intercept by `projectileSpeed`;
  charged hitscan → where the target will be when `chargeMs` ends (keeps tracking during the charge, and only
  commits if the target's sideways drift is small); cone/beam → keep the target inside `coneAngle` and `range`,
  with energy hysteresis so it never runs into overheating. No shot if a wall or an ally is in the line of fire
  (except a heal weapon aimed at that ally). Preferred distance comes from `range`, `fire`, `aoeRadius` and
  the profile's aggression, so a new turret needs no bot code.
- **Skill comes from the bot's rank (stage 15a, `skill.ts`):** there is no difficulty setting. `config.botSkill`
  (admin **Bots** page) holds, for each continuous parameter, a rank 1 (novice) and a top rank (expert) value —
  reaction, aim error (both shrink geometrically), turret speed (× the weapon's rate), sight range, memory of a lost
  target, decisions per second, corner cutting — and the rank each behavior **feature** opens at:

  | Rank | Feature | What it switches on |
  |---|---|---|
  | 1 | base | wanders, notices, shoots where the target is now, charges straight at it, gets unstuck |
  | 4 | tracking | keeps a lost target for `memoryMs`, chases its last spot, pre-aims there |
  | 8 | distance | fights at the distance its weapon likes, circles, backs off |
  | 11 | ramming | pushes a target off a ledge / into the void: shoots from the far side with a push weapon, or rams with a heavy hull |
  | 13 | retreat | retreats below the HP set by aggression |
  | 15 | buffs | picks up buff boxes / medkits nearby (medkit first at low HP), never hunts crystals |
  | 17 | lead | leads moving targets, waits for the hull to stop swaying (`swayToFire`) |
  | 19 | support | heal weapons heal allies and answer «heal me» (before: they just fight) |
  | 21 | targeting | finishes weak enemies in reach, focus fire |
  | 23 | grouping | keeps near allies, but a blast radius apart |
  | 25 | dodge | sidesteps slow shells coming at it |
  | 27 | cover | hides behind walls / houses / ledges while reloading, peeks out to shoot |
  | 29 | charge | charges a shot only when it will land (Вій), pre-fires corners; with cover: charges in cover, comes out at the end |
  | 31 | flank | takes high ground (plateaus via ramps); flankers come in from the side |

  **Sawtooth:** parameter progress rises linearly with the rank, and every unlock takes back `resetFraction` of what was
  gained since the previous one (`skillProgress`, scaled so the top rank is 100 %): a new feature replaces part
  of the raw skill, the trend never stops rising. `resolveBotSkill(config, rank, aggression)` → the per-bot
  `BotProfile` the brain reads (`hasFeature`). `Match` gives every bot the profile of its own rank (the creator's
  ±2); `MatchSettings.botSkillRank` overrides it for all bots (admin dev switch: test drive `?…&botRank=N`, the
  server keeps it only for an admin's battle).
- **Tactics (stage 15b, `tactics.ts`):** the features from ramming on. `applyTactics` runs in `think` before the
  state's own movement (one A* per decision at most) and may take the movement over; `b.tactic` names it (F3 text:
  `[ram]`, `[push]`, `[buff]`, `[group]`, `[cover]`, `[peek]`, `[flank]`, `[high]`, `[dodge]`). Spot searches use the
  nav grid's precomputed clearance (`navClear`), all buffers are preallocated.
  - *Ramming:* the target stands within 6 m of the void or a 3 m+ drop (`edgeNear`) → a weapon whose
    `impulse / target mass` ≥ 1.5 is fired from the far side (`push`); otherwise a hull with
    `mass ≥ target mass × (1.15 − 0.4 × aggression)` gets behind it and drives through it toward the edge (`ram`,
    no tank avoidance). Off the nav grid (ram, dodge) a ledge guard backs off before the void (`ledgeAhead`).
    Hull-to-hull pushes split 50/50 in the sim (mass only decides who rams), and a ram gives no kill credit — only hits do.
  - *Buffs:* buff / medkit boxes on the ground within 16 m (a medkit at < 50 % HP: 32 m, ranked first), skipped when
    a living enemy is closer to the box, when the bot already has that buff (> 3 s) or full HP for a medkit, or when the
    path is > 1.6 × the straight line. In a fight only boxes within 8 m (or when hurt); while retreating, only boxes
    not toward the threat. Crystal / treasure boxes are never sought.
  - *Grouping:* the leader is the nearest living ally with a lower id (the lowest id leads alone); a follower
    patrols around it, between the blast spacing (`max(6 m, 1.6 × the largest enemy aoeRadius)`) and 10–24 m
    (aggression), never on an ally's spot; orbit points next to an ally are skipped in a fight.
  - *Dodge:* an enemy shell slower than 120 m/s that will pass within the hull radius + 1.2 m in ≤ 1.2 s → 0.55 s of
    driving sideways (away from its line, toward walkable ground). Hitscan / fast shells can't be dodged.
  - *Cover:* 24 spots in rings of 4 / 8 m around the bot where the target can't see the hull (center and both ends),
    each with a peek spot 3.5 / 6 m to the side / forward where it sees the whole hull. Cycle: hide while reloading,
    drive out when `reloadMs ≤` the drive time, shoot, hide; short hops are driven in reverse. Used only when
    `reloadMs ≥ 2 ×` the drive time (in practice Вій), by every discrete gun below 50 % HP (then ≥ 0.7 s in cover),
    never by streams or by reckless bots (> 0.8) at good HP. Out at the peek spot without sight → a new cover.
  - *Вій from cover* (charge + cover): starts the charge in cover and leaves when the charge has the drive time left.
  - *Flank / high ground:* flankers (aggression > 0.6, about 40 % of a team) approach to a spot ~70° off the
    head-on line at the fighting distance (angle fixed at the start, so the spot moves only with the target); long
    weapons (reach ≥ 25, not streams) look every 3 s for ground ≥ 1.5 m above both tanks in reach and in sight of
    the target, and keep climbing (A* via ramps) even when the target drops out of sight. Unreachable → given up.
- **Novice (ranks 1–3):** wanders, notices late (1.5 s, 45 m), slow turret, sprays (30° aim drift; still hits now and
  then), no leading, never retreats or picks anything up, charges straight in, cuts corners and snags on them —
  then backs up and drives on (`test/botskill.test.ts`: every hull through a maze of U-turns).
- **Aggression is a trait, not a skill:** 0 (cautious) … 1 (reckless), rolled per bot from `world.rng`, one value per
  equal slice of 0..1 in each team (`rollTeamAggression`), kept in the bot identity for the whole battle. It sets the
  fighting distance (closer), memory / chase time (× 0.6 … 1.4), retreat HP (`retreatHp.cautious` … `reckless`) and how
  soon a retreat ends and how rarely it repeats. Weapon roles stay (an aggressive Mavka still heals from behind).
- **Difficulty benchmark** (`bench.ts`, `pnpm bench:bots`, admin Bots page «Calculate»): bots of rank N against
  reference bots of the middle rank (16) with mirrored gear, every battle map, both sides, N battles × 90 s; score
  50 = as strong as the reference (mean of kill share and damage share). Deterministic; ranks run in worker threads
  (≈ 20 s for 32 ranks × 24 battles). Tuning result (stage 15a): bot-vs-bot, the features taken from the old code are
  roughly neutral (the 3° auto-aim and mirrored gear dominate), so the best `resetFraction` is small: **0.3** (worst
  drop ≈ 1–1.5 = noise). Stage 15b: battles run with supply drops (like the server), the new features
  added ≈ +3 at the top (grouping, dodge, buffs help most; flank and cover are about neutral bot-vs-bot);
  `resetFraction` re-tuned to **0.2** (8 battles per map: worst drop 2.45, largest step 2.85 — noise level ≈ 2).
  Curve rank 1 → 32: ≈ 36 → 55, steep up to ~12, then a steady climb to ~25, flat after.
  `pnpm bench:bots --reset 0,0.2,0.3 --battles 8` compares values; `--svg` writes the chart (`docs/bot-skill-curve.svg`).
- **F3 overlay:** one `LineSegments` (one draw call): white path with goal cross, a diamond above each bot
  colored by state (grey patrol, yellow chase, red attack, blue retreat, green support), a line to its target,
  sight rays to the target's 5 box points (green clear / red blocked), a white starburst while the bot has just
  spotted it, plus a text list (seed, HP, state, target, how long it has seen it, reaction left, pre-fire).
  Hidden = not updated at all.
- **Auto-aim vs aim error:** the 3° horizontal auto-aim also catches some of the bots' aim error; that is why the
  novice aim error is large (30°, a mean drift of a few degrees).
- **Heights:** the nav grid stores ground height; A* never steps up a cliff (ramps only), clearance counts
  unclimbable ground as an obstacle, line of sight and line of fire are 3D (muzzle to box, over the terrain,
  within the weapon's auto-aim).
- **Avoidance:** while following a path a bot bends its route away from nearby tanks; in a head-on jam the
  higher id yields, so bots don't drive into each other.
- Bots fill the free seats of both teams and spawn in their team's zone (`1` / `2`). Hull and turret are picked from
  the seeded RNG by the bot's own rank (around the battle creator's); bots have player-like nicknames, see
  [progression.md](progression.md) «Modifications» → Bots.
- Measured in Node: 10 bots on the sandbox ≈ 0.085 ms per tick (sim + bots), 8 bots on the arena ≈ 0.04 ms.
  `pnpm --filter @tanks/server perf:bots <rank>` (10 bots, sandbox, drops on, `OFF=cover,flank` switches features
  off): stage 15b rank 32 ≈ 0.080 ms/tick with drops (0.081 before 15b), 0.077 without (0.065 before); rank 1 ≈ 0.038.
