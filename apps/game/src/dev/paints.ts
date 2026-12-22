import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { createDefaultConfig, PATTERN_ATLAS_SIZE, PATTERN_CELL, PATTERN_PAD, PATTERN_TILE, patternTile } from '@tanks/shared';
import { MaterialFactory } from '../render/MaterialFactory';
import { buildHullGeometry, buildTurretGeometry, tankPalette, turretX, turretY } from '../render/models';
import { QUALITY_PRESETS, type QualityLevel } from '../render/quality';
import { TextureStore } from '../render/textures';

/**
 * Dev sheet `paints.html` (served by `vite`, not part of the build): every
 * paint on three different hulls / turrets, medium preset by default
 * (`?preset=high`), 3/4 view. `scripts/paints-check.mjs` screenshots it into
 * docs/paints-check.png to compare the pattern mapping before / after a change.
 *
 * `?candidates`: Stable Diffusion seed candidates instead (dev-data/paint-candidates.json, written by
 * tools/textures/paint-candidates.mjs): one group per candidate mask, on two hulls; the candidate is
 * written into its paint's atlas cell right before that group is drawn.
 */
interface Candidate { paint: string; label: string; mask: string }
const params = new URLSearchParams(location.search);
const preset = (params.get('preset') ?? 'medium') as QualityLevel;
const candidates: Candidate[] | null = params.has('candidates') ? await (await fetch('/dev-data/paint-candidates.json')).json() : null;
const config = createDefaultConfig();
const TANKS = [
  ['vovkulaka', 'kotyhoroshko'],
  ['kharakternyk', 'zmii'],
  ['velet', 'perun'],
]
  .filter(([h, w]) => config.hulls[h!] && config.weapons[w!])
  .slice(0, candidates ? 2 : 3) as [string, string][];
const groups = candidates
  ? candidates.map((c) => ({ paint: config.paints[c.paint]!, label: `${config.paints[c.paint]!.name} ${c.label}`, mask: c.mask }))
  : Object.values(config.paints).map((p) => ({ paint: p, label: `${p.name} · ${p.pattern} · ×${p.patternScale}`, mask: null }));
const paints = groups.map((g) => g.paint);
const CELL_W = 190;
const CELL_H = 140;
const LABEL_H = 20;
const PER_ROW = candidates ? 4 : 3; // groups per sheet row
const GROUP_W = CELL_W * TANKS.length + 16;
const W = GROUP_W * PER_ROW;
const H = Math.ceil(paints.length / PER_ROW) * (CELL_H + LABEL_H);

const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(1);
renderer.setSize(W, H);
renderer.setClearColor(0xc9d0d8);
const sheet = document.getElementById('sheet')!;
sheet.appendChild(renderer.domElement);

const textures = new TextureStore();
const factory = new MaterialFactory(QUALITY_PRESETS[preset], textures);
const scene = new THREE.Scene();
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;
scene.add(new THREE.HemisphereLight(0xffffff, 0x667788, 0.8));
const sun = new THREE.DirectionalLight(0xffffff, 2);
sun.position.set(4, 8, 6);
scene.add(sun);
const cam = new THREE.PerspectiveCamera(30, CELL_W / CELL_H, 0.1, 100);

function tank(hullId: string, weaponId: string, paintId: string): THREE.Group {
  const paint = config.paints[paintId]!;
  const pal = tankPalette(paint, 'blue');
  const hull = config.hulls[hullId]!;
  const g = new THREE.Group();
  const h = factory.bind(new THREE.Mesh(buildHullGeometry(pal, hullId, hull)), 'tank', { unique: true });
  const t = factory.bind(new THREE.Mesh(buildTurretGeometry(pal, weaponId, config.weapons[weaponId]!.muzzleLength, 0)), 'tank', { unique: true });
  t.position.set(turretX(hull), turretY(hull), 0);
  t.rotation.y = 0.5;
  factory.setPaint(h, paint);
  factory.setPaint(t, paint);
  g.add(h, t);
  return g;
}

const cells = paints.flatMap((p, i) =>
  TANKS.map(([hullId, weaponId], j) => {
    const x = (i % PER_ROW) * GROUP_W + j * CELL_W;
    const yTop = Math.floor(i / PER_ROW) * (CELL_H + LABEL_H) + LABEL_H;
    return { obj: tank(hullId, weaponId, p.id), x, yTop, span: config.hulls[hullId]!.length * 0.62, group: i };
  }),
);

/** Writes a candidate mask (2 bits / px, base64, as in sdMasks.ts) into its paint's atlas cell. */
function applyMask(i: number): void {
  const g = groups[i]!;
  if (!g.mask) return;
  const bytes = Uint8Array.from(atob(g.mask), (ch) => ch.charCodeAt(0));
  const tex = textures.paintAtlas();
  const data = tex.image.data as Uint8Array;
  const { col, row } = patternTile(g.paint.pattern);
  const mod = (a: number) => ((a % PATTERN_TILE) + PATTERN_TILE) % PATTERN_TILE;
  for (let y = 0; y < PATTERN_CELL; y++) {
    for (let x = 0; x < PATTERN_CELL; x++) {
      const k = mod(y - PATTERN_PAD) * PATTERN_TILE + mod(x - PATTERN_PAD);
      const c = Math.min(2, (bytes[k >> 2]! >> ((k & 3) * 2)) & 3);
      const o = ((row * PATTERN_CELL + y) * PATTERN_ATLAS_SIZE + col * PATTERN_CELL + x) * 4;
      data[o] = c === 0 ? 255 : 0;
      data[o + 1] = c === 1 ? 255 : 0;
      data[o + 2] = c === 2 ? 255 : 0;
    }
  }
  tex.needsUpdate = true;
}
groups.forEach((g, i) => {
  const el = document.createElement('div');
  el.className = 'label';
  el.textContent = g.label;
  el.style.left = `${(i % PER_ROW) * GROUP_W + 6}px`;
  el.style.top = `${Math.floor(i / PER_ROW) * (CELL_H + LABEL_H) + 2}px`;
  sheet.appendChild(el);
});

function draw(): void {
  renderer.setScissorTest(true);
  renderer.autoClear = false;
  renderer.setScissor(0, 0, W, H);
  renderer.setViewport(0, 0, W, H);
  renderer.clear();
  let applied = -1;
  for (const c of cells) {
    if (candidates && c.group !== applied) applyMask((applied = c.group));
    scene.add(c.obj);
    const y = H - c.yTop - CELL_H;
    renderer.setScissor(c.x, y, CELL_W, CELL_H);
    renderer.setViewport(c.x, y, CELL_W, CELL_H);
    const d = c.span * 3.4;
    cam.position.set(d * 0.6, d * 0.5, d * 0.65);
    cam.lookAt(0, 0.9, 0);
    renderer.render(scene, cam);
    scene.remove(c.obj);
  }
}

// the tank surface atlas (WebP) loads in the background: redraw until it is on, then report ready
const start = performance.now();
function tick(): void {
  draw();
  const surf = performance.now() - start > 2500;
  if (surf) document.body.dataset.ready = '1';
  else requestAnimationFrame(tick);
}
tick();
