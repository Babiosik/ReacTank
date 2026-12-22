/**
 * Tangent-space normal map from a tileable height field (central differences, wrapping), RGBA8.
 * The one generator for every normal map: the procedural fallback in the game (TextureStore) and the atlas
 * normals baked by tools/textures/build.mjs from the albedo luminance. Self-contained (no imports, see layout.ts).
 */
export function heightToNormal(h: ArrayLike<number>, w: number, hgt: number, strength: number): Uint8Array {
  const out = new Uint8Array(w * hgt * 4);
  for (let y = 0; y < hgt; y++) {
    for (let x = 0; x < w; x++) {
      const l = h[y * w + ((x - 1 + w) % w)]!;
      const r = h[y * w + ((x + 1) % w)]!;
      const u = h[((y - 1 + hgt) % hgt) * w + x]!;
      const d = h[((y + 1) % hgt) * w + x]!;
      let nx = (l - r) * strength;
      let ny = (u - d) * strength;
      let nz = 1;
      const len = Math.hypot(nx, ny, nz);
      nx /= len;
      ny /= len;
      nz /= len;
      const i = (y * w + x) * 4;
      out[i] = (nx * 0.5 + 0.5) * 255;
      out[i + 1] = (ny * 0.5 + 0.5) * 255;
      out[i + 2] = (nz * 0.5 + 0.5) * 255;
      out[i + 3] = 255;
    }
  }
  return out;
}
