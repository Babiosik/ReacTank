import * as THREE from 'three';
import { createDefaultConfig, PLAYABLE_HULLS } from '@tanks/shared';
import { MaterialFactory } from '../render/MaterialFactory';
import { buildHullGeometry, buildTurretGeometry, tankPalette, turretX, turretY, type TankPalette } from '../render/models';
import { QUALITY_PRESETS } from '../render/quality';
import { TextureStore } from '../render/textures';

/**
 * Dev sheet `silhouettes.html` (served by `vite`, not part of the build): all
 * hulls (with the default turret) and all turrets, at one scale, from 3/4 and
 * from the side / top, on the low preset. `?bw` draws them black on white to
 * check that the shapes alone tell them apart. `scripts/silhouettes.mjs`
 * screenshots it into docs/.
 */
const bw = new URLSearchParams(location.search).has('bw');
const config = createDefaultConfig();
const CELL_W = 240;
const CELL_H = 190;
const LABEL_H = 22;
const hulls = [...PLAYABLE_HULLS];
const weapons = Object.keys(config.weapons);
const cols = Math.max(hulls.length, weapons.length);
const ROWS = ['Корпуси, 3/4', 'Корпуси, збоку', 'Башти, 3/4', 'Башти, згори'] as const;
const W = CELL_W * cols;
const H = (CELL_H + LABEL_H) * ROWS.length;

const BLACK: TankPalette = { hull: 0, hullDark: 0, track: 0, turret: 0, barrel: 0, mark: 0 };
const pal = bw ? BLACK : tankPalette(config.paints[Object.keys(config.paints)[0]!]!, 'blue');

const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(1);
renderer.setSize(W, H);
renderer.setClearColor(bw ? 0xffffff : 0xdde3ea);
const sheet = document.getElementById('sheet')!;
sheet.appendChild(renderer.domElement);
document.body.style.background = bw ? '#fff' : '#dde3ea';

const factory = new MaterialFactory(QUALITY_PRESETS.low, new TextureStore());
const scene = new THREE.Scene();
scene.add(new THREE.HemisphereLight(0xffffff, 0x667788, 1.6));
const sun = new THREE.DirectionalLight(0xffffff, 1.6);
sun.position.set(4, 8, 6);
scene.add(sun);

function tankObject(hullId: string | null, weaponId: string | null): THREE.Object3D {
  const g = new THREE.Group();
  const hull = hullId ? config.hulls[hullId]! : null;
  if (hull) g.add(factory.bind(new THREE.Mesh(buildHullGeometry(pal, hullId!, hull)), 'tank'));
  if (weaponId) {
    const t = factory.bind(new THREE.Mesh(buildTurretGeometry(pal, weaponId, config.weapons[weaponId]!.muzzleLength, 0)), 'tank');
    if (hull) t.position.set(turretX(hull), turretY(hull), 0);
    g.add(t);
  }
  return g;
}

const persp = new THREE.PerspectiveCamera(30, CELL_W / CELL_H, 0.1, 100);
const ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 100);

function cell(row: number, col: number, obj: THREE.Object3D, view: '34' | 'side' | 'top', span: number, label: string): void {
  scene.add(obj);
  const x = col * CELL_W;
  const yTop = row * (CELL_H + LABEL_H) + LABEL_H;
  const y = H - yTop - CELL_H;
  renderer.setScissor(x, y, CELL_W, CELL_H);
  renderer.setViewport(x, y, CELL_W, CELL_H);
  let cam: THREE.Camera;
  if (view === '34') {
    const d = span * 3.3;
    persp.position.set(d * 0.55, d * 0.42, d * 0.72);
    persp.lookAt(0, 0.9, 0);
    cam = persp;
  } else {
    const half = span * 0.62;
    const aspect = CELL_W / CELL_H;
    Object.assign(ortho, { left: -half * aspect, right: half * aspect, top: half, bottom: -half });
    if (view === 'side') {
      ortho.position.set(0, 1.1, 20);
      ortho.lookAt(0, 1.1, 0);
      Object.assign(ortho, { top: half + 0.3, bottom: -half + 0.3 });
    } else {
      ortho.position.set(0, 20, 0);
      ortho.up.set(0, 0, -1);
      ortho.lookAt(0, 0, 0);
    }
    ortho.updateProjectionMatrix();
    cam = ortho;
  }
  renderer.render(scene, cam);
  ortho.up.set(0, 1, 0);
  scene.remove(obj);
  const el = document.createElement('div');
  el.className = 'label';
  el.textContent = label;
  el.style.left = `${x + CELL_W / 2}px`;
  el.style.top = `${yTop + CELL_H - 18}px`;
  sheet.appendChild(el);
}

renderer.setScissorTest(true);
renderer.autoClear = false;
renderer.clear();
ROWS.forEach((name, r) => {
  const el = document.createElement('div');
  el.className = 'row';
  el.textContent = name;
  el.style.top = `${r * (CELL_H + LABEL_H) + 2}px`;
  sheet.appendChild(el);
});
// one scale per row group: the biggest hull / the longest turret fills its cell
const hullSpan = Math.max(...hulls.map((id) => config.hulls[id]!.length)) * 0.62;
hulls.forEach((id, i) => {
  const name = config.hulls[id]!.name;
  cell(0, i, tankObject(id, 'kotyhoroshko'), '34', hullSpan, name);
  cell(1, i, tankObject(id, 'kotyhoroshko'), 'side', hullSpan * 1.25, name);
});
weapons.forEach((id, i) => {
  const name = config.weapons[id]!.name;
  const o = tankObject(null, id);
  o.position.y = 0.6;
  cell(2, i, o, '34', 2.2, name);
  const top = tankObject(null, id);
  top.position.x = -0.8;
  cell(3, i, top, 'top', 3.2, name);
});
document.body.dataset.ready = '1';
