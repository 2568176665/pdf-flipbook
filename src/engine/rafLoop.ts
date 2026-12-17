export type RafTickHandler = (dtSeconds: number, nowMs: number) => boolean;

/**
 * Self-managed requestAnimationFrame loop with clamped delta time.
 * Only runs while registered handlers return `true` (active work/animation),
 * automatically sleeping at idle to avoid wasting battery/GPU cycles.
 */
export class RafLoop {
  private rafId: number | null = null;
  private lastTimeMs: number | null = null;
  private disposed = false;
  private readonly maxDeltaSeconds: number;
  private readonly tickHandler: RafTickHandler;

  constructor(tickHandler: RafTickHandler, maxDeltaSeconds = 0.05) {
    this.tickHandler = tickHandler;
    this.maxDeltaSeconds = maxDeltaSeconds;
  }

  public requestFrame(): void {
    if (this.disposed || this.rafId !== null) return;
    this.lastTimeMs = null;
    this.rafId = requestAnimationFrame(this.onFrame);
  }

  public isRunning(): boolean {
    return this.rafId !== null;
  }

  public stop(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.lastTimeMs = null;
  }

  public dispose(): void {
    this.disposed = true;
    this.stop();
  }

  private readonly onFrame = (nowMs: number): void => {
    this.rafId = null;
    if (this.disposed) return;

    const rawDt =
      this.lastTimeMs === null ? 1 / 60 : (nowMs - this.lastTimeMs) / 1000;
    this.lastTimeMs = nowMs;
    const dt = Math.min(Math.max(rawDt, 0.0001), this.maxDeltaSeconds);

    const keepRunning = this.tickHandler(dt, nowMs);
    if (keepRunning && !this.disposed) {
      this.rafId = requestAnimationFrame(this.onFrame);
    } else {
      this.lastTimeMs = null;
    }
  };
}
