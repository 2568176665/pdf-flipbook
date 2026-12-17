import { describe, expect, it } from 'vitest';
import { advancePage, pageExtents, setTurnTarget, stepTurn } from '../../src/engine/stepTurn';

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

describe('cover projection', () => {
  const cover = { visible: true, progress: 0 };
  const rest = { visible: true, progress: 0 };

  it('recenters smoothly without a left shadow before the cover crosses vertical', () => {
    const pages = [cover, rest, { visible: false, progress: 1 }];
    expect(pageExtents(pages, false)).toEqual({ left: 0, right: 1, shift: -0.5 });
    cover.progress = 0.45;
    expect(pageExtents(pages, false).shift).toBeGreaterThan(-0.5);
    expect(pageExtents(pages, false).left).toBe(0);
    cover.progress = 0.75;
    expect(pageExtents(pages, false).left).toBeCloseTo(Math.SQRT1_2);
    cover.progress = 1;
    expect(pageExtents(pages, false)).toEqual({ left: 1, right: 1, shift: 0 });
    expect(pageExtents(pages, true)).toEqual({ left: 0, right: 1, shift: -0.5 });
  });

  it('keeps the same automatic turn timing at different frame rates', () => {
    const a = { progress: 0, targetProgress: 1, velocity: 0, elapsed: 0 };
    const b = { ...a };
    for (let i = 0; i < 15; i++) advancePage(a, 0.7, 1 / 60);
    for (let i = 0; i < 5; i++) advancePage(b, 0.7, 1 / 20);
    expect(a.progress).toBeCloseTo(b.progress, 8);
    expect(a.progress).toBeCloseTo(0.5, 1);
    expect(advancePage(a, 0.7, 0.46)).toBe(false);
    expect(a.progress).toBe(1);
  });
});

it('keeps position and velocity when reversing an automatic turn or releasing a drag', () => {
  const sheet = { progress: 0, targetProgress: 0, velocity: 0, elapsed: undefined as number | undefined };
  setTurnTarget(sheet, 1, true);
  expect(sheet.elapsed).toBe(0);
  advancePage(sheet, 0.7, 0.2);
  const progress = sheet.progress;
  setTurnTarget(sheet, 0, true);
  expect(sheet.elapsed).toBeUndefined();
  expect(sheet.progress).toBe(progress);
  sheet.velocity = 1.2;
  setTurnTarget(sheet, 1, true);
  expect(sheet.velocity).toBe(1.2);
  expect(sheet.elapsed).toBeUndefined();
  setTurnTarget(sheet, 0, false);
  expect(sheet.progress).toBe(0);
  expect(sheet.velocity).toBe(0);
});
