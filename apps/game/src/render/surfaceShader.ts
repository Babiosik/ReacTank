import * as THREE from 'three';
import { atlasMaxLod, atlasPad, SURF_MAX_LAYERS, type AtlasLayout } from '@tanks/shared';

/**
 * Stage 11 texture patch for 'solid' (world projection) and 'tank' (model projection) on medium+.
 *
 * Geometry carries `surf` = (layer A + 1, layer B + 1, mix of B), see S/texture/layout.ts; 0 = no texture.
 * Layer A >= 17 means "rotated 90°" (ramps running along x keep their ruts along the slope).
 * UVs are not the mesh's: the position (world for the map, model space for tanks) is projected on the plane of
 * the dominant normal axis and divided by the layer's meters, so map and tanks need no unwrapping. The atlas is
 * sampled with textureGrad from the unwrapped coordinate: no mip seam where the tile wraps, LOD capped so it never
 * reads past the cell border. B is mixed in by the vertex mix plus a little value noise (patchy edges).
 *
 * Albedo cells are detail around 0.5: diffuse *= detail * 2 after the vertex / paint colors (so paints, team bands,
 * frost tints and the low-preset look keep their colors). On high+ the atlas normal map replaces the procedural one
 * for textured fragments. Everything else is uniforms: loading the atlas later flips `on`, never recompiles.
 */
export interface SurfaceSet {
  layout: AtlasLayout;
  cell: number;
  albedo: { value: THREE.Texture | null };
  normal: { value: THREE.Texture | null };
  /** 1 once the albedo atlas is loaded. */
  on: { value: number };
  /** 1 once the normal atlas is loaded (high+ only). */
  normalOn: { value: number };
}

export type SurfaceProjection = 'world' | 'model';

function uniformsOf(s: SurfaceSet): Record<string, THREE.IUniform> {
  const { layout, cell } = s;
  const meters = new Array<number>(SURF_MAX_LAYERS).fill(1);
  layout.meters.forEach((m, i) => (meters[i] = m));
  return {
    surfAtlas: s.albedo,
    surfNormal: s.normal,
    surfOn: s.on,
    surfNormalOn: s.normalOn,
    surfMeters: { value: meters },
    surfGrid: { value: new THREE.Vector2(layout.cols, layout.rows) },
    // cell px, inner px, pad px, max lod
    surfCell: { value: new THREE.Vector4(cell, cell - 2 * atlasPad(cell), atlasPad(cell), atlasMaxLod(cell)) },
  };
}

const VERT_HEAD = /* glsl */ `#include <common>
attribute vec3 surf;
varying vec3 vSurf;
varying vec3 vSurfPos;
varying vec3 vSurfN;`;

const vertBody = (world: boolean) => /* glsl */ `#include <begin_vertex>
vSurf = surf;
${world ? 'vSurfPos = (modelMatrix * vec4(position, 1.0)).xyz; vSurfN = mat3(modelMatrix) * normal;' : 'vSurfPos = position; vSurfN = normal;'}`;

const FRAG_HEAD = /* glsl */ `#include <common>
uniform sampler2D surfAtlas;
uniform sampler2D surfNormal;
uniform float surfOn;
uniform float surfNormalOn;
uniform float surfMeters[${SURF_MAX_LAYERS}];
uniform vec2 surfGrid;
uniform vec4 surfCell;
varying vec3 vSurf;
varying vec3 vSurfPos;
varying vec3 vSurfN;

float surfHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float surfNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(surfHash(i), surfHash(i + vec2(1.0, 0.0)), u.x), mix(surfHash(i + vec2(0.0, 1.0)), surfHash(i + 1.0), u.x), u.y);
}
/** Layer index from an encoded slot (1-based, +16 = rotated); rot set to 1 when rotated. */
float surfLayer(float code, out float rot) {
  float c = floor(code + 0.5) - 1.0;
  rot = step(15.5, c);
  return c - rot * 16.0;
}
vec2 surfUv(float layer, float rot, vec2 p) {
  vec2 q = rot > 0.5 ? p.yx : p;
  return q / surfMeters[int(layer)];
}
vec4 surfSample(sampler2D tex, float layer, vec2 uv, vec2 dx, vec2 dy) {
  vec2 cellIdx = vec2(mod(layer, surfGrid.x), floor(layer / surfGrid.x));
  vec2 size = surfGrid * surfCell.x;
  vec2 px = cellIdx * surfCell.x + surfCell.z + fract(uv) * surfCell.y;
  vec2 gx = dx * surfCell.y, gy = dy * surfCell.y;
  float len = max(length(gx), length(gy));
  float lim = exp2(surfCell.w);
  if (len > lim) { gx *= lim / len; gy *= lim / len; }
  return textureGrad(tex, px / size, gx / size, gy / size);
}`;

/** Shared prologue of the fragment hooks: projection, layers, derivatives (taken outside any branch). */
const FRAG_SETUP = /* glsl */ `
vec3 surfAN = abs(vSurfN);
vec2 surfP = surfAN.y >= max(surfAN.x, surfAN.z) ? vSurfPos.xz : (surfAN.x >= surfAN.z ? vSurfPos.zy : vSurfPos.xy);
float surfRotA, surfRotB;
float surfLA = surfLayer(max(vSurf.x, 1.0), surfRotA);
float surfLB = surfLayer(max(vSurf.y, 1.0), surfRotB);
vec2 surfUvA = surfUv(surfLA, surfRotA, surfP);
vec2 surfUvB = surfUv(surfLB, surfRotB, surfP);
vec2 surfDxA = dFdx(surfUvA), surfDyA = dFdy(surfUvA);
vec2 surfDxB = dFdx(surfUvB), surfDyB = dFdy(surfUvB);
// mix >= SURF_PATCHES: B in ~5 m patches with a short crossfade; else the vertex mix + noise (soft cover blend)
float surfMix = vSurf.y < 0.5 ? 0.0 : vSurf.z > 1.5 ? smoothstep(0.44, 0.56, surfNoise(surfP * 0.2 + 7.3)) : clamp(vSurf.z + (surfNoise(surfP * 0.35) - 0.5) * 0.7, 0.0, 1.0);
bool surfUse = surfOn > 0.5 && vSurf.x > 0.5;`;

const FRAG_COLOR = /* glsl */ `#include <alphamap_fragment>
${FRAG_SETUP}
if (surfUse) {
  vec3 surfDet = surfSample(surfAtlas, surfLA, surfUvA, surfDxA, surfDyA).rgb;
  if (surfMix > 0.001) surfDet = mix(surfDet, surfSample(surfAtlas, surfLB, surfUvB, surfDxB, surfDyB).rgb, surfMix);
  #ifdef PAINT_PATCH
  surfDet = mix(vec3(0.5), surfDet, paintDetail); // a paint pattern stays readable over the panel seams (paintShader.ts)
  #endif
  diffuseColor.rgb *= surfDet * 2.0;
}`;

const FRAG_NORMAL = /* glsl */ `
#if defined( USE_NORMALMAP_TANGENTSPACE )
if (surfUse && surfNormalOn > 0.5) {
  vec3 surfN = surfSample(surfNormal, surfLA, surfUvA, surfDxA, surfDyA).xyz;
  if (surfMix > 0.001) surfN = mix(surfN, surfSample(surfNormal, surfLB, surfUvB, surfDxB, surfDyB).xyz, surfMix);
  vec3 surfMapN = surfN * 2.0 - 1.0;
  surfMapN.xy *= normalScale;
  mat3 surfTbn = getTangentFrame(- vViewPosition, normal, surfUvA);
  normal = normalize(surfTbn * surfMapN);
} else {
  #include <normal_fragment_maps>
}
#else
#include <normal_fragment_maps>
#endif`;

/**
 * Adds the surface patch after any other onBeforeCompile hook (CSM, paint), chaining it.
 * The program key keeps the previous one so tank paint / CSM variants still get their own programs.
 */
export function injectSurface(m: THREE.Material, s: SurfaceSet, projection: SurfaceProjection): void {
  const prev = m.onBeforeCompile;
  const prevKey = m.customProgramCacheKey.bind(m);
  const u = uniformsOf(s);
  m.userData.surface = s;
  m.onBeforeCompile = (shader, renderer) => {
    prev.call(m, shader, renderer);
    Object.assign(shader.uniforms, u);
    shader.vertexShader = shader.vertexShader.replace('#include <common>', VERT_HEAD).replace('#include <begin_vertex>', vertBody(projection === 'world'));
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', FRAG_HEAD)
      .replace('#include <alphamap_fragment>', FRAG_COLOR)
      .replace('#include <normal_fragment_maps>', FRAG_NORMAL);
  };
  m.customProgramCacheKey = () => `${prevKey()}|surf-${projection}`;
}

/** The surface set a material was patched with (tests), or null. */
export function surfaceOf(m: THREE.Material): SurfaceSet | null {
  return (m.userData.surface as SurfaceSet | undefined) ?? null;
}
