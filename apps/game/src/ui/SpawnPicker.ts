import { mapThumbnail, NEUTRAL_TEAM_COLOR, SPAWN_BASE, TEAM_COLORS, type HullConfig, type MapData, type SpawnOption } from '@tanks/shared';

/** Longest side of the scheme, CSS px. */
const SIZE = 210;
/** A click picks the place within this many px. */
const HIT_PX = 18;
const UNAVAILABLE = '#7d7d7d';

/**
 * Control points respawn place picker (stage 16b): while the own tank is
 * dead, a compact top view of the map with the base and the own points
 * (attacked ones grey, not pickable); the picked one is ringed. A click or
 * Q / E (BattleSession) picks; nothing here delays the respawn. Redraws only
 * when what it shows changes.
 */
export class SpawnPicker {
  readonly el: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly title: HTMLElement;
  private thumb: HTMLCanvasElement | null = null;
  private worldW = 1;
  private worldH = 1;
  private cw = SIZE;
  private ch = SIZE;
  private options: readonly SpawnOption[] = [];
  private key = '';
  /** A place was clicked (its choice). */
  onPick: (choice: number) => void = () => {};

  constructor(parent: HTMLElement) {
    this.el = document.createElement('div');
    this.el.className = 'hud-spawn';
    this.el.hidden = true;
    this.el.innerHTML = '<div class="hud-spawn-title"></div><canvas></canvas><div class="hud-spawn-hint"><b>Q</b> / <b>E</b> або клік — місце появи</div>';
    this.title = this.el.querySelector('.hud-spawn-title')!;
    this.canvas = this.el.querySelector('canvas')!;
    this.canvas.addEventListener('click', (e) => this.click(e));
    parent.appendChild(this.el);
  }

  /** The map of the round (null: no picture, markers on a plain background). */
  setMap(map: MapData | undefined, hulls: Record<string, HullConfig>): void {
    this.thumb = null;
    this.key = '';
    if (!map) return;
    this.worldW = map.width * map.cellSize;
    this.worldH = map.height * map.cellSize;
    const k = SIZE / Math.max(this.worldW, this.worldH);
    this.cw = Math.round(this.worldW * k);
    this.ch = Math.round(this.worldH * k);
    try {
      const t = mapThumbnail(map, hulls);
      const c = document.createElement('canvas');
      c.width = t.width;
      c.height = t.height;
      const ctx = c.getContext('2d');
      if (!ctx) return;
      const img = ctx.createImageData(t.width, t.height);
      img.data.set(t.rgba);
      ctx.putImageData(img, 0, 0);
      this.thumb = c;
    } catch {
      // no canvas (tests): markers only
    }
  }

  /** Shows / hides the picker; `picked` = the choice shown as picked, `seconds` = time to the respawn. */
  update(visible: boolean, options: readonly SpawnOption[], picked: number, team: number, seconds: number): void {
    if (!visible) {
      if (!this.el.hidden) this.el.hidden = true;
      this.key = '';
      return;
    }
    this.el.hidden = false;
    this.options = options;
    const key = `${picked}|${team}|${seconds}|${options.map((o) => `${o.choice}${o.available ? '' : 'x'}`).join(',')}`;
    if (key === this.key) return;
    this.key = key;
    const picked0 = options.find((o) => o.choice === picked);
    const where = !picked0 || picked0.choice === SPAWN_BASE ? 'база' : `точка ${picked0.letter}`;
    this.title.textContent = seconds > 0 ? `Поява через ${seconds} с · ${where}` : `Поява · ${where}`;
    this.draw(picked, team);
  }

  private toPx(x: number, y: number): [number, number] {
    return [(x / this.worldW) * this.cw, (y / this.worldH) * this.ch];
  }

  private draw(picked: number, team: number): void {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const c = this.canvas;
    if (c.width !== this.cw * dpr || c.height !== this.ch * dpr) {
      c.width = this.cw * dpr;
      c.height = this.ch * dpr;
      c.style.width = `${this.cw}px`;
      c.style.height = `${this.ch}px`;
    }
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, this.cw, this.ch);
    if (this.thumb) {
      ctx.imageSmoothingEnabled = false;
      ctx.globalAlpha = 0.8;
      ctx.drawImage(this.thumb, 0, 0, this.cw, this.ch);
      ctx.globalAlpha = 1;
    } else {
      ctx.fillStyle = 'rgba(30, 40, 30, 0.8)';
      ctx.fillRect(0, 0, this.cw, this.ch);
    }
    const own = TEAM_COLORS[team] ?? NEUTRAL_TEAM_COLOR;
    ctx.font = 'bold 12px system-ui, "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const o of this.options) {
      const [x, y] = this.toPx(o.x, o.y);
      const color = o.available ? own : UNAVAILABLE;
      ctx.lineWidth = 2;
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.85)';
      ctx.fillStyle = color;
      ctx.beginPath();
      if (o.choice === SPAWN_BASE) ctx.rect(x - 9, y - 9, 18, 18);
      else ctx.arc(x, y, 9, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#10140f';
      ctx.fillText(o.choice === SPAWN_BASE ? 'Б' : o.letter, x, y + 0.5);
      if (o.choice === picked) {
        ctx.lineWidth = 3;
        ctx.strokeStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(x, y, 14, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
  }

  private click(e: MouseEvent): void {
    const r = this.canvas.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * this.cw;
    const py = ((e.clientY - r.top) / r.height) * this.ch;
    let best: SpawnOption | null = null;
    let bestD = HIT_PX;
    for (const o of this.options) {
      if (!o.available) continue;
      const [x, y] = this.toPx(o.x, o.y);
      const d = Math.hypot(x - px, y - py);
      if (d < bestD) {
        best = o;
        bestD = d;
      }
    }
    if (best) this.onPick(best.choice);
  }

  dispose(): void {
    this.el.remove();
  }
}
