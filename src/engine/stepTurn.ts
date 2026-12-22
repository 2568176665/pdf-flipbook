import {
  clamp,
  getMaxSpreadIndex,
  pageToSpreadIndex,
  spreadIndexToPage,
} from './types';
import type { Direction, PageMode } from '../types/flipbook';

interface TurnState {
  progress: number;
  targetProgress: number;
  velocity: number;
  elapsed?: number;
}

export function stepTurn(sheet: TurnState, omega: number, dt: number): boolean {
  const offset = sheet.progress - sheet.targetProgress;
  if (Math.abs(offset) <= 0.001 && Math.abs(sheet.velocity) <= 0.002) {
    sheet.progress = sheet.targetProgress;
    sheet.velocity = 0;
    return false;
  }

  // Exact critically damped motion stays stable even when omega * dt exceeds 1.
  const slope = sheet.velocity + omega * offset;
  const decay = Math.exp(-omega * dt);
  const next = sheet.targetProgress + (offset + slope * dt) * decay;
  sheet.progress = clamp(next, 0, 1);
  sheet.velocity = next === sheet.progress ? (sheet.velocity - omega * slope * dt) * decay : 0;
  return true;
}

export function setTurnTarget(sheet: TurnState, target: number, animate: boolean): void {
  if (!animate) {
    sheet.progress = target;
    sheet.velocity = 0;
    sheet.elapsed = undefined;
  } else if (target !== sheet.targetProgress) {
    // A drag or an interrupted turn must keep its existing velocity.
    sheet.elapsed = sheet.progress === sheet.targetProgress && !sheet.velocity ? 0 : undefined;
  }
  sheet.targetProgress = target;
}

export function advancePage(sheet: TurnState, duration: number, dt: number): boolean {
  if (sheet.elapsed === undefined) return stepTurn(sheet, 7.5 / duration, dt);
  sheet.elapsed += dt;
  const remaining = Math.max(0, 1 - sheet.elapsed / duration) ** 1.55;
  sheet.progress = sheet.targetProgress === 1 ? 1 - remaining : remaining;
  if (remaining === 0) sheet.elapsed = undefined;
  return remaining > 0;
}

// Only the projection of paper that has crossed the spine can cast a shadow on the other side.
export function pageExtents(
  sheets: readonly { visible: boolean; progress: number }[],
  single: boolean,
  resting?: { left?: boolean; right?: boolean },
) {
  if (single) return { left: 0, right: 1, shift: -0.5 };
  let min = resting?.right ? 0 : 1;
  let max = resting?.left ? 1 : 0;
  for (const sheet of sheets) {
    if (!sheet.visible) continue;
    min = Math.min(min, sheet.progress);
    max = Math.max(max, sheet.progress);
  }
  const left = Math.max(0, -Math.cos(max * Math.PI));
  const right = Math.max(0, Math.cos(min * Math.PI));
  const shift = (centerWeight(max) - centerWeight(1 - min)) / 2;
  return { left, right, shift };
}

// Begin recentering before the cover crosses vertical, independently of its shadow.
function centerWeight(progress: number): number {
  const t = clamp((progress - 0.21) / 0.79, 0, 1);
  return (t * t * (3 - 2 * t)) ** 1.65;
}

/**
 * Pure sheet/bookkeeping calculations shared by the CSS and WebGL engines.
 * Keeping these here makes RTL face assignment, sheet pooling, spread
 * navigation and fitted page rectangles identical across both renderers.
 */

export interface SheetFacePages {
  frontPage: number;
  backPage: number;
}

export function getTotalSheets(pageCount: number, pageMode: PageMode): number {
  if (pageCount <= 0) return 0;
  if (pageMode === 'single') return pageCount;
  return Math.ceil(pageCount / 2);
}

/**
 * The physical faces of a sheet. Progress 0 exposes the front face (right
 * stack) and progress 1 exposes the back face (left stack). In RTL double-page
 * mode the cover must expose page 1 on the resting left sheet, so the two
 * pages of each sheet trade physical faces.
 */
export function getSheetFacePages(
  sheetNumber: number,
  pageMode: PageMode,
  pageCount: number,
  direction: Direction,
): SheetFacePages {
  if (pageMode === 'single') {
    const page = sheetNumber + 1;
    return {
      frontPage: page >= 1 && page <= pageCount ? page : 0,
      backPage: 0,
    };
  }
  const oddPage = sheetNumber * 2 + 1;
  const evenPage = sheetNumber * 2 + 2;
  const odd = oddPage <= pageCount ? oddPage : 0;
  const even = evenPage <= pageCount ? evenPage : 0;
  if (direction === 'rtl') {
    return { frontPage: even, backPage: odd };
  }
  return { frontPage: odd, backPage: even };
}

/**
 * Where a physical sheet rests for a given spread: progress 0 = right stack,
 * progress 1 = left stack.
 */
export function getRestingProgressForSheet(
  sheetNumber: number,
  activeSpread: number,
  pageMode: PageMode,
  direction: Direction,
): number {
  const restsOnLeft =
    pageMode === 'single'
      ? sheetNumber < activeSpread
      : direction === 'rtl'
        ? sheetNumber >= activeSpread
        : sheetNumber < activeSpread;
  return restsOnLeft ? 1 : 0;
}

/** Logical sheet indices that should be mounted around the active spread. */
export function getSheetWindow(
  activeSpread: number,
  totalSheets: number,
  poolSize: number,
): number[] {
  if (totalSheets <= 0 || poolSize <= 0) return [];
  const halfPool = Math.floor(poolSize / 2);
  const desired: number[] = [];
  for (let offset = -halfPool; offset <= poolSize - halfPool - 1; offset++) {
    const sheetNumber = activeSpread + offset;
    if (sheetNumber >= 0 && sheetNumber < totalSheets) {
      desired.push(sheetNumber);
    }
  }
  return desired;
}

/** Sheets stay animated while they remain inside the active pool window. */
export function isInsideSheetPool(
  sheetNumber: number,
  activeSpread: number,
  poolSize: number,
): boolean {
  if (poolSize <= 0) return false;
  const halfPool = Math.floor(poolSize / 2);
  return (
    sheetNumber >= activeSpread - halfPool &&
    sheetNumber <= activeSpread + poolSize - halfPool - 1
  );
}

/**
 * Move one spread in physical `next()` (forward = true) or `prev()` order.
 * In RTL, "next" moves toward earlier page numbers while `prev` moves forward
 * in document order. Spread bounds (not page equality) prevent the extra turn
 * on the final spread of an odd-page document.
 */
export function getAdjacentPage(
  currentPage: number,
  pageCount: number,
  pageMode: PageMode,
  direction: Direction,
  forward: boolean,
): number {
  if (pageCount <= 0) return currentPage;
  const page = clamp(Math.round(currentPage), 1, pageCount);
  const spread = pageToSpreadIndex(page, pageMode);
  const maxSpread = getMaxSpreadIndex(pageCount, pageMode);
  const step = forward ? 1 : -1;
  const delta = direction === 'rtl' ? -step : step;
  const targetSpread = clamp(spread + delta, 0, maxSpread);
  if (targetSpread === spread) return page;
  // Moving forward from the cover in a left-to-right double spread lands on
  // the right-hand page of pages 2-3, matching the legacy navigation target.
  if (
    pageMode === 'double' &&
    direction === 'ltr' &&
    spread === 0 &&
    targetSpread === 1 &&
    pageCount >= 3
  ) {
    return 3;
  }
  return spreadIndexToPage(targetSpread, pageMode, pageCount);
}

/**
 * Advance one spread in document order (independent of RTL visual direction),
 * wrapping from the last spread back to the first. Used by autoplay.
 */
export function getNextDocumentSpreadPage(
  currentPage: number,
  pageCount: number,
  pageMode: PageMode,
): number {
  if (pageCount <= 0) return 1;
  const page = clamp(Math.round(currentPage), 1, pageCount);
  const spread = pageToSpreadIndex(page, pageMode);
  const maxSpread = getMaxSpreadIndex(pageCount, pageMode);
  if (spread >= maxSpread) return 1;
  return spreadIndexToPage(spread + 1, pageMode, pageCount);
}

export interface ContentRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Fit a page with the given width/height aspect ratio inside a slot cell.
 * Renderers letterbox page textures inside this rect and the PDF overlay uses
 * the exact same rect for text selection and annotations.
 */
export function fitPageContentRect(
  boxWidth: number,
  boxHeight: number,
  aspectRatio: number,
): ContentRect {
  const w = Math.max(0, boxWidth);
  const h = Math.max(0, boxHeight);
  const aspect = Number.isFinite(aspectRatio) && aspectRatio > 0 ? aspectRatio : 0.707;
  let width = w;
  let height = width / aspect;
  if (height > h) {
    height = h;
    width = height * aspect;
  }
  return {
    x: (w - width) / 2,
    y: (h - height) / 2,
    width,
    height,
  };
}
