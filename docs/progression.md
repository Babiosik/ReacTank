# Progression, ranks, modifications, paints

Back to [README](../README.md).

## Progression: XP, ranks, crystals, unlocks (stage 9a)

- **Data** (`GameConfig.progression`, admin Balance → **Economy** tab; Zod in `S/config/schema.ts`, defaults in
  `S/config/progression.ts`): per round `XP = (score × xpPerScore + win / draw bonus) × participation`,
  `crystals = (base + score × crystalsPerScore + win / draw bonus) × participation`; participation = share of the round
  the player was in it; a score below `minScore` (AFK) pays nothing. Ranks: an XP threshold, an icon id and a
  grade each (thresholds must grow, the first is 0) — 32 since stage 10a, see «Ranks and unlock order». Every turret
  / hull has `rankRequired` (1-based) and `price`; rank 1 + price 0 = the starter kit (Котигорошко + Характерник
  since 10a, the schema requires one of each). Balance
  versions saved before 9a get all of this from the built-in config (`fillConfigDefaults`).
- **Rules** (pure, `S/progression`): `rankForXp` / `rankProgress`, `roundRewards`, `ownsItem` (bought, or free at the
  reached rank), `canBuy` (unknown / owned / rank / crystals), `ownedLoadout`. Icons are SVG path data
  (`progression/icons.ts`): inline `<svg>` in the lobby / admin / kill feed, drawn with `Path2D` into the name atlas.
- **Authoritative**: the admin DB has `users.xp` / `users.crystals`, `owned_items` (unique per user + item) and the
  `transactions` journal (round / rank / buy / upgrade / grant / reset, balances after). Purchases: game → server `POST
  /api/account/buy` → admin `/api/game/buy` (active balance version's rank / price); one SQL transaction under a
  process-wide economy lock + `crystals >= price` conditional update, so racing purchases never go negative or buy
  twice. Round rewards: the server computes them, sends `Reward` to each signed-in player at once and posts them with
  the MatchRecord (`rewards`); the admin credits them in the same transaction as the match row, so a retried post
  (same key) pays once. If the admin stays down past the reporter's retries, that round's reward is lost (logged).
- **In battle** only owned items: `Match` checks the account's progress on join and on every loadout message (a forged
  message for a locked turret is ignored); guests get the starter kit; the loadout changes only in the garage. Offline: the
  account's purchases (or the starter kit), never any reward. The account garage keeps only owned items.
- **UI**: lobby header — rank icon + name, bar to the next rank, crystals; garage — Turrets / Hulls tabs, cards
  (🔒 rank X / 💎 price / bought / equipped), hover compares stats with the equipped item, click on a locked card
  tries it on in the preview; buying only in the lobby (mid-battle garage just picks). Results screen — earned XP /
  crystals, the rank bar sliding, a new-rank banner and the «Нове звання!» window (stage 12a). Rank icons in Tab / results, over tanks and in the kill feed.
- **Admin**: Economy tab (rewards, rank ladder editor, unlock timeline with estimated hours); player page — rank,
  balance, purchases, journal; admin-only give / take crystals (never below 0) and reset progress.
- Existing accounts start from zero (owner's choice).

## First win of the day

- The first WON round of a calendar day pays `progression.firstWinMultiplier` × XP and crystals (default ×2, 1 = off);
  the day starts at midnight in `progression.dayTimeZone` (IANA, default `Europe/Kyiv`, DST handled). Both are
  edited on the Economy tab. Draws, losses and rounds that pay nothing (AFK / low participation) neither get nor
  use it. Accounts only.
- Pure rules in `S/progression/firstwin.ts` (`dayStart` / `nextDayStart` via `Intl`, `firstWinAvailable`,
  `firstWinStatus`, `accountWon`, `withFirstWin`).
- **Authoritative = admin**: `creditRewards` (inside `recordMatch`'s transaction, idempotent by the round key) takes
  the bonus with one conditional UPDATE of `users.last_win_bonus_at` (`IS NULL OR < dayStart(endedAt)`), so two
  rounds credited at once give one bonus; the day is the round's `endedAt`, so a late retry still counts for its day.
  The journal ref gets ` first-win`. The record keeps the base rewards.
- The battle server predicts the same rule from `progress.lastWinBonusAt` for the results screen
  (`RewardMessage.firstWin`, «×2 перша перемога дня»); the lobby shows «Бонус дня доступний» / «Наступний бонус через
  5 год 12 хв». Admin player page: last bonus time and its day.

## Ranks and unlock order (stage 10a)

- **32 ranks** (`DEFAULT_PROGRESSION.ranks`, 1-based in code; the owner's table numbers them 0–31): Новобранець,
  Джура I–III, Козак I–III, Чотовий I–III, Бунчужний I–III, Хорунжий I–III, Сотник I–III, Осавул I–III,
  Полковник I–III, Писар, Суддя, Обозний, Кошовий I–III, Гетьман. No «генеральні» ranks.
- **Insignia** (`S/progression/icons.ts`): `icon` = base picture (`empty` strap, `stripe` лички, `chevron`,
  `chevron_star`, `small_star`, `flag`, `big_star`, `sabres`, `pernach`, `quill`, `scales`, `cannon`, `bunchuk`,
  `bulava`) + `grade` 1–3 = number of marks (0 = unique rank, no numeral). One template per base; SVG path data for
  the UI, the same paths into the name atlas.
- **XP curve** (owner's ladder, stage 12a): ~x^2.35, Джура I at 200 XP (1 round), rank 12 at 44 000 XP (~16 h),
  Гетьман at 500 000 XP (~177 h at ~2 800 XP / h). Editable in the admin (Economy → ranks: name, XP, reward, icon, grade).
- **Unlocks** (built-in since stage 12a, `S/config/index.ts` + `S/config/paints.ts`; rank = 1-based / owner's number
  in brackets; hours = the simulator's typical player):

  | Rank | ~Hours | Opens (price) | Reward 💎 |
  |---|---|---|---|
  | 1 (0) Новобранець | 0 | Котигорошко + Характерник, Степ (free) | — |
  | 2 (1) Джура I | 0.1 | Блуд 100, Дике поле 60 | 25 |
  | 3 (2) Джура II | 0.2 | Вовкулака 150, Чорнозем 100 | 45 |
  | 4 (3) Джура III | 0.7 | Дідьки 200, Полісся 150 | 70 |
  | 5 (4) Козак I | 1.5 | Мавка 250, Чумак 250, Полонина 200 | 95 |
  | 6 (5) Козак II | 2.4 | Перун 300, Калина 250 | 125 |
  | 7 (6) Козак III | 3.9 | Велет 380, Очерет 300 | 155 |
  | 8 (7) Чотовий I | 5.3 | Карачун 450, Карпати 375; M1: Котигорошко, Характерник | 190 |
  | 9 (8) Чотовий II | 7.5 | Перелесник 500, Ковила 450; M1: Блуд, Вовкулака | 230 |
  | 10 (9) Чотовий III | 9.5 | Змій 550, Отаман 550; M1: Дідьки, Мавка | 270 |
  | 11 (10) Бунчужний I | 12 | Тур 620, Козацька ніч 625; M1: Чумак, Перун | 310 |
  | 12 (11) Бунчужний II | 16 | Вій 650, Черемош 750; M1: Велет, Карачун | 355 |
  | 13–14 | 19–23 | M1: Перелесник, Змій, Отаман, Тур, Вій; M2 starts (Котигорошко / Характерник); Вишиванка | 400–445 |
  | 15–19 | 27–49 | M2 (… Тур / Вій last at 19), M3 from 18; Буревій, Соняшник, Таврія | 495–705 |
  | 20–25 | 56–97 | M3 (Тур / Отаман 24, Вій 25); Дніпро, Говерла, Мавчин ліс, Грім, Чумацький шлях, Купала | 760–1065 |
  | 26–32 | 107–177 | nothing new; Гетьман = 1540 | 1125–1540 |

  Перелесник opens late on purpose: the fastest hull at the start would break the game for newcomers (stage 10b).
  M1 costs 380–730, M2 1000–1490, M3 2250–3230 crystals (later items cost more); paints 0–4500. Everything together
  costs ~99 000 crystals. Bot gear (rank around the battle creator's) uses the same table.
- **Existing data** (admin data migration `0002_ranks_10a`, with a backup): every stored balance version gets the
  32 ranks and the new unlock ranks / prices (stats kept); XP is kept and the rank is recomputed from it; accounts
  keep the light hull (it used to be free) as an owned item. Stage 10b (`0003_hulls_10b`, with a backup): hull ids
  renamed (light / medium / heavy → Вовкулака / Характерник / Велет) in every version, match history, garages, owned
  items and modification levels; the four new hulls added to every version; unlock ranks / prices of all 15 items
  follow the built-in schedule (`builtInUnlocks`).

## Economy (stage 12a)

- **Goals** (pinned by `packages/shared/test/economy.test.ts` on the built-in config): Гетьман in 150–200 h of play;
  everything (turrets, hulls, paints, M1–M3) opens by rank 25 (items 1–12, M1 8–14, M2 13–19, M3 18–25, paints 1–25);
  buying everything is possible only after the hetman, at ~185 h, so players have to choose; crystals by source
  ~70% rounds (incl. the first win of the day), ~20% rank rewards, ~10% supply drops (stage 12b).
- **Simulator** (`S/progression/economy.ts`, pure): `simulateEconomy(config, player, maxHours)` plays expected-value
  rounds and reports per hour: XP, rank, crystals by source, price of what is open; plus hours per rank, total cost,
  the rank where everything is open, the buy-all hour. `TYPICAL_PLAYER`: 15 score / min, 6 min rounds, 50% won,
  1.5 h a day (one first-win bonus), picks up 30% of a battle's drops (`boxPickupShare`; box income =
  `dropCrystalsPerHour(config)` × that share). The score rate is an assumption: the match history held only short
  test rounds (~130 score per round against bots). `playerPace` turns an account's real earnings into a forecast.
- **Fitted values**: `xpPerScore` 2.5, `winXp` 75, `drawXp` 30 (×2.5); crystals per round 5 + 0.2 × score + 22 for a win;
  item / modification / paint prices ×2.5 of stage 10a; rank rewards ≈ 8.5 × rank^1.5 (25 … 1540, sum 20 470).
  Result: Гетьман ~177 h, everything open at ~97 h (rank 25), buy-all ~186 h, sources 69 / 21 / 10%.
- **Rank rewards**: each rank has `crystals` (Zod int ≥ 0; older stored ladders take the built-in reward of the same
  rank number, `fillConfigDefaults`). Paid by the admin in the same transaction as the round XP (`creditRewards` →
  `settleRankRewards`): every rank above `users.rank_paid` up to the rank of the new XP, one `rank` journal line each
  (`rank:<n>`), compare-and-set on `rank_paid` = idempotent; several promotions in one round pay all; a ladder edit that
  lowers a rank takes nothing back; a progress reset sets `rank_paid` back to 1. Existing accounts: data migration
  `0006_rank_rewards_12a` (with a backup) pays the rewards of the ranks they hold once; XP stays, the rank follows it.
- **Game**: the server predicts the promotions (`rankUps`) in `RewardMessage.rankUps` (totals include them,
  `PROTOCOL_VERSION` 19); the results screen opens a separate «Нове звання!» window — insignia, name, reward,
  «До гаража» (opens the mid-battle garage) and «Закрити».
- **Admin**: Economy page (`/economy`) = the shared balance draft with a Simulator tab (player parameters, goal checks,
  rank and crystals / open-price charts, draft vs active, rank and hour tables) and the Economy tab («Apply built-in
  economy» copies rates, rank rewards, unlock ranks and prices from the code into the draft, keeping the ladder and
  stats). Player page: real XP / crystals per hour of play (since the last reset) and the forecast of the next rank
  and the hetman at that pace.

## Supply drops (stage 12b)

- **Data** (`GameConfig.drops`, Zod `DropsSchema`, built-in `S/config/drops.ts`, older versions get it via
  `fillConfigDefaults`; type ids fixed — the snapshot sends the key index): `enabled`, `intervalMs` (regular drops,
  ±50%), `eventIntervalMs` (event drops, ±50%, one at a time), `maxActive`, `clearance`; per type `content`
  (`{crystals, buff?, heal?}`, see «Buff drops»), `event`, `weight`, `announceMs` (ground marker before the fall),
  `announce` (banner + feed row), `fallMs`, `lifeMs`, `size`, `color`, `glow`, `symbol` (emblem). Built-in:
  «Кристал» (1, weight 8 of 12 on the regular timer = every ~25 s, 5 s fall, 45 s on the ground), 4 buff types
  (weight 1 each) and «Скарб» (100, event every 2.5 h of battle, 10 s warning, 12 s fall). Tuned with the simulator:
  boxes ≈ 10% of a typical player's crystals. New ids only append (a stored 12b list gets them in `fillConfigDefaults`,
  and one still on the 12b built-in timing takes the new `intervalMs` / `maxActive` / crystal weight).
- **Sim** (`S/sim/drops.ts`, world.rng only): Warn → Fall → Ground → picked / expired. Landing spots per map
  (`buildDropSpots`): nav cells with `clearance` room, reachable from **both** spawn zones (`reachableCells`, the
  A* moves), not in or next to a zone cell; at drop time a spot near a live tank or another box is skipped. Pickup:
  the first live, non-static tank in world order whose circle touches a landed box (two at once — one gets it). Bots
  don't look for boxes (no brain change). Only `Match` turns drops on (`MatchOptions.drops`, the game server);
  offline has none; the round end clears them.
- **Crystals**: `StatsHook.pickup` → `Match` credits signed-in accounts only (`ParticipantStats.boxCrystals`;
  guests / bots: 0, the box just goes). `roundRewards` → `AccountReward.boxCrystals`: paid even below `minScore`,
  never multiplied by the first win, and a box-only stint neither takes nor uses the daily bonus. The admin credits
  them in the same transaction as the round (`creditRewards`, journal reason `box`, ref = round key → idempotent).
  `RewardMessage.boxCrystals` shows them on the results screen.
- **Stats**: `ParticipantStats.boxes` / `boxCrystals` (`match_players.boxes` / `box_crystals`), `MatchResult.drops`
  by type `{picked, bots, expired}` (`matches.drops`); `summarizeDrops` (`S/mode/aggregate.ts`) → admin Stats
  «Supply drops»: humans vs bots per type, drop crystals per account hour.
- **Show** (`G/render/DropsView.ts`): four InstancedMeshes for the whole pool (crate, parachute, ground ring, light
  pillar) — fixed draw calls, hidden when empty; plain vertex colors (+ UVs; the map atlas is world-projected and
  would slide over a falling box). Parachute detaches on landing; glow (pillar, brighter crate) off on low.
  Sounds `drop_land` / `drop_pickup` / `drop_announce`; «Скоро впаде скарб!» callout + feed row; «X підібрав скарб
  (+100)» in the feed (announced types only, `S/hud/drops.ts`); a 1-crystal box = sound + «+1» over the own tank.

## Buff drops (stage 12c)

- **Data**: drop `content.buff = {stat: 'damage' | 'armor' | 'speed', multiplier, durationMs}` or `content.heal =
  {fraction}`; a new buff on an existing stat is a config entry, a new stat extends `BuffStatSchema` + its use in
  the sim. Built-in (regular timer, weight 1 each → some buff every ~50 s, each type every ~3 min; 30 s on the ground,
  no announcement): «Сила» damage ×1.5, «Броня» incoming ×0.5, «Швидкість» ×1.35 (all 15 s), «Аптечка» +50% max HP.
- **Sim** (`S/sim/buffs.ts`): `TankState.buffMs / buffMul / buffType` — one slot per stat (`BUFF_STATS` order =
  wire order), no allocation. The same stat again restarts the timer with the new multiplier (never stacks);
  different stats run together. Applied on top of the resolved mod tables where used: damage — outgoing damage,
  burn and healing (`applyOnHit`, the shooter looked up by id); armor — any incoming damage incl. burn
  (`damageTank`), not pushes; speed — max / reverse speed, acceleration, turn rate / accel (`updateHull`, not
  brakes). Death, respawn and the round end clear them. Medkit: +fraction × max HP capped, statuses and buffs stay;
  a tank at full HP can't take it (the box stays for the next one). `DropPickup.value` = HP restored for a medkit.
- **Net** (PROTOCOL 21): per tank 3 × (u8 drop type + 1, u16 ms) — the client takes multipliers from the config; the
  own tank also gets the exact speed buff (ms, multiplier) so prediction replays it like the server.
- **Stats**: `ParticipantStats.buffs` (by drop type id; `match_players.buffs` JSON); admin Stats «Supply drops» lists
  every type (humans vs bots, picked per battle hour, expired).
- **Show**: emblem plates on the box sides / top (star, shield, chevrons, cross; one InstancedMesh per symbol, drawn
  only while such a box is on the map); a buffed tank pulses in the buff colour through its emissive tint (everyone
  sees it, no extra draw calls); HUD icons over the HP bar with seconds and a draining bar (`S/hud/buffs.ts`);
  sounds `buff_pickup` / `heal` (by box content) and `buff_end` (own buff ran out); «+N HP» over the own tank.

## Modifications M0–M3 and bot gear (stage 9b)

- **Data**: every turret / hull has `mods` (0–3 levels, `S/config/schema.ts`). A level = `{ rankRequired, price, set }`,
  where `set` holds NEW ABSOLUTE values of the moddable fields (`WEAPON_MOD_FIELDS` / `HULL_MOD_FIELDS`: reload,
  turn rate, range, speeds, impulse, mass, energy…, and `onHit` as a whole list). Levels stack (M2 = base + M1.set +
  M2.set); M0 = the base item. The schema checks unlock order (rank never below the item / previous level) and runs
  every resolved level through the item schema. Built-in values come from `buildMods` (`S/config/mods.ts`): unlock
  ranks / prices from the 10a schedule (see «Ranks and unlock order»), key stats +8–12% per level (damage,
  reload, HP, speed…), so M3 ≈ +30%, not a "kills everything". Old balance versions get the built-in mods and
  `progression.botGear` (`fillConfigDefaults` / schema default).
- **Resolved table** (`resolveConfig`, memoised per config object): `res.weapons[id][0..3]`, `res.hulls[id][0..3]`
  (UI key `perun@2`). `World.res` is built in `createWorld` / `applyConfig` (hot reload = new table); tanks keep
  `hullLevel` / `weaponLevel`, shells their `weaponLevel`; the sim reads `tankWeapon` / `tankHull` / `projectileWeapon`
  (`S/sim/gear.ts`, plain indexing, zero allocations). The predictor runs the same code on the same table.
- **Wire** (`PROTOCOL_VERSION` 11): one levels byte per tank in the snapshot (hull M | weapon M << 2), levels in
  Welcome tanks, scoreboard rows and `MatchResult` loadout segments (`hullLevel` / `weaponLevel`, optional in
  `MatchRecord` = M0 for older rounds; a level change starts a new segment).
- **Buying** (`S/progression`): `PlayerProgress.mods` ('weapon:perun' → level), `ownedModLevel`, `nextMod`,
  `modState`, `canUpgrade` (unknown / unowned / max / order / rank / crystals; strictly the next level). Admin:
  table `item_mods` (unique per user + item; free starter items can be upgraded too), `upgradeItem` under the same
  lock + transaction as purchases (conditional `level = old` update), journal reason `upgrade` (`weapon:perun@2`),
  reset clears it. Game → server `POST /api/account/upgrade` → admin `/api/game/upgrade`. `Match` gives a player the
  levels they own; a purchase applies on the next respawn.
- **Bots** (`S/progression/botgear.ts` + `botnames.ts`, `progression.botGear`, Economy tab): bots look like players.
  `MatchSettings.creatorRank` = the creator's rank, fixed when the battle is created (server: from the creator's
  game token in `BattleRoom.onCreate`, guest = 1, a client value is overwritten; offline: the local account). Each
  seat's bot (`BotIdentity`: nickname, rank = creator ± `rankSpread`, paint open at it) is rolled from `world.rng` in
  the first round and carried by `nextRound` for the whole battle; the creator leaving changes nothing. Every round
  `rollBotSeats` re-rolls its gear: hull / turret open at its rank (newer more likely), the highest M open at it, one
  lower with `modDropChance`. A human leaving gives the seat back to its bot (paint at once, gear on respawn).
  Nicknames: patterns over the parts in `S/config/botNames.ts` (Latin, ≤ `MAX_PLAYER_NAME`, unique in the battle; a bot
  whose name a joining human has is renamed). The game shows name + insignia only; `MatchResult` / admin keep `bot`.
  Pre-change configs (`rankFactor` / `rankBonus` / `spread` / `modSlack`, bot profile `rank`) are migrated in
  `fillConfigDefaults`. `PROTOCOL_VERSION` 18.
- **UI**: garage card / title badge `М2` (bronze / silver / gold), "М1 → М2" stat comparison and the button
  «Покращити до Мx за 💎 N» (lobby only, locked by rank); Tab / results show «Перун М2»; turrets at M1+ get 1–3
  stripes in the level color on the back (merged into the turret geometry, no extra draw calls). Admin: mods table
  in the Turrets / Hulls panels, TTK matrix with M0–M3 pickers for turrets and hulls (+ % vs M0), unlock timeline
  with mods, player page lists modifications.

## Paints (stage 9c)

- **Data** (`GameConfig.paints`, `PaintConfigSchema`, built-ins in `S/config/paints.ts`): 12 paints on nature /
  folklore themes (Степ, Чорнозем, Полісся, Калина, Карпати, Козацька ніч, Вишиванка, Соняшник, Дніпро, Мавчин ліс,
  Чумацький шлях, Купала): `primary` / `secondary` / `accent` (0xRRGGBB), `pattern` (`none | camo | digital | stripes |
  vyshyvanka | waves | zigzag | steppe… | carpathians… | tiger…`), `patternScale` (tiles per meter), `rankRequired`,
  `price`. Ids are fixed; one paint must be free at rank 1 (`steppe`, everyone's default). Older balance versions get
  the built-ins (`fillConfigDefaults`).
- **Stage 11**: +9 paints on the Stable Diffusion patterns (Дике поле, Полонина, Очерет, Ковила, Черемош, Буревій,
  Таврія, Говерла, Грім; ranks 2–25), 21 in total. Versions stored with the 12 old ones get the new ones appended by
  `fillConfigDefaults` (edits kept). Patterns `steppe`, `carpathians`, `vyshyvanka` and the new `_2`… / `tiger…` ones
  read 3-colour masks from `S/paint/sdMasks.ts` (generated, see [textures.md](textures.md)); the procedural rule
  stays as the fallback. **Stage 12**: Калина (`kalyna`: red berry clusters on dark leaves), Козацька ніч (`night`:
  stars on navy, `luma` mask), Соняшник (`sunflower`: black-yellow circles) got SD patterns instead of `none`;
  stored versions still on `none` migrate (`migratePaintPatterns12`, admin data migration `0004`, edited colors
  kept). Built-ins Степ / Карпати switched to the `steppe` / `carpathians` patterns (published admin
  versions keep their stored values).
- **Cosmetics only**: nothing in the sim reads paints. `Match` keeps them by tank id next to the world; bot paints use
  a separate cosmetic rng (`paintRng`), never `world.rng`, so a paint can't shift the simulation (tested: different
  paints / recolored config = identical world).
- **Owning**: `ItemKind` `'paint'`, `PlayerProgress.paints` (optional for old progress), `ownsItem` / `canBuy` /
  `itemState` as for hulls; `defaultPaint` / `ownedPaint`. Admin `owned_items.kind = 'paint'` (text column, no
  migration), `buyItem` under the economy lock, journal `paint:<id>`, reset takes paints back. The account's `garage`
  stores `paintId` (`/api/game/me` drops a paint the player doesn't own).
- **Wire** (`PROTOCOL_VERSION` 12): `JoinOptions.paintId` (server falls back to the account garage), optional
  `paintId` in the Loadout message (applied at once), `paintId` in Welcome tanks and scoreboard rows; never in
  snapshots. Guests get the default paint, unrestricted (offline sandbox) players any known paint.
- **Bots**: `rollBotPaint` — any paint open at the bot's rank, kept for the whole battle (see «Modifications» → Bots).
- **Render**: hull / turret meshes bind the `'tank'` material key. Vertex colors come from the paint (`tankPalette`:
  primary on the hull top / turret, secondary on the lower hull) — that's the whole look on **low** (no textures).
  On **medium+** the material gets a shader patch (`G/render/paintShader.ts`): painted vertices (`paintShade` attribute,
  0 = tracks / barrel / marks) take the pattern from one 800 px RGBA atlas (`buildPatternAtlas`, R / G / B = weight of
  the three colors, generated in `S/paint/patterns.ts`; 5 × 5 cells of the 128 px tile + a 16 px wrapped border,
  mipmaps, trilinear, anisotropy 4). Mapping: box projection of the model position (hulls are already scaled to their
  config, so density = `patternScale` tiles per meter on every part), the plane picked per fragment from the
  interpolated normal (per vertex it smeared smooth parts), one `textureGrad` fetch with the unwrapped UV gradients
  clamped to mip ≤ 3 (no seam at the tile wrap, no bleeding). Under a pattern the stage 11 panel detail keeps 40 % of
  its contrast (`PAINT_DETAIL`). Colors / tile are
  uniforms of the tank's own material; one program for all paints (`customProgramCacheKey`), so a paint change never
  compiles a shader; CSM's hook is chained. `TextureStore.paintAtlas()` exists only on medium+ and is released when
  going down to low. Teams stay readable by a band in the team color (blue / red) around the turret, merged into the
  turret geometry: no new draw calls.
- **UI**: garage tab «Фарби» (swatches, pattern name, try-on preview on the selected tank, buy / pick); in battle
  the paint applies at once. Admin: balance tab **Paints** (color pickers, pattern, scale, rank, price, live tile
  preview).
