import { describe, expect, it } from 'vitest';
import {
  advancePage,
  fitPageContentRect,
  getAdjacentPage,
  getNextDocumentSpreadPage,
  getRestingProgressForSheet,
  getSheetFacePages,
  getSheetWindow,
  getTotalSheets,
  isInsideSheetPool,
  pageExtents,
  setTurnTarget,
  stepTurn,
} from '../../src/engine/stepTurn';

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

describe('shared navigation and sheet rules', () => {
  it('stops on the final spread of an odd-page document', () => {
    expect(getAdjacentPage(38, 39, 'double', 'ltr', true)).toBe(38);
    expect(getAdjacentPage(39, 39, 'double', 'ltr', true)).toBe(39);
    expect(getAdjacentPage(38, 39, 'double', 'ltr', false)).toBe(36);
    expect(getAdjacentPage(1, 39, 'double', 'ltr', true)).toBe(3);
    expect(getAdjacentPage(2, 39, 'double', 'ltr', true)).toBe(4);
    expect(getAdjacentPage(38, 39, 'single', 'ltr', true)).toBe(39);
    expect(getAdjacentPage(39, 39, 'single', 'ltr', true)).toBe(39);
  });

  it('steps in physical direction for RTL and advances document order for autoplay', () => {
    expect(getAdjacentPage(6, 12, 'double', 'rtl', true)).toBe(4);
    expect(getAdjacentPage(1, 12, 'double', 'rtl', true)).toBe(1);
    expect(getAdjacentPage(1, 12, 'double', 'rtl', false)).toBe(2);
    expect(getNextDocumentSpreadPage(1, 12, 'double')).toBe(2);
    expect(getNextDocumentSpreadPage(4, 12, 'double')).toBe(6);
    expect(getNextDocumentSpreadPage(10, 12, 'double')).toBe(12);
    expect(getNextDocumentSpreadPage(12, 12, 'double')).toBe(1);
    expect(getNextDocumentSpreadPage(39, 39, 'double')).toBe(1);
    expect(getNextDocumentSpreadPage(2, 4, 'single')).toBe(3);
  });

  it('assigns RTL physical faces so the cover shows page 1 and spreads stay consecutive', () => {
    expect(getSheetFacePages(0, 'double', 8, 'ltr')).toEqual({ frontPage: 1, backPage: 2 });
    expect(getSheetFacePages(0, 'double', 8, 'rtl')).toEqual({ frontPage: 2, backPage: 1 });
    expect(getRestingProgressForSheet(0, 0, 'double', 'rtl')).toBe(1);
    expect(getRestingProgressForSheet(0, 1, 'double', 'rtl')).toBe(0);
    expect(getRestingProgressForSheet(1, 1, 'double', 'rtl')).toBe(1);
    expect(getSheetFacePages(1, 'double', 5, 'rtl')).toEqual({ frontPage: 4, backPage: 3 });
    expect(getSheetFacePages(2, 'double', 5, 'ltr')).toEqual({ frontPage: 5, backPage: 0 });
    expect(getTotalSheets(5, 'double')).toBe(3);
    expect(getTotalSheets(5, 'single')).toBe(5);
    expect(getSheetWindow(1, 4, 5)).toEqual([0, 1, 2, 3]);
    expect(isInsideSheetPool(0, 3, 7)).toBe(true);
    expect(isInsideSheetPool(6, 3, 7)).toBe(true);
    expect(isInsideSheetPool(-1, 3, 7)).toBe(false);
    expect(isInsideSheetPool(7, 3, 7)).toBe(false);
    expect(isInsideSheetPool(1, 3, 0)).toBe(false);
  });

  it('fits each page into the same letterboxed content rectangle', () => {
    expect(fitPageContentRect(400, 600, 0.5)).toEqual({
      x: 50, y: 0, width: 300, height: 600,
    });
    expect(fitPageContentRect(400, 600, 2)).toEqual({
      x: 0, y: 200, width: 400, height: 200,
    });
    expect(fitPageContentRect(400, 600, Number.NaN)).toEqual({
      x: 0, y: (600 - 400 / 0.707) / 2, width: 400, height: 400 / 0.707,
    });
  });
});
