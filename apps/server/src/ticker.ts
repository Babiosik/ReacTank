/**
 * Drift-free fixed-rate loop: tick N is due at start + N * stepMs, and every
 * wake-up runs all ticks that are due (a time accumulator against an absolute
 * schedule), so timer jitter never accumulates into drift. If the process
 * stalls for longer than `maxCatchUp` ticks, the schedule is rebased instead
 * of fast-forwarding the match.
 */
export class FixedTicker {
  private startMs = 0;
  private ticks = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Ticks dropped because the process fell too far behind. */
  skipped = 0;

  constructor(
    private readonly stepMs: number,
    private readonly onTick: () => void,
    private readonly maxCatchUp = 10,
    private readonly now: () => number = () => performance.now(),
  ) {}

  get running(): boolean {
    return this.timer !== null;
  }

  start(): void {
    if (this.timer) return;
    this.startMs = this.now();
    this.ticks = 0;
    this.schedule();
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private schedule(): void {
    const due = this.startMs + (this.ticks + 1) * this.stepMs;
    this.timer = setTimeout(this.loop, Math.max(0, due - this.now()));
  }

  private readonly loop = (): void => {
    const now = this.now();
    let n = 0;
    while (now >= this.startMs + (this.ticks + 1) * this.stepMs) {
      this.onTick();
      this.ticks++;
      if (++n >= this.maxCatchUp) {
        const behind = Math.floor((now - this.startMs) / this.stepMs) - this.ticks;
        if (behind > 0) {
          this.skipped += behind;
          this.startMs += behind * this.stepMs;
        }
        break;
      }
    }
    if (this.timer) this.schedule();
  };
}
