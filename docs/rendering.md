# Rendering, effects, sound

Back to [README](../README.md).

## Quality presets (`apps/game/src/render/quality.ts`)

| | low | medium | high | ultra |
|---|---|---|---|---|
| Material | Lambert, flat, vertex colors | Standard + PMREM env | + normal maps | same |
| Textures (stage 11) | none | 2 atlases of 768 px (256 cells) | 2 atlases 1536 px (512 cells) + normals | same |
| Sky | flat color | procedural gradient + clouds (+1 draw call) | same | same |
| Shadows | blob | 1 directional (PCF) | CSM ×3 | CSM 2048 |
| Post | — | — | SSAO + bloom | + SMAA |
| Point lights pool | 0 | 0 | 0 | 6 (fixed) |
| Max pixel ratio / height | 1 / 720p | 1 / 1080p | 1.5 | 2 |

- Materials are created only by `MaterialFactory` (meshes bind to a key); a preset change is one rebuild.
- `postprocessing` and CSM are dynamically imported — not even downloaded on low/medium.
- Normal maps are generated only for high+ and disposed when going lower.
- Map solids are one mesh (`buildWallGeometry`): uneven walls, cliffs + their skirt past the edge, rock drops into the
  fog under holes / open edges (`render/relief.ts`), catalog objects, procedural houses (`render/houses.ts`); details in
  [maps.md](maps.md) «stage 14». Low keeps vertex colors only.
- "Auto" picks a start level from the GPU name, then `AutoQuality` lowers render scale (down to 60 %) and
  then the preset when FPS < 28.
- Surface textures (map + tanks, details in [textures.md](textures.md)): `render/surfaceShader.ts` patches the
  factory's 'solid' / 'tank' materials (no new materials, no new draw calls); atlases load lazily and are dropped on low.
- Three.js r187 requires WebGL2. If a target PC only has WebGL1, pin `three@0.162` (+ matching `postprocessing`).

## Tank models (stage 10b)

- `render/models.ts`: procedural low-poly, vertex colors + UVs, `paintShade` for paints, one merged geometry per
  hull / turret (2 draw calls per tank, as before). Building blocks: boxes, side profiles extruded across the hull
  (`side`), cylinders; tracks are a six-sided profile.
- **Hulls** (`HULL_MODELS`, ~150–400 triangles, budget 1500): each modelled at its built-in size, scaled to the
  configured length / width and vertically so the deck meets `turretMountHeight`; the turret goes to
  (`turretMountX`, `turretMountHeight`). Silhouettes: Перелесник thin wedge + tail fins, Вовкулака short with an
  upturned nose, Характерник classic, Чумак wide and flat with crates, Велет box with segmented side screens, Тур
  biggest with a horned ram, Отаман tall casemate with the turret far back and a bunchuk pole.
- **Turrets** (`TURRET_MODELS`, a few hundred triangles, budget 800; the barrel always ends at `muzzleLength`): Котигорошко
  round turret, one gun; Перун stubby mortar + slotted brake; Блуд sphere emitter in a ring; Дідьки two parallel
  barrels; Карачун wide nozzle + icy radiator ribs; Мавка two-prong fork + green crystal; Змій flared horn + fuel
  tanks; Вій long rail. Rear box with the team band and M1–M3 stripes on every turret.
- Checks: `apps/game/test/models.test.ts` (hit box size, deck under the mount, barrel end, triangle budgets),
  `/silhouettes.html` + `scripts/silhouettes.mjs` (docs/silhouettes.png, black-on-white docs/silhouettes-bw.png),
  `scripts/perf-check.mjs` (sandbox 5×5 on Тур / Отаман, CPU ×6: low 37 / medium 41 draw calls with the sky,
  ≤ 15k triangles, 60 FPS on the dev PC; `--shot=` saves a screenshot, also prints JS heap / GPU texture counts).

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
