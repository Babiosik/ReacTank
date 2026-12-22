import * as THREE from 'three';

/** Ally HP bar size in meters at the reference distance (it grows with distance to stay readable). */
export const BAR_W = 2.0;
export const BAR_H = 0.28;
/** Beyond this camera distance the markers keep their on-screen size instead of shrinking. */
const REF_DIST = '26.0';

/**
 * Camera-facing quads built in view space from a per-instance world anchor
 * (`aPos`): one draw call for all bars, one per name layer. No matrices per
 * instance, nothing allocated per frame.
 */
const billboard = /* glsl */ `
  attribute vec3 aPos;
  vec4 billboard(vec2 corner, float lift) {
    vec4 mv = viewMatrix * vec4(aPos, 1.0);
    float k = max(1.0, -mv.z / ${REF_DIST});
    mv.xy += (corner + vec2(0.0, lift)) * k;
    return projectionMatrix * mv;
  }
`;

/**
 * Bars: `aData` = (fill 0..1, frozen 0/1, burning 0/1, mark) where mark is
 * 0 none, 1 "needs healing" (viewer has a heal weapon), 2 being healed by
 * the viewer right now (pulsing). `aColor` = the tank's team color (`teamRgb`).
 */
export function overheadBarMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 } },
    vertexShader: /* glsl */ `
      ${billboard}
      attribute vec4 aData;
      attribute vec3 aColor;
      varying vec2 vUv;
      varying vec4 vData;
      varying vec3 vColor;
      void main() {
        vUv = uv;
        vData = aData;
        vColor = aColor;
        gl_Position = billboard(position.xy, 0.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      varying vec2 vUv;
      varying vec4 vData;
      varying vec3 vColor;
      const vec2 SIZE = vec2(${BAR_W.toFixed(3)}, ${BAR_H.toFixed(3)});
      void main() {
        vec2 p = vUv * SIZE;
        vec2 edge = min(p, SIZE - p);
        float mark = vData.w;
        float bw = mark > 1.5 ? 0.055 : 0.035;
        vec3 col;
        float a = 0.92;
        if (min(edge.x, edge.y) < bw) {
          if (mark > 1.5) col = vec3(0.45, 1.0, 0.85) * (0.75 + 0.25 * sin(uTime * 9.0));
          else if (mark > 0.5) col = vec3(0.55, 0.95, 0.65);
          else { col = vec3(0.0); a = 0.75; }
        } else {
          bool frozen = vData.y > 0.5;
          bool burning = vData.z > 0.5;
          float capW = (frozen || burning) ? 0.2 : 0.0;
          if (p.x < bw + capW) {
            // status cap: ice blue (frozen), orange (burning), split if both
            col = frozen && (!burning || vUv.y > 0.5) ? vec3(0.6, 0.85, 1.0) : vec3(1.0, 0.5, 0.1);
          } else {
            float x = (p.x - bw - capW) / (SIZE.x - 2.0 * bw - capW);
            // team-colored fill; the empty part is dark so the length reads at a glance
            col = x <= vData.x ? vColor : vec3(0.035, 0.04, 0.05);
            a = x <= vData.x ? 0.95 : 0.85;
          }
        }
        gl_FragColor = vec4(col, a);
      }
    `,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
}

/**
 * Name labels: `aRect` = atlas uv rect (u0, v0, u1, v1), `aSize` = quad
 * size in meters, `aColor` = tint (the atlas text is white). `occluded`:
 * depth-tested (enemy names stay hidden behind walls).
 */
export function overheadNameMaterial(atlas: THREE.Texture, occluded: boolean): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { map: { value: atlas } },
    vertexShader: /* glsl */ `
      ${billboard}
      attribute vec4 aRect;
      attribute vec2 aSize;
      attribute vec3 aColor;
      varying vec2 vUv;
      varying vec3 vColor;
      void main() {
        vUv = mix(aRect.xy, aRect.zw, uv);
        vColor = aColor;
        gl_Position = billboard(position.xy * aSize, ${(BAR_H * 0.75).toFixed(3)});
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D map;
      varying vec2 vUv;
      varying vec3 vColor;
      void main() {
        vec4 t = texture2D(map, vUv);
        if (t.a < 0.03) discard;
        gl_FragColor = vec4(t.rgb * vColor, t.a);
      }
    `,
    transparent: true,
    depthTest: occluded,
    depthWrite: false,
    toneMapped: false,
  });
}
