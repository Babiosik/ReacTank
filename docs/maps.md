# Maps and terrain

Maps are data (stage 13a): JSON map files, the sim's grid (`S/map.ts`), terrain heights, spawn zones and spawn points.
Back to [README](../README.md). Editing and publishing maps: [admin.md](admin.md) «Maps».

- **Maps**: **sandbox** — 5v5 on the owner's sketch, 1 m cells: a plateau (Отаман's hull + half its turret) with 4
  ramps, two procedural houses, a water tower, thin corner walls, a cliff ring; **arena** — the old practice arena (2 vs 7 plus targets), dev
  shortcut only (`?offline&map=arena`). Both are built-ins: `S/maps/<id>.json` (offline mode, the admin's first seed,
  the server's maps until it pulled the published ones). Owner-made maps live in the admin DB (versions).

## Map file (`S/maps/format.ts`, Zod `MapDataSchema`, `format: 2`)

| Field | Meaning |
|---|---|
| `id`, `name`, `description` | id = lowercase slug, fixed; name shows in «Create battle» |
| `width`, `height`, `cellSize` | cells (8–256), meters per cell (thin walls: 1 m cells) |
| `battle`, `teamSize` | listed in «Create battle» (false = practice map); seats `[blue, red]` |
| `wallHeight` | plain walls rise this far above the ground they stand on |
| `cliffHeight` | cliffs (`^`) rise this far above their ground (default 8 m) |
| `openEdges` | «Без обмежувачів»: no cliff ring, out of bounds is the void (driving off = falling) |
| `killZ` | a tank below this height dies; `null` = lowest level − 6 m (`FALL_MARGIN`) |
| `levels[]` | `{ height, surface }`: meters, or `{ hull, turret }` = that hull's turret pivot + `turret` × its turret height, resolved from the active config when the map loads (hull changes never need map edits); `surface` = `grass` / `gravel` / `dirt` (ground texture) |
| `terrain[]` | row strings, level index per cell (`0`–`9`, `a`–`f`); under a wall / object = the ground it stands on |
| `walls[]` | cell kind: `#` wall, `^` cliff, `o` hole, `.` none (one cell thick) |
| `zones[]` | `1` blue spawn zone, `2` red, `.` none |
| `ramps[]` | `{ x, y, w, h, dir: N/E/S/W, from, to }`: a rectangle rising in `dir` from level `from` to level `to` |
| `objects[]` | `{ type, x, y, rot: 0/90/180/270 }`: catalog object, center in cell units (multiples of 0.5) |
| `houses[]` | `{ x, y, w, h, style, seed }`: a procedural house filling the rectangle (cells) |
| `targets[]`, `allies[]` | practice dummies (team 99) / allied dummies at half HP, cell coords |

- `parseMapData(json, hulls?)` = schema + structure checks (layer sizes, chars, ramps / objects in bounds, both zones
  non-empty, known hulls / objects); `mapToJson` = canonical file text (export, diffs; built-in files are canonical,
  tested); `blankMap` = a new editor map (outer walls, two spawn strips, levels 0 and «Отаман»).
- **Object catalog** (`S/config/objects.ts`, data; houses are procedural since stage 14): `tower` circle r 3 m h 9 (solid for shots
  up to the tank), `block` 3×1 m h 1.6, `crate` 1×1 m h 1.2, `crates` 2×2 m h 2. To the sim an object is wall cells
  (footprint rasterized at the map's cell size; a circle = cells whose centers are within r) with top = ground +
  height. Render: low-poly models with UVs, merged into the wall mesh (`buildObjectGeometry`), env atlas layers on
  medium+, vertex colors on low.
- `buildGridMap(map, hulls)` (`loadMap`) → `GridMap`: cells / wallKind (`WALL_OBJECT` = object cell) / heights /
  ramp dir + slope / per-cell `surface` / `objects` (meters, ground under each) / zones (row-major) / targets.
- **Thin walls = small cells**, not edge walls: collisions, shots, sight and nav already work on cells; edge walls
  would need a new primitive in each of them. 100×100 cells = 10k nav cells (`defaultNavSub` picks ~1.3 m nav cells).
- The ASCII parser survives only for tests (`parseMap` / `asciiToMapData` in `S/maps/ascii.ts`; the pre-13a parser
  is `test/fixtures/legacyMap.ts`): `test/maps.test.ts` proves the JSON arena / sandbox give the same grid, nav grid,
  paths and a tick-identical bot battle (object inner cells now stand on their ground — never lower).

## Cliffs, holes, falls, houses (stage 14)

- **Format 2** upgrade (`upgradeMapData`, on every parse; admin data migration `0007_maps_14` rewrites stored
  versions): walls on the outer ring → cliffs, catalog `house` objects → houses (style `hata`, seed from the position).
  Built-ins are canonical format 2 files. Test-only ASCII maps are written as format 1 and upgraded the same way.
- **Cliff** (`^`, `WALL_CLIFF`): a wall cell whose top is its level + `cliffHeight` — tanks never get there, shots hit
  it like a wall, bots treat it as a wall. Any shape (L-shaped / round maps, corridors). A ramp running into a cliff is
  an error (`ramp-cliff`). Render: jagged rock faces (displaced only into the cliff cells), grass on top; border
  cliffs continue `CLIFF_SKIRT` (36 m) past the map edge as grass rising into hills (no visible world cut).
- **Hole** (`o`, `CELL_HOLE`) and the void past an open edge (`isVoidCell`): no ground — the cell's height is
  `voidZ` (killZ − 40 m). A tank driving in falls (no ground stick); below `killZ` it dies (`fallKill`, weapon
  `fall`). The kill goes to the last enemy that damaged or pushed it within `fallCreditMs` (config, 3 s:
  `TankState.blameId` / `blameMs`, set in `damageTank` / `impulseHit`), else it is a self-kill (no score; kill feed 🕳,
  credited falls «падіння»). Shots fly over holes (hugging shells keep the height of the ground before the hole,
  `hugGroundHeight` / `raycastHug`); nav counts void cells as obstacles (paths go around, jumps never land in them);
  drop spots keep one cell away. Render: rock drops `VOID_DROP` (28 m) deep fading into the fog color; the sky
  continues below. The own camera stops at the edge and watches the fall (`CameraRig.update(..., falling)`).
- **Open edges** (`openEdges`): out of bounds stops blocking tank movement (`cellBlocks`) and is void ground;
  shots, sight and nav still treat it as a wall (rays always end). `open-edge` is then only a warning.
- **Houses** (`S/config/houses.ts` styles: `hata`, `house2`, `barn` — floors, floor height, roof kinds and pitch,
  wall / roof / trim palettes, window spacing / size, door size, porch / chimney chances, finish = atlas layer):
  `designHouse(style, seed, w, h)` (`S/maps/houses.ts`) is deterministic per seed: floors, roof (gable / hip /
  flat + parapet), colors, windows per wall and floor, door (+ porch strip inside the footprint), chimney, `top`.
  The whole footprint is `WALL_HOUSE` cells, solid for shots up to `top`. Render (`G/render/houses.ts`): low-poly,
  all houses in the wall mesh (no extra draw calls). The old catalog `house` object is gone.
- **Uneven walls** (`G/render/relief.ts`): plain walls get a few cm of displacement into the wall and chipped top
  corners (shared between neighbours, noise from world coordinates); collisions stay on the grid (tested).
- Tests: `test/holes.test.ts` (falls, credit window, open edges, cliffs, hugging shells, bots and drops near holes,
  houses, format upgrade), `test/mapchecks.test.ts`, `apps/game/test/relief.test.ts`.

## Checks, symmetry, thumbnails (stage 13b)

- **Checks** (`S/maps/checks.ts`, `checkMap(map, hulls, { dropClearance })` → `MapIssue[]` with the cells to
  highlight; limits are data in `MAP_CHECKS`). **Errors** block publishing (the editor's button and
  `publishMapDraft` on the server): `open-edge` (a border cell leads out: not a cliff / wall / object / house / hole;
  with `openEdges` only a warning «falling = death»), `ramp-cliff` (a ramp runs into a cliff), `ramp-ends` (a lane of a ramp
  doesn't meet the ground at its `from` height before the foot or its `to` height past the top; walls / the map edge
  at an end are fine), `ramp-steep` (steeper than 0.6 rise per meter or than bots' nav step `NAV_MAX_STEP` per nav
  cell), `spawn-room` (a zone fits fewer than ⌈max(5, team size) × 1.3⌉ Тур tanks at hit circles + `SPAWN_GAP` apart,
  greedy packing), `object-in-zone`, `unreachable` (open ground — room for the smallest hull — that one of the teams
  can't drive to: `reachableCells` from each zone with ramps and jumps down cliffs). An unreachable area whose
  «level region» (non-wall nav cells joined by steps ≤ `NAV_MAX_STEP`) holds no reached cell and has only lower
  neighbors is a raised block nobody can climb onto (cover): a warning only (sandbox: the plateau corners behind
  the L walls). **Warnings**: `unfair` (driving distance — `navDistances`, Dijkstra on the nav grid — from the two
  zones to the center, and to each team's k-th nearest ramp, differs by > 15 % and > 4 m), `hole-cut` (the zones
  reach each other only with the holes filled in), `narrow` (room where Тур
  would fit but can't get in: reachable for the smallest hull, not for Тур), `few-drops` (fewer than 10 open
  4 × 4 m squares for supply drops). Practice maps (`battle: false`) get `spawn-room` / `unreachable` as warnings.
  Tests: `test/mapchecks.test.ts` (each check fires on a broken map, a correct map is clean, sandbox has no errors).
- **Mode objects** (stage 16a): `modeObjects: [{ type: 'flag', team, x, y }]` (optional in older files = none; a
  second base of a team or one on a wall is a parse error). Checks: `ctf-base-missing` (only one base),
  `ctf-base-in-zone`, `ctf-base-unreachable` (from either zone) — errors; `ctf-unfair` (own zone → enemy base or own
  base differs between teams by > 25 % and > 6 m) — warning. Editor: tool «Flag base» (G; X = team; with symmetry the
  other base goes on the mirror), the checks panel lists the modes the map supports. Rules: `docs/modes.md`.
- **Control points** (stage 16b): `{ type: 'point', letter: 'A'..'Z', radius?, x, y }` (radius in meters, default 5 ≈
  three tanks; 2..16; a second point with the same letter is a parse error). The map supports control points with 3+
  points. Checks: `cp-few-points` (1–2 points), `cp-point-in-zone` (the circle covers a spawn zone cell), `cp-overlap`
  (circles intersect), `cp-point-unreachable` (from either zone) — errors; `cp-unfair` (one team drives > 25 % and
  > 6 m less to most of the points) — warning. Editor: tool «Control point» (N; next free letter, radius from the side
  panel; a click on a point removes it; with symmetry a second point on the mirror). ASCII test maps: `3`..`9` = A..G.
  Sandbox has A / B / C down the middle (top, plateau, bottom).
- **Symmetry** (`S/maps/symmetry.ts`): modes `none` / `mirror-x` (x → w−1−x) / `mirror-y` / `rotate` (180°);
  `mirrorCell` / `mirrorRamp` (direction turned) / `mirrorObject` (center w − x, rotation reflected); zones swap
  blue ↔ red on the mirrored side. `symmetryDiff(map, mode)` = the cells that break it (layers, ramps / objects
  without a mirrored twin). The editor's symmetric drawing is in `edit.ts` (`paintSym`, `eraseSym`, `fillSym`,
  `addRampTwin`, `addObjectSym`; tests in `apps/admin/test/map-edit.test.ts`).
- **Thumbnail** (`S/maps/thumbnail.ts`, `mapThumbnail` → RGBA, ≤ 160 px): levels in greens, cliff edges darker,
  walls grey, objects brown, ramps striped, zones tinted. The admin encodes it as PNG (`src/lib/png.ts`, node:zlib)
  when a version is published / rolled back / seeded (`map_versions.thumb`, data URL); it travels with the map list
  (`VersionedMap.thumb`, `MAP_THUMBS`; not in Welcome, no protocol change). The lobby shows it in «Створити бій» and
  the battle list (`G/lobby/MapThumb.tsx`), drawing it itself for maps without one.

## Registry and versions

- `MAPS` / `MAP_VERSIONS` (`S/maps/index.ts`) = maps of this process, replaced whole by `setMaps` (never mutated):
  the game server installs the admin's published set (`/api/maps/active`, at start-up and on `POST /api/reload` /
  `?scope=maps`), the lobby the server's list (`GET /api/maps`). A `Match` keeps its map file for all rounds of the
  battle and sends it in Welcome with its version (protocol 22); `MatchResult.mapVersion` (0 = built-in).

## Terrain

- Tanks have `z` and fall off ledges with gravity; ground more than `CLIMB_HEIGHT` (1 m) above a tank blocks it, so
  cliffs are walls from below and ramps are drivable. A grounded tank (`grounded`) sticks to lower ground while the
  drop fits the steepest ramp over the distance it moved (`map.maxRampSlope × moved + 5 cm`), so it never "falls" down
  a ramp; a bigger drop is a ledge and starts a real fall. Bots jump down cliffs when it is shorter (nav jump edges).
- **Spawn point** (`S/sim/spawn.ts`, `pickSpawn`, deterministic via `world.rng`): candidates = zone cells; drop
  cells another tank stands on (hit circles + 1 m), then cells a moving enemy sees (`terrainLineClear` from its
  muzzle); of the safe rest one of the 3 farthest from the nearest enemy; with none safe, the cell seen by the fewest
  enemies (farthest on a tie). Faces the map center. Used at the battle start (`setupBattle`), on every respawn and
  when a human takes a seat.
