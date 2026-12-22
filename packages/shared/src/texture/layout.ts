/**
 * Texture atlases (stage 11), pure data shared by the game and tools/textures/build.mjs.
 * Self-contained on purpose (no imports): the build script loads this file directly with Node's type stripping.
 *
 * Two atlases, each a grid of square cells. A cell = one tileable texture shrunk to `inner` px plus a wrapped
 * border of `pad` px on every side (so bilinear filtering and the first mip levels never read the neighbor cell).
 * Medium uses the 256 px cells, high / ultra the 512 px ones (+ normal maps in the same layout). Low loads nothing.
 *
 * Albedo cells are stored as *detail*: linear colour / the texture's mean colour * 0.5, so 0.5 = no change. The
 * shader multiplies the vertex color by detail * 2: hue and brightness stay those of the vertex colors (team colors,
 * paints, the low-preset look), the texture only adds its relative variation.
 */

/** `<id>_2` = a second chosen variant of `<id>`, mixed in as big patches (SURF_PATCHES) to break the repetition. */
export const ENV_LAYERS = ['grass', 'dirt', 'gravel', 'wall_brick', 'wall_top', 'cliff', 'rut', 'wall_top_2', 'cliff_2'] as const;
export const TANK_LAYERS = ['hull_metal', 'tread', 'rubber', 'dark_metal'] as const;
export type EnvLayer = (typeof ENV_LAYERS)[number];
export type TankLayer = (typeof TANK_LAYERS)[number];

export interface AtlasLayout {
  /** File name stem in apps/game/public/textures (`<stem>-<cell>.webp`, normals `<stem>-<cell>-n.webp`). */
  stem: 'env' | 'tank';
  layers: readonly string[];
  cols: number;
  rows: number;
  /** World meters (env) / model meters (tank) covered by one repeat of each layer, same order as `layers`. */
  meters: readonly number[];
}

export const ENV_ATLAS: AtlasLayout = {
  stem: 'env',
  layers: ENV_LAYERS,
  cols: 3,
  rows: 3,
  meters: [6, 5, 4, 4, 4, 5, 6, 4, 5],
};

export const TANK_ATLAS: AtlasLayout = {
  stem: 'tank',
  layers: TANK_LAYERS,
  cols: 2,
  rows: 2,
  meters: [1.6, 1.2, 1.0, 1.0],
};

/** Most layers an atlas may hold (size of the shader's meters array). */
export const SURF_MAX_LAYERS = 12;

/** `surf` mix value meaning "layer B in hard-edged world patches" instead of a soft per-vertex blend. */
export const SURF_PATCHES = 2;

/** Cell sizes: medium 256, high / ultra 512. */
export const ATLAS_CELLS = [256, 512] as const;
export type AtlasCell = (typeof ATLAS_CELLS)[number];

/** Wrapped border per cell side, px (mip levels below log2(pad) stay clean). */
export function atlasPad(cell: number): number {
  return cell / 16;
}

/** Highest mip level the shader samples (the border is gone below it). */
export function atlasMaxLod(cell: number): number {
  return Math.log2(atlasPad(cell));
}

/**
 * Per-vertex `surf` attribute: (layer A + 1, layer B + 1, mix of B). 0 = no texture, so meshes without the
 * attribute (WebGL default 0) and plain parts (team band, crystals) keep their vertex color.
 */
export function surfCode(layers: readonly string[], id: string | null): number {
  if (id === null) return 0;
  const i = layers.indexOf(id);
  if (i < 0) throw new Error(`unknown texture layer ${id}`);
  return i + 1;
}
