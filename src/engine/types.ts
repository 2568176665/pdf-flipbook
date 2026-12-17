import type { Direction, EngineKind, PageMode, ResolvedTheme } from '../types/flipbook';

export interface BookDocumentInfo {
  pageCount: number;
  pageAspectRatio: number;
  hardMode: 'none' | 'cover' | 'all';
  duration: number;
  stiffness: number;
}

export interface PageTextureData {
  pageNumber: number;
  width: number;
  height: number;
  bitmap: ImageBitmap;
  /** Exact PDF page width/height ratio (scale-1 viewport). */
  aspectRatio?: number;
}

export interface SpreadSlotLayout {
  pageNumber: number;
  side: 'left' | 'right' | 'single';
  /** Screen-space bounding rect relative to the stage container (CSS pixels) */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Fitted page content rect inside the slot (letterboxed for mixed page sizes). */
  contentX: number;
  contentY: number;
  contentWidth: number;
  contentHeight: number;
}

export interface FlipEngineCallbacks {
  onPageChange: (page: number) => void;
  onFlipStart: (fromPage: number, toPage: number) => void;
  onFlipEnd: (settledPage: number) => void;
  onZoomChange: (zoom: number, minZoom: number, maxZoom: number) => void;
  onRequestPages: (visiblePages: number[]) => void;
  onSpreadLayoutChange: (layouts: SpreadSlotLayout[]) => void;
}

export interface FlipGestureOptions {
  /** Whether the mouse wheel zooms the viewer instead of scrolling the page. */
  scrollWheel: boolean;
  /** Multiplier applied to zoom per wheel/button step. */
  zoomRatio: number;
}

export interface FlipEngine {
  readonly kind: EngineKind;
  mount(container: HTMLElement): void;
  setDocumentInfo(info: BookDocumentInfo): void;
  gotoPage(page: number, immediate?: boolean): void;
  next(): void;
  prev(): void;
  setPageMode(mode: PageMode): void;
  setDirection(direction: Direction): void;
  setTheme(theme: ResolvedTheme): void;
  setGestureOptions(options: Partial<FlipGestureOptions>): void;
  setZoom(zoom: number): void;
  zoomBy(delta: number): void;
  resize(width: number, height: number): void;
  setPageTexture(pageNumber: number, data: PageTextureData): void;
  clearPageTexture(pageNumber: number): void;
  getCurrentPage(): number;
  getVisiblePages(): number[];
  getSpreadLayouts(): SpreadSlotLayout[];
  isAnimating(): boolean;
  dispose(): void;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function isHardPage(
  hardMode: 'none' | 'cover' | 'all',
  sheetIndex: number,
  totalSheets: number,
): boolean {
  if (hardMode === 'all') return true;
  if (hardMode === 'cover') {
    return sheetIndex === 0 || sheetIndex === totalSheets - 1;
  }
  return false;
}

/**
 * Computes which 1-based PDF pages are currently visible for a given active page and mode.
 */
export function getSpreadPages(
  activePage: number,
  pageCount: number,
  pageMode: PageMode,
): number[] {
  if (pageCount <= 0) return [];
  const p = clamp(Math.round(activePage), 1, pageCount);
  if (pageMode === 'single') {
    return [p];
  }
  if (p === 1) {
    return [1];
  }
  const left = p % 2 === 0 ? p : p - 1;
  const right = left + 1;
  if (right <= pageCount) {
    return [left, right];
  }
  return [left];
}

/**
 * Converts a 1-based page number to a 0-based spread index in double-page mode:
 * Page 1 -> spread 0 (cover on right)
 * Pages 2-3 -> spread 1
 * Pages 4-5 -> spread 2
 * ...
 * Last even page (if pageCount is even) -> spread pageCount / 2 (back cover on left)
 */
export function pageToSpreadIndex(page: number, pageMode: PageMode): number {
  if (pageMode === 'single') {
    return Math.max(0, page - 1);
  }
  return Math.floor(Math.max(0, page) / 2);
}

export function spreadIndexToPage(
  spreadIndex: number,
  pageMode: PageMode,
  pageCount: number,
): number {
  if (pageMode === 'single') {
    return clamp(spreadIndex + 1, 1, pageCount);
  }
  if (spreadIndex <= 0) return 1;
  return clamp(spreadIndex * 2, 1, pageCount);
}

export function getMaxSpreadIndex(pageCount: number, pageMode: PageMode): number {
  if (pageCount <= 0) return 0;
  if (pageMode === 'single') return pageCount - 1;
  return Math.floor(pageCount / 2);
}
