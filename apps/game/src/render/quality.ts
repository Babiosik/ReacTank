export type QualityLevel = 'low' | 'medium' | 'high' | 'ultra';

export const QUALITY_ORDER: readonly QualityLevel[] = ['low', 'medium', 'high', 'ultra'];

export interface QualityPreset {
  level: QualityLevel;
  /** lambert = cheap per-vertex-ish lighting; standard = PBR. */
  materials: 'lambert' | 'standard';
  envMap: boolean;
  normalMaps: boolean;
  /** Texture atlas cell size (stage 11, S/texture/layout.ts): 0 = no textures (low), 256 medium, 512 high+. */
  textureCell: 0 | 256 | 512;
  shadows: 'blob' | 'directional' | 'csm';
  shadowMapSize: number;
  ssao: boolean;
  bloom: boolean;
  smaa: boolean;
  /** Native MSAA; changing it recreates the WebGL context. */
  antialias: boolean;
  /** Size of the pre-allocated point-light pool (fixed per preset to avoid shader recompiles). */
  dynamicLights: number;
  maxPixelRatio: number;
  /** Caps the internal render height (e.g. 720p on low). */
  maxRenderHeight: number;
  toneMapping: boolean;
}

export const QUALITY_PRESETS: Record<QualityLevel, QualityPreset> = {
  low: {
    level: 'low',
    materials: 'lambert',
    envMap: false,
    normalMaps: false,
    textureCell: 0,
    shadows: 'blob',
    shadowMapSize: 0,
    ssao: false,
    bloom: false,
    smaa: false,
    antialias: false,
    dynamicLights: 0,
    maxPixelRatio: 1,
    maxRenderHeight: 720,
    toneMapping: false,
  },
  medium: {
    level: 'medium',
    materials: 'standard',
    envMap: true,
    normalMaps: false,
    textureCell: 256,
    shadows: 'directional',
    shadowMapSize: 1024,
    ssao: false,
    bloom: false,
    smaa: false,
    antialias: true,
    dynamicLights: 0,
    maxPixelRatio: 1,
    maxRenderHeight: 1080,
    toneMapping: true,
  },
  high: {
    level: 'high',
    materials: 'standard',
    envMap: true,
    normalMaps: true,
    textureCell: 512,
    shadows: 'csm',
    shadowMapSize: 1024,
    ssao: true,
    bloom: true,
    smaa: false,
    antialias: false,
    dynamicLights: 0,
    maxPixelRatio: 1.5,
    maxRenderHeight: 1440,
    toneMapping: true,
  },
  ultra: {
    level: 'ultra',
    materials: 'standard',
    envMap: true,
    normalMaps: true,
    textureCell: 512,
    shadows: 'csm',
    shadowMapSize: 2048,
    ssao: true,
    bloom: true,
    smaa: true,
    antialias: false,
    dynamicLights: 6,
    maxPixelRatio: 2,
    maxRenderHeight: 2160,
    toneMapping: true,
  },
};

export function needsPostprocessing(p: QualityPreset): boolean {
  return p.ssao || p.bloom || p.smaa;
}

/** Best-effort first guess from the GPU name; AutoQuality refines it by FPS. */
export function detectInitialLevel(gl: WebGLRenderingContext | WebGL2RenderingContext): QualityLevel {
  let name = '';
  try {
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    name = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? '');
  } catch {
    /* ignore */
  }
  if (/swiftshader|llvmpipe|software|basic render/i.test(name)) return 'low';
  if (/intel.*(hd|uhd)|mali|adreno|powervr|gma/i.test(name)) return 'low';
  if (/intel/i.test(name)) return 'medium';
  if (/nvidia|geforce|rtx|gtx|radeon|amd|apple/i.test(name)) return 'high';
  return 'medium';
}
