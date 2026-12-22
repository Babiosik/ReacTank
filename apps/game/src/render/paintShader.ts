import * as THREE from 'three';
import { PATTERN_ATLAS_SIZE, PATTERN_CELL, PATTERN_PAD, PATTERN_TILE, patternTile, type PaintConfig } from '@tanks/shared';

/**
 * Tank paint on medium+ presets (stage 9c): MeshStandardMaterial plus a small
 * shader patch. Painted vertices carry `paintShade` > 0 (1 = hull top, less
 * for darker parts, 0 = tracks / barrel / marks keep their vertex color);
 * there the diffuse color becomes the paint's three colors mixed by the
 * pattern mask from the shared atlas.
 *
 * Mapping = box projection of the model-space position (the hull geometry is
 * already scaled to its config, so one meter is one meter on every part): the
 * fragment picks the plane of its interpolated normal's dominant axis, one
 * texture fetch. Picking per vertex (the old way) let smooth parts (cylinders,
 * mantlets) mix two planes inside one triangle, which smeared the pattern into
 * streaks. Blended triplanar would cost three fetches and blur the hard camo
 * edges; on medium the single fetch is the cheaper fix. The atlas has mipmaps
 * and a wrapped border per tile (S/paint/patterns.ts PATTERN_PAD); the fetch
 * uses the gradients of the unwrapped UV (no seam line at fract()) clamped so
 * the footprint stays inside that border. Density = the paint's patternScale
 * (tiles per meter, config).
 *
 * One program for every paint: colors / tile are uniforms of the tank's own
 * material instance (tanks are bound `unique` anyway for frost / heat tints),
 * so equipping a paint mid-battle never compiles a shader.
 */
export interface PaintUniforms {
  paintAtlas: { value: THREE.Texture | null };
  paintC0: { value: THREE.Color };
  paintC1: { value: THREE.Color };
  paintC2: { value: THREE.Color };
  paintTile: { value: THREE.Vector2 };
  paintScale: { value: number };
  /** 0: plain vertex colors (pattern 'none', or no paint). */
  paintOn: { value: number };
}

export function createPaintUniforms(atlas: THREE.Texture): PaintUniforms {
  return {
    paintAtlas: { value: atlas },
    paintC0: { value: new THREE.Color(1, 1, 1) },
    paintC1: { value: new THREE.Color(1, 1, 1) },
    paintC2: { value: new THREE.Color(1, 1, 1) },
    paintTile: { value: new THREE.Vector2() },
    paintScale: { value: 0.5 },
    paintOn: { value: 0 },
  };
}

export function setPaintUniforms(u: PaintUniforms, paint: PaintConfig | null): void {
  if (!paint || paint.pattern === 'none') {
    u.paintOn.value = 0;
    return;
  }
  u.paintC0.value.setHex(paint.primary);
  u.paintC1.value.setHex(paint.secondary);
  u.paintC2.value.setHex(paint.accent);
  const t = patternTile(paint.pattern);
  u.paintTile.value.set(t.col, t.row);
  u.paintScale.value = paint.patternScale;
  u.paintOn.value = 1;
}

const VERT_HEAD = /* glsl */ `#include <common>
attribute float paintShade;
uniform float paintScale;
varying float vPaintShade;
varying vec3 vPaintPos;
varying vec3 vPaintNrm;`;

const VERT_BODY = /* glsl */ `#include <begin_vertex>
vPaintShade = paintShade;
vPaintPos = position * paintScale;
vPaintNrm = normal;`;

const f = (n: number) => n.toFixed(1);
/** Max gradient, atlas UV units: mip level ≤ log2(PATTERN_PAD / 2) = 3, the filter never leaves the cell. */
const MAX_GRAD = PATTERN_PAD / 2 / PATTERN_ATLAS_SIZE;

/** Stage 11 surface detail (panel seams) under a paint pattern keeps this share of its contrast (surfaceShader.ts). */
const PAINT_DETAIL = 0.4;

const FRAG_HEAD = /* glsl */ `#include <common>
#define PAINT_PATCH
uniform sampler2D paintAtlas;
uniform vec3 paintC0;
uniform vec3 paintC1;
uniform vec3 paintC2;
uniform vec2 paintTile;
uniform float paintOn;
varying float vPaintShade;
varying vec3 vPaintPos;
varying vec3 vPaintNrm;`;

const FRAG_BODY = /* glsl */ `#include <color_fragment>
float paintDetail = 1.0;
if (paintOn > 0.5 && vPaintShade > 0.0) {
  paintDetail = ${PAINT_DETAIL.toFixed(2)};
  vec3 paintN = abs(vPaintNrm);
  vec2 paintUv = paintN.y >= max(paintN.x, paintN.z) ? vPaintPos.xz : (paintN.x >= paintN.z ? vPaintPos.zy : vPaintPos.xy);
  vec2 paintCell = (paintTile * ${f(PATTERN_CELL)} + ${f(PATTERN_PAD)} + fract(paintUv) * ${f(PATTERN_TILE)}) / ${f(PATTERN_ATLAS_SIZE)};
  vec2 paintDx = dFdx(paintUv) * ${(PATTERN_TILE / PATTERN_ATLAS_SIZE).toFixed(6)};
  vec2 paintDy = dFdy(paintUv) * ${(PATTERN_TILE / PATTERN_ATLAS_SIZE).toFixed(6)};
  float paintG = max(length(paintDx), length(paintDy));
  if (paintG > ${MAX_GRAD.toFixed(6)}) { paintDx *= ${MAX_GRAD.toFixed(6)} / paintG; paintDy *= ${MAX_GRAD.toFixed(6)} / paintG; }
  vec3 paintM = textureGrad(paintAtlas, paintCell, paintDx, paintDy).rgb;
  paintM /= max(paintM.r + paintM.g + paintM.b, 0.001);
  diffuseColor.rgb = diffuse * (paintM.r * paintC0 + paintM.g * paintC1 + paintM.b * paintC2) * vPaintShade;
}`;

/**
 * Adds the paint patch to a material, after any other onBeforeCompile hook
 * (CSM's setupMaterial replaces it, so this always runs last and chains it).
 */
export function injectPaint(m: THREE.Material, u: PaintUniforms): void {
  const prev = m.onBeforeCompile;
  m.userData.paint = u;
  m.onBeforeCompile = (shader, renderer) => {
    prev.call(m, shader, renderer);
    Object.assign(shader.uniforms, u);
    shader.vertexShader = shader.vertexShader.replace('#include <common>', VERT_HEAD).replace('#include <begin_vertex>', VERT_BODY);
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', FRAG_HEAD).replace('#include <color_fragment>', FRAG_BODY);
  };
  m.customProgramCacheKey = () => 'tank-paint';
}

/** The paint uniforms of a material made by injectPaint, or null (low preset). */
export function paintUniformsOf(m: THREE.Material): PaintUniforms | null {
  return (m.userData.paint as PaintUniforms | undefined) ?? null;
}
