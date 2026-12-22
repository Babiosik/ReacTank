# Architecture notes

Simulation, hull physics, collisions, shots, auto-aim, weapons. Terrain: [maps.md](maps.md), bots: [bots.md](bots.md). Back to [README](../README.md).

- **Hull physics (stage 8.1, `sim/physics.ts`, all in the sim: server, prediction and bots alike).**
  - *Tilt:* `tiltPitch / tiltRoll` from 4 ground samples at the box edges (cliffs under an edge ignored),
    smoothed ~100 ms, level while falling. The renderer only interpolates `prevPitch → pitch`.
  - *Inertia:* forward `speed` as before, plus `sideSpeed` (killed by track grip `grip`, m/s²) and `angVel`
    (accelerates toward `steer × turnRate` at `turnAccel`, default 10 × turnRate, so steering feels as before).
  - *Pushes:* weapon `impulse` (m/s at hull `mass` 1; Δv = impulse / mass) pushes enemies along the shot; an
    explosion pushes radially with the same falloff as its damage (`aoeEdgeScale`); streams push per second.
    `recoil` pushes the shooter backwards along the barrel. Movement still goes through the normal wall / cliff
    collisions, so nothing is pushed through walls or into terrain. Static hulls (dummies) are never pushed.
  - *Sway:* `swayPitch / swayRoll` (+ rates) — a spring-damper on top of the tilt (`suspensionStiffness`,
    `suspensionDamping`), excited by acceleration (squat / nose dip), turning (lean outward) and pushes (the
    hull rocks away from a hit, back on its own shot); amplitude ∝ 1 / mass, capped at `MAX_SWAY` (0.2 rad).
    It is a mechanic, not an effect: there is no switch; the settings only turn off camera shake.
  - *Barrel* (`barrelPose`): pivot = ground point + hull forward × `mountOffset` (`turretMountX`) + hull up ×
    `muzzleHeight` (`turretMountHeight` + 0.25), direction = yaw → pitch → roll of the hull, then the turret angle.
    Bot sight, spawn sight and the local muzzle flash use the same pivot (`pivotX` / `pivotY` on level ground), so
    Отаман (turret 1.1 m behind the center) shoots and sees from where its turret really is (`test/hulls.test.ts`).
  - *Hit box* stays an upright OBB, stretched vertically by `halfLength·|sin pitch| + halfWidth·|sin roll|`
    (`tiltPad`): a tilted hull's ends rise / sink by a few dozen cm on a ramp; a true tilted box would make every
    ray test several times dearer for no visible gain.
  - Defaults when a field is absent: mass 1, grip 16, turnAccel 10 × turnRate, stiffness 90, damping 11,
    impulse / recoil 0. Current values: mass 0.55 (Перелесник) … 1.9 (Тур); impulse Kotyhoroshko 2.5, Perun 5, Blud 1,
    Didky 0.4, Vii 6 (recoil 1 / 2 / 0.3 / 0.15 / 3); Karachun, Mavka, Zmii 0.
- **Box colliders.** Tanks are oriented boxes (`length × width × height` in the hull config) against wall /
  cliff cells and each other (SAT; cell seams are ignored so boxes slide along walls). Tanks on different
  levels don't collide. The same box is the 3D hit box for shells, rails, cones, beams and AOE.
- **Shots are 3D.** They leave from the real barrel (`barrelPose`: tilt + sway + turret) and raycast the height field (`raycastTerrain`), so
  plateau edges and walls block them and a shot can pass over a wall from high ground. A 500 m/s shell
  covers ~17 m per tick; every tick it raycasts its whole segment, so nothing is tunnelled through.
- **Auto-aim** (`sim/autoaim.ts`, `aimShot`; the same pure function for players, bots, server and prediction;
  the turret never moves, only the shot):
  - *Horizontal* (`autoAimYaw`): an enemy whose center is within this angle of the turret, with nothing in the
    way, gets the shot aimed at its center; smallest angular offset wins, then the nearest. Kotyhoroshko / Perun /
    Didky 3°, Blud 2° (direct shot only), Vii 1.5°. Not for cone/beam (they have `coneAngle`).
  - *Vertical* (`autoAimPitch` up, `autoAimPitchDown` down, measured from the barrel's own elevation, so a tank
    on a ramp or swaying gets the window around where its barrel points; with no target the shot goes straight
    along the barrel): then the shot pitches toward that tank (or the
    nearest enemy box under the crosshair). Shooting off the plateau at a tank 5 m below needs ~27°, so shells
    and the hitscan aim up to 15° (Vii 12°) up and 30° down. It tries the box center, then higher and lower points,
    so a tank half hidden behind a plateau edge is hit where it shows instead of the edge eating the shot.
    Cone/beam weapons accept targets within `max(pitch limit, coneAngle / 2)` vertically (from the barrel too).
    Vii's charged shot takes the barrel pose at the moment it goes off, not at the start of the charge.
    Bots use the same barrel for their line of fire; `BotProfile.maxSwayToFire` (`botSkill.swayToFire`, 3°, from the lead feature) makes a bot hold a
    discrete shot until the hull stops rocking.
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

  Hulls: seven, from Перелесник (120 HP, 13.5 m/s) to Тур (380 HP, 5.2 m/s), table in the README. The arena has an allied dummy
  at half HP (map symbol `A`) to test healing.
