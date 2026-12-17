import { describe, expect, it, vi } from 'vitest';
import { RafLoop } from '../../src/engine/rafLoop';

describe('RafLoop', () => {
  it('clamps delta time and stops when tick handler returns false', () => {
    let rafCallback: FrameRequestCallback | undefined;
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafCallback = cb;
      return 1;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

    const deltas: number[] = [];
    let ticks = 0;
    const loop = new RafLoop((dt) => {
      deltas.push(dt);
      ticks++;
      return ticks < 2;
    }, 0.05);

    loop.requestFrame();
    expect(loop.isRunning()).toBe(true);

    const invokeRaf = (t: number) => {
      rafCallback?.(t);
    };
    invokeRaf(100);
    // Simulate huge 500ms frame spike (tab backgrounded) -> must clamp to 0.05s
    invokeRaf(600);

    expect(deltas.length).toBe(2);
    expect(deltas[1]).toBe(0.05);
    expect(loop.isRunning()).toBe(false);

    loop.dispose();
    vi.restoreAllMocks();
  });
});
