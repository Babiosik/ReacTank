import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createDefaultConfig, PATTERN_ATLAS_SIZE, type AtlasLayout } from '@tanks/shared';
import { MaterialFactory } from '../src/render/MaterialFactory';
import { buildHullGeometry, buildTurretGeometry, tankPalette } from '../src/render/models';
import { paintUniformsOf } from '../src/render/paintShader';
import { QUALITY_PRESETS } from '../src/render/quality';
import { surfaceOf, type SurfaceSet } from '../src/render/surfaceShader';
import type { TextureStore } from '../src/render/textures';

const config = createDefaultConfig();

/** TextureStore stand-in (no DOM here): counts what gets built. */
class FakeTextures {
  atlas: THREE.DataTexture | null = null;
  built = 0;
  released = 0;
  paintAtlas(): THREE.DataTexture {
    this.built++;
    this.atlas ??= new THREE.DataTexture(new Uint8Array(PATTERN_ATLAS_SIZE * PATTERN_ATLAS_SIZE * 4), PATTERN_ATLAS_SIZE, PATTERN_ATLAS_SIZE);
    return this.atlas;
  }
  releasePaint(): void {
    this.released++;
    this.atlas = null;
  }
  releaseHeavy(): void {}
  normalMap(): THREE.Texture {
    return new THREE.Texture();
  }
  /** Stage 11 atlases: what was asked for (no loading here). */
  surfaces = new Map<string, SurfaceSet>();
  surface(layout: AtlasLayout, cell: number, normals: boolean): SurfaceSet {
    const key = `${layout.stem}-${cell}`;
    let s = this.surfaces.get(key);
    if (!s) this.surfaces.set(key, (s = { layout, cell, albedo: { value: null }, normal: { value: null }, on: { value: 0 }, normalOn: { value: 0 } }));
    if (normals) s.normal.value ??= new THREE.Texture();
    return s;
  }
  releaseSurfaces(keepCell: number, normals: boolean): void {
    for (const [k, s] of this.surfaces) {
      if (s.cell !== keepCell) this.surfaces.delete(k);
      else if (!normals) s.normal.value = null;
    }
  }
}

function tank(factory: MaterialFactory) {
  const hull = factory.bind(new THREE.Mesh(), 'tank', { unique: true });
  factory.setPaint(hull, config.paints.vyshyvanka!);
  return hull;
}

describe('tank paint materials', () => {
  it('low: vertex colors only, the pattern atlas is never built', () => {
    const tex = new FakeTextures();
    const f = new MaterialFactory(QUALITY_PRESETS.low, tex as unknown as TextureStore);
    const hull = tank(f);
    f.setPaint(hull, config.paints.kupala!);
    expect(tex.built).toBe(0);
    expect(hull.material).toBeInstanceOf(THREE.MeshLambertMaterial);
    expect(paintUniformsOf(hull.material as THREE.Material)).toBeNull();
  });

  it('medium+: the pattern comes from the shared atlas; a new paint changes uniforms, not the program', () => {
    const tex = new FakeTextures();
    const f = new MaterialFactory(QUALITY_PRESETS.medium, tex as unknown as TextureStore);
    const a = tank(f);
    const b = tank(f);
    const ma = a.material as THREE.Material;
    const u = paintUniformsOf(ma)!;
    expect(u.paintAtlas.value).toBe(tex.atlas);
    expect(u.paintOn.value).toBe(1);
    expect(u.paintC2.value.getHex()).toBe(new THREE.Color().setHex(config.paints.vyshyvanka!.accent).getHex());
    // one shared program for every paint
    expect(ma.customProgramCacheKey()).toBe((b.material as THREE.Material).customProgramCacheKey());
    f.setPaint(a, { ...config.paints.kalyna!, pattern: 'none' }); // pattern 'none': plain vertex colors
    expect(u.paintOn.value).toBe(0);
    expect(a.material).toBe(ma);
    f.setPaint(a, config.paints.dnipro!);
    expect(u.paintScale.value).toBe(config.paints.dnipro!.patternScale);
  });

  it('going down to low drops the atlas and keeps the paint for the next rebuild', () => {
    const tex = new FakeTextures();
    const f = new MaterialFactory(QUALITY_PRESETS.high, tex as unknown as TextureStore);
    const hull = tank(f);
    f.rebuild(QUALITY_PRESETS.low, null);
    expect(tex.released).toBe(1);
    expect(tex.atlas).toBeNull();
    const built = tex.built;
    f.rebuild(QUALITY_PRESETS.medium, null);
    expect(tex.built).toBeGreaterThan(built);
    expect(paintUniformsOf(hull.material as THREE.Material)!.paintC0.value.getHex()).toBe(new THREE.Color().setHex(config.paints.vyshyvanka!.primary).getHex());
  });

  it('texture atlases: none on low, 256 cells on medium, 512 + normals on high; dropped going down', () => {
    const tex = new FakeTextures();
    const low = new MaterialFactory(QUALITY_PRESETS.low, tex as unknown as TextureStore);
    const ground = low.bind(new THREE.Mesh(), 'solid');
    tank(low);
    expect(tex.surfaces.size).toBe(0);
    expect(surfaceOf(ground.material as THREE.Material)).toBeNull();

    low.rebuild(QUALITY_PRESETS.medium, null);
    expect([...tex.surfaces.keys()].sort()).toEqual(['env-256', 'tank-256']);
    const s = surfaceOf(ground.material as THREE.Material)!;
    expect(s.layout.stem).toBe('env');
    expect(s.normal.value).toBeNull();

    low.rebuild(QUALITY_PRESETS.high, null);
    expect([...tex.surfaces.keys()].sort()).toEqual(['env-512', 'tank-512']);
    expect(surfaceOf(ground.material as THREE.Material)!.normal.value).not.toBeNull();

    low.rebuild(QUALITY_PRESETS.low, null);
    expect(tex.surfaces.size).toBe(0);
  });

  it('geometry: every tank / map vertex has a texture layer; team band and mod stripes stay plain', () => {
    const pal = tankPalette(config.paints.kalyna!, 'red');
    const turret = buildTurretGeometry(pal, 'kotyhoroshko', config.weapons.kotyhoroshko!.muzzleLength, 3);
    const hull = buildHullGeometry(pal, 'tur', config.hulls.tur!);
    for (const g of [hull, turret]) expect(g.getAttribute('surf').count).toBe(g.getAttribute('position').count);
    const codes = (g: THREE.BufferGeometry) => new Set(Array.from(g.getAttribute('surf').array as Float32Array).filter((_, i) => i % 3 === 0));
    expect(codes(hull)).toEqual(new Set([1, 2, 3])); // hull metal (painted armor), tread, rubber (track flanks)
    expect(codes(turret).has(4)).toBe(true); // dark metal barrel
    expect(codes(turret).has(0)).toBe(true); // team band / stripes
  });

  it('geometry: painted parts carry paintShade, tracks / barrel / team band do not; low colors = paint colors', () => {
    const pal = tankPalette(config.paints.kalyna!, 'red');
    expect(pal.hull).toBe(config.paints.kalyna!.primary);
    expect(pal.hullDark).toBe(config.paints.kalyna!.secondary);
    expect(pal.mark).not.toBe(tankPalette(config.paints.kalyna!, 'blue').mark);
    const hull = buildHullGeometry(pal, 'kharakternyk', config.hulls.kharakternyk!);
    const turret = buildTurretGeometry(pal, 'perun', config.weapons.perun!.muzzleLength, 2);
    for (const g of [hull, turret]) {
      const s = g.getAttribute('paintShade');
      expect(s.count).toBe(g.getAttribute('position').count);
      const values = new Set(Array.from(s.array as Float32Array));
      expect(values.has(0)).toBe(true);
      expect([...values].some((v) => v > 0)).toBe(true);
    }
  });
});
