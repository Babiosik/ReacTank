# Textures (stage 11)

Back to [README](../README.md) · render side in [rendering.md](rendering.md).

Hand-painted, seamless surface textures for the map and the tanks, generated once with a local Stable Diffusion
(ComfyUI) and packed into small atlases. The sky is not generated: `render/sky.ts` draws a procedural gradient.

## Pipeline

1. **Manifest** `tools/textures/manifest.json` (here, not in `assets-src`, which agents must not read): checkpoint,
   shared style / negative prompt, sampler defaults, seam threshold, and per texture `id`, `group` (env / tank /
   paint), `prompt` (+ optional `negative`, `style` replacing the shared style — flat textile prints for paints),
   `seeds` (4 variants) and `chosen` (one seed or a list); paint masks: optional `luma: [t1, t2]` (two-tone images:
   luminance thresholds instead of k-means), `accentSat` (HSV saturation threshold: colourful pixels = accent, the
   rest 2-means — yellow flashes on grey clouds), `keepDots` (the majority filter keeps accent dots) and
   `maxDirection` (see the direction check below). No game or artist names in prompts.
2. **Generate** `node tools/textures/generate.mjs [ids…] [--force] [--sheet]` (ComfyUI at `COMFY_URL`, default
   `http://127.0.0.1:8188`). Fills `tools/textures/workflow.json` (API graph) per seed and saves
   `assets-src/textures/raw/<id>/<seed>.png` (gitignored, `.publicignore`). Existing files are skipped.
   - Seamless at the source: the ComfyUI-seamless-tiling nodes (`SeamlessTile` = circular padding in the UNet,
     `CircularVAEDecode` = in the VAE). The script refuses to run without them or without the checkpoint.
   - Seam check (`seam.mjs`, tested in `seam.test.mjs`): the jump across the wrap edge vs the 95th percentile of the
     jumps inside, at full and ¼ size; above `seamMaxRatio` the file becomes `<seed>.seam.png` and a new seed is tried.
   - Direction check (`direction.mjs`, tested in `direction.test.mjs`): coherence of the global structure tensor of
     the luminance gradients at ~256 and ~64 px, 0 = no dominant orientation (blotches, swirls, clouds), 1 = parallel
     stripes at any angle. Textures with `maxDirection` (paints that must not look striped, 0.2) move a variant above
     it to `<seed>.dir.png` and try new seeds (up to 12). Calibration: camo blotches 0.02–0.15, tiger stripes / the
     old grass-stroke Ковила 0.54–0.9. `node tools/textures/direction.mjs [ids…]` prints every variant's score.
   - Contact sheet `docs/textures-candidates.png`: every variant tiled 2 × 2 (a seam would show), labelled `#n (seed)`,
     ✔ = chosen. The owner picks; the seeds go to `chosen`.
3. **Build** `node tools/textures/build.mjs [--preview]` (`--preview` = first variant where nothing is chosen;
   `TEXTURES_SRC` = another source root):
   - seamless resize (3 × 3 layout, middle tile) to 256 / 512 cells with a wrapped border (`atlasPad` = cell / 16)
     against mip bleeding. Stage 12 fix: sharp's `composite()` adds an alpha channel, and the raw RGBA buffer was read
     as RGB, so every pixel drifted by one channel — the atlases were a 4 px grid and the paint masks 4 px columns
     (the «striped» paints on tanks). Now `removeAlpha()` + a 3-channel check;
   - baked light removed (divided by a wrapped blur^0.75), stored as *detail* = colour / mean × 0.5, so the hue
     stays the game's vertex colours (palette, team colours, paints) and the texture adds only relative variation;
   - normal maps from the detail luminance with the game's own generator (`S/texture/normals.ts`), never from SD;
   - `apps/game/public/textures/{env,tank}-{256,512}.webp` + `-512-n.webp` (WebP q90);
   - paint textures → 3-colour masks (k-means or `luma`, majority filter, 2 bits/px) in `S/paint/sdMasks.ts`.
   - Choosing a paint seed: `node tools/textures/paint-candidates.mjs [ids…]` → `docs/paints-candidates.png` (raw
     image + the mask in the paint's colours, per seed, with the direction score). Check on tanks: `pnpm dev`, then
     `node scripts/paints-check.mjs` (`apps/game/paints.html`: every paint on three hulls, medium) →
     `docs/paints-check.png`; `--candidates` = every seed candidate of the last `paint-candidates.mjs` run on two hulls
     (masks via the gitignored `apps/game/dev-data/paint-candidates.json`).
   - Stage 12 rework: Ковила / Буревій / Грім got their own patterns `kovyla` / `burevii` / `hrim` (they borrowed
     the stripy `steppe_3` / `tiger_2` / `tiger_3`); stored configs move over in admin data migration 0005.
4. **Replace any texture without code**: drop `assets-src/textures/override/<key>.png|webp|jpg` and rebuild. `<key>` =
   the texture id, or `<id>_2`, `<id>_3`… for further chosen variants.

Several chosen seeds: env `wall_top` / `cliff` → second layer `<id>_2` mixed in as ~5 m world patches
(`SURF_PATCHES`); paints → one pattern per variant (`steppe`, `steppe_2`…; `paint_stripes` → `tiger`, `tiger_2`…).

## Layout and shader

- `S/texture/layout.ts` (self-contained; the build script imports it): `ENV_ATLAS` 3 × 3 (grass, dirt, gravel,
  wall_brick, wall_top, cliff, rut, wall_top_2, cliff_2), `TANK_ATLAS` 2 × 2 (hull_metal, tread, rubber, dark_metal),
  meters per repeat, `surfCode`.
- Geometry carries `surf` = (layer A + 1, layer B + 1, mix); 0 = plain vertex colour (team band, M1–M3 stripes,
  crystals). Map: grass / dirt on the floor, gravel / dirt on raised ground, dirt gathers near walls (vertex mix),
  ruts on ramps (turned along the ramp), cliff on side faces, masonry + slabs on walls. Tanks: metal by `paintShade`,
  tread + rubber on tracks, dark metal on barrels / details. Paints still come on top as tone + pattern.
- `G/render/surfaceShader.ts`: world-space UVs for the map / model-space for tanks by the dominant normal axis (no
  triplanar), `textureGrad` with the LOD capped at the border, B blended by vertex mix + noise. Chained
  `onBeforeCompile`, only through `MaterialFactory`; the atlas loads async and flips a uniform (no recompile).

## Budget

| preset | textures |
|---|---|
| low | none (nothing loaded, released when going down) |
| medium | 2 atlases ≤ 1024 px: env 768², tank 512² (256 cells) |
| high / ultra | 2 atlases ≤ 2048 px: env 1536², tank 1024² (512 cells) + the same in normals |

Measured with `node scripts/perf-check.mjs --quality=medium` (sandbox 5 × 5, CPU × 6, dev PC): before 40 draw calls /
14 298 triangles / JS heap 32 MB / 6 GPU textures, after 41 / 14 310 / 33 MB / 10 — the extra call and 12 triangles are
the sky box; the textures themselves add none. FPS 60 both. Screenshots: `docs/textures-before.png`,
`docs/textures-after.png`.

## Model and licence

- Checkpoint: **`sd_xl_base_1.0.safetensors`** (Stability AI, SDXL 1.0 base), license **CreativeML Open RAIL++-M**:
  outputs belong to the user and may be used commercially; the use restrictions (no harmful / illegal use) apply to
  the model, not to these textures. No LoRAs, no other checkpoints.
- Custom nodes: [ComfyUI-seamless-tiling](https://github.com/spinagon/ComfyUI-seamless-tiling).
