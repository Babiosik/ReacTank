/**
 * Measures FPS in windows and adjusts quality:
 *  1) lowers render scale in 0.1 steps down to `minScale`;
 *  2) if still slow at min scale, asks for the next lower preset;
 *  3) slowly raises render scale back when there is headroom.
 * Presets are never raised automatically (vsync hides real headroom).
 */
export interface AutoQualityActions {
  setScale(scale: number): void;
  downgrade(): boolean;
}

export class AutoQuality {
  enabled = true;
  targetFps = 30;
  minScale = 0.6;
  scale = 1;
  fps = 0;
  frameMs = 0;

  private frames = 0;
  private windowStart = 0;
  private sumMs = 0;
  private cooldownUntil = 0;
  private goodWindows = 0;

  constructor(private readonly actions: AutoQualityActions) {}

  /** Ignore measurements for a while (after preset switch: shader compile hitches). */
  hold(nowMs: number, ms = 2500): void {
    this.cooldownUntil = nowMs + ms;
    this.reset(nowMs);
  }

  private reset(nowMs: number): void {
    this.frames = 0;
    this.sumMs = 0;
    this.windowStart = nowMs;
  }

  sample(nowMs: number, dtMs: number): void {
    if (this.windowStart === 0) this.windowStart = nowMs;
    this.frames++;
    this.sumMs += dtMs;
    const elapsed = nowMs - this.windowStart;
    if (elapsed < 1000) return;

    this.fps = (this.frames * 1000) / elapsed;
    this.frameMs = this.sumMs / this.frames;
    const hidden = typeof document !== 'undefined' && document.hidden;
    const stale = elapsed > 3000;
    this.reset(nowMs);
    if (!this.enabled || hidden || stale || nowMs < this.cooldownUntil) return;

    if (this.fps < this.targetFps - 2) {
      this.goodWindows = 0;
      if (this.scale > this.minScale + 1e-3) {
        this.scale = Math.max(this.minScale, Math.round((this.scale - 0.1) * 10) / 10);
        this.actions.setScale(this.scale);
      } else if (this.actions.downgrade()) {
        this.scale = 1;
        this.actions.setScale(1);
      }
      this.cooldownUntil = nowMs + 1500;
    } else if (this.fps > this.targetFps * 1.8 && this.scale < 1) {
      if (++this.goodWindows >= 3) {
        this.goodWindows = 0;
        this.scale = Math.min(1, Math.round((this.scale + 0.1) * 10) / 10);
        this.actions.setScale(this.scale);
        this.cooldownUntil = nowMs + 1500;
      }
    } else {
      this.goodWindows = 0;
    }
  }
}
