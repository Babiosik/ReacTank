import { STEP_MS } from '@tanks/shared';

const MAX_STEPS_PER_FRAME = 5;

/**
 * Fixed-timestep simulation (30 Hz) with variable-rate rendering.
 * `frame(alpha)` receives the interpolation factor between the last two ticks.
 */
export class FixedLoop {
  private acc = 0;
  private last = 0;
  private raf = 0;

  constructor(
    private readonly step: () => void,
    private readonly frame: (alpha: number, dtSec: number, nowMs: number) => void,
  ) {}

  start(): void {
    this.last = performance.now();
    const tick = (now: number) => {
      this.raf = requestAnimationFrame(tick);
      const delta = Math.min(now - this.last, 250);
      this.last = now;
      this.acc += delta;
      let steps = 0;
      while (this.acc >= STEP_MS && steps < MAX_STEPS_PER_FRAME) {
        this.step();
        this.acc -= STEP_MS;
        steps++;
      }
      // Too slow to keep up: drop the backlog rather than spiral.
      if (steps === MAX_STEPS_PER_FRAME) this.acc = 0;
      this.frame(this.acc / STEP_MS, delta / 1000, now);
    };
    this.raf = requestAnimationFrame(tick);
  }

  stop(): void {
    cancelAnimationFrame(this.raf);
  }
}
