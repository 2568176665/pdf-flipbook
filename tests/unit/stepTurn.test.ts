import { describe, expect, it } from 'vitest';
import { stepTurn } from '../../src/engine/stepTurn';

describe('page turn timing', () => {
  it('settles without reversing at 20 fps for a short turn', () => {
    const sheet = { progress: 0, velocity: 0, targetProgress: 1 };
    for (let i = 0; i < 12; i++) {
      const previous = sheet.progress;
      stepTurn(sheet, 7.5 / 0.18, 0.05);
      expect(sheet.progress).toBeGreaterThanOrEqual(previous);
    }
    expect(sheet.progress).toBe(1);
    expect(sheet.velocity).toBe(0);
  });

  it('preserves drag velocity and gives the same result across frame rates', () => {
    const sheet = { progress: 0.4, velocity: -1, targetProgress: 0 };
    const other = { ...sheet };
    stepTurn(sheet, 10, 0.05);
    for (let i = 0; i < 3; i++) stepTurn(other, 10, 1 / 60);
    expect(sheet.progress).toBeCloseTo(0.55 * Math.exp(-0.5), 10);
    expect(other.progress).toBeCloseTo(sheet.progress, 10);
    expect(other.velocity).toBeCloseTo(sheet.velocity, 10);
  });
});
