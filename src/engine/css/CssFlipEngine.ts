import { bindPageGestures } from '../pageGestures';
import {
  advancePage,
  fitPageContentRect,
  getAdjacentPage,
  getRestingProgressForSheet,
  getSheetFacePages,
  getSheetWindow,
  getTotalSheets,
  isInsideSheetPool,
  pageExtents,
  setTurnTarget,
} from '../stepTurn';
import { RafLoop } from '../rafLoop';
import {
  clamp,
  getMaxSpreadIndex,
  getSpreadPages,
  isHardPage,
  pageToSpreadIndex,
  type BookDocumentInfo,
  type FlipEngine,
  type FlipEngineCallbacks,
  type FlipGestureOptions,
  type PageTextureData,
  type SpreadSlotLayout,
} from '../types';
import type { Direction, PageMode, ResolvedTheme } from '../../types/flipbook';

interface CssSheetSlot {
  root: HTMLDivElement;
  frontFace: HTMLDivElement;
  backFace: HTMLDivElement;
  frontCanvas: HTMLCanvasElement;
  backCanvas: HTMLCanvasElement;
  frontShadow: HTMLDivElement;
  backShadow: HTMLDivElement;
  sheetIndex: number;
  frontPage: number;
  backPage: number;
  progress: number;
  targetProgress: number;
  velocity: number;
  elapsed?: number;
  isHard: boolean;
  visible: boolean;
}

const SHEET_WINDOW_SIZE = 7;
const SHEET_POOL_SIZE = 11;

export class CssFlipEngine implements FlipEngine {
  public readonly kind = 'css' as const;

  private readonly callbacks: FlipEngineCallbacks;
  private readonly rafLoop: RafLoop;

  private stageEl: HTMLDivElement | null = null;
  private bookEl: HTMLDivElement | null = null;
  private shadowEl: HTMLDivElement | null = null;
  private sheets: CssSheetSlot[] = [];

  private readonly bitmapMap = new Map<number, PageTextureData>();
  private readonly pageAspects = new Map<number, number>();

  private docInfo: BookDocumentInfo = {
    pageCount: 0,
    pageAspectRatio: 0.707,
    hardMode: 'none',
    duration: 700,
    stiffness: 1.5,
  };

  private currentPage = 1;
  private currentSpreadIndex = 0;
  private pageMode: PageMode = 'double';
  private direction: Direction = 'ltr';
  private theme: ResolvedTheme = 'light';

  private viewportWidth = 800;
  private viewportHeight = 600;
  private pageCssWidth = 360;
  private pageCssHeight = 510;

  private zoom = 1;
  private readonly minZoom = 1;
  private readonly maxZoom = 3.2;
  private zoomRatio = 1.25;
  private scrollWheelEnabled = true;
  private panX = 0;
  private panY = 0;
  private targetPanX = 0;
  private targetPanY = 0;

  private bookShiftX = 0;

  private draggingSheet: CssSheetSlot | null = null;
  private unbindGestures?: () => void;
  private dragStartProgress = 0;

  private animatingFlag = false;
  private disposed = false;

  constructor(callbacks: FlipEngineCallbacks) {
    this.callbacks = callbacks;
    this.rafLoop = new RafLoop((dt) => this.tick(dt));
  }

  public mount(container: HTMLElement): void {
    if (this.disposed) return;
    this.viewportWidth = Math.max(container.clientWidth, 320);
    this.viewportHeight = Math.max(container.clientHeight, 240);

    const stage = document.createElement('div');
    stage.className = 'fb-css-stage';
    stage.style.touchAction = 'none';

    const book = document.createElement('div');
    book.className = 'fb-css-book';

    const shadow = document.createElement('div');
    shadow.className = 'fb-css-book-shadow';
    book.appendChild(shadow);

    stage.appendChild(book);
    container.appendChild(stage);

    this.stageEl = stage;
    this.bookEl = book;
    this.shadowEl = shadow;

    this.buildSheetPool();
    this.bindEvents(container);
    this.computeBookDimensions();
    this.syncBookLayout(true);
    this.applyDomTransforms();
  }

  public setDocumentInfo(info: BookDocumentInfo): void {
    this.docInfo = info;
    this.pageAspects.clear();
    if (info.pageCount > 0) {
      this.currentPage = clamp(Math.round(this.currentPage), 1, info.pageCount);
      this.currentSpreadIndex = clamp(
        pageToSpreadIndex(this.currentPage, this.pageMode),
        0,
        getMaxSpreadIndex(info.pageCount, this.pageMode),
      );
    } else {
      this.currentPage = 1;
      this.currentSpreadIndex = 0;
    }
    this.computeBookDimensions();
    this.syncBookLayout(true);
    this.applyDomTransforms();
  }

  public gotoPage(page: number, immediate = false): void {
    if (this.docInfo.pageCount <= 0) return;
    const clamped = clamp(Math.round(page), 1, this.docInfo.pageCount);
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) immediate = true;
    const targetSpread = pageToSpreadIndex(clamped, this.pageMode);

    if (clamped === this.currentPage && targetSpread === this.currentSpreadIndex && !immediate) {
      return;
    }

    const prevPage = this.currentPage;
    const prevSpread = this.currentSpreadIndex;
    this.currentPage = clamped;
    this.currentSpreadIndex = targetSpread;

    if (!immediate && prevPage !== clamped) {
      this.animatingFlag = true;
      this.callbacks.onFlipStart(prevPage, clamped);
    }

    this.callbacks.onPageChange(clamped);
    this.syncBookLayout(immediate, prevSpread);
    this.callbacks.onRequestPages(this.getVisiblePages());
    this.rafLoop.requestFrame();

    if (immediate) {
      this.animatingFlag = false;
      this.applyDomTransforms();
      this.callbacks.onFlipEnd(clamped);
      this.emitSpreadLayouts();
    }
  }

  public next(): void {
    if (this.docInfo.pageCount <= 0) return;
    const target = getAdjacentPage(
      this.currentPage,
      this.docInfo.pageCount,
      this.pageMode,
      this.direction,
      true,
    );
    if (target !== this.currentPage) this.gotoPage(target);
  }

  public prev(): void {
    if (this.docInfo.pageCount <= 0) return;
    const target = getAdjacentPage(
      this.currentPage,
      this.docInfo.pageCount,
      this.pageMode,
      this.direction,
      false,
    );
    if (target !== this.currentPage) this.gotoPage(target);
  }

  public setPageMode(mode: PageMode): void {
    if (this.pageMode === mode) return;
    this.pageMode = mode;
    this.currentSpreadIndex = pageToSpreadIndex(this.currentPage, this.pageMode);
    this.computeBookDimensions();
    this.syncBookLayout(true);
    this.applyDomTransforms();
    this.callbacks.onRequestPages(this.getVisiblePages());
    this.emitSpreadLayouts();
  }

  public setDirection(direction: Direction): void {
    if (this.direction === direction) return;
    this.direction = direction;
    this.syncBookLayout(true);
    this.applyDomTransforms();
    this.callbacks.onRequestPages(this.getVisiblePages());
    this.emitSpreadLayouts();
  }

  public setTheme(theme: ResolvedTheme): void {
    this.theme = theme;
    if (this.stageEl) {
      this.stageEl.dataset['theme'] = this.theme;
    }
  }

  public setGestureOptions(options: Partial<FlipGestureOptions>): void {
    if (typeof options.scrollWheel === 'boolean') {
      this.scrollWheelEnabled = options.scrollWheel;
    }
    if (typeof options.zoomRatio === 'number' && Number.isFinite(options.zoomRatio)) {
      this.zoomRatio = clamp(options.zoomRatio, 1.01, 4);
    }
  }

  public setZoom(zoom: number, x = 0, y = 0): void {
    const nextZoom = clamp(zoom, this.minZoom, this.maxZoom);
    if (Math.abs(nextZoom - this.zoom) < 0.001) return;
    const ratio = nextZoom / this.zoom;
    this.panX = this.targetPanX = nextZoom === 1 ? 0 : x + (this.panX - x) * ratio;
    this.panY = this.targetPanY = nextZoom === 1 ? 0 : y + (this.panY - y) * ratio;
    this.zoom = nextZoom;
    this.applyDomTransforms();
    this.callbacks.onZoomChange(this.zoom, this.minZoom, this.maxZoom);
    this.emitSpreadLayouts();
    this.rafLoop.requestFrame();
  }

  public zoomBy(delta: number): void {
    const step = delta > 0 ? this.zoomRatio : 1 / this.zoomRatio;
    this.setZoom(this.zoom * step);
  }

  public resize(width: number, height: number): void {
    if (this.disposed) return;
    this.viewportWidth = Math.max(1, width);
    this.viewportHeight = Math.max(1, height);
    this.computeBookDimensions();
    this.syncBookLayout(true);
    this.applyDomTransforms();
    this.emitSpreadLayouts();
  }

  public setPageTexture(pageNumber: number, data: PageTextureData): void {
    if (this.disposed) return;
    this.bitmapMap.set(pageNumber, data);
    const aspect =
      data.aspectRatio ||
      (data.height > 0 ? data.width / data.height : this.docInfo.pageAspectRatio);
    let aspectChanged = false;
    if (aspect > 0 && Number.isFinite(aspect)) {
      const previous = this.pageAspects.get(pageNumber);
      if (previous === undefined || Math.abs(previous - aspect) > 1e-6) {
        this.pageAspects.set(pageNumber, aspect);
        aspectChanged = true;
      }
    }
    this.paintPageToActiveSheets(pageNumber, data);
    if (aspectChanged) this.emitSpreadLayouts();
  }

  public clearPageTexture(pageNumber: number): void {
    if (this.disposed) return;
    const hadBitmap = this.bitmapMap.delete(pageNumber);
    const hadAspect = this.pageAspects.delete(pageNumber);
    for (const slot of this.sheets) {
      if (slot.frontPage === pageNumber) {
        this.clearCanvas(slot.frontCanvas);
      }
      if (slot.backPage === pageNumber) {
        this.clearCanvas(slot.backCanvas);
      }
    }
    if (hadBitmap || hadAspect) this.emitSpreadLayouts();
  }

  public getCurrentPage(): number {
    return this.currentPage;
  }

  public getVisiblePages(): number[] {
    return getSpreadPages(this.currentPage, this.docInfo.pageCount, this.pageMode);
  }

  public isAnimating(): boolean {
    return this.animatingFlag;
  }

  public getSpreadLayouts(): SpreadSlotLayout[] {
    if (!this.bookEl || this.docInfo.pageCount <= 0) return [];
    const visible = this.getVisiblePages();
    const w = this.pageCssWidth * this.zoom;
    const h = this.pageCssHeight * this.zoom;
    const centerX = this.viewportWidth * 0.5 + this.bookShiftX * this.zoom + this.panX;
    const topY = (this.viewportHeight - h) * 0.5 + this.panY;

    return visible.map((pageNumber) => {
      const isRightSide =
        this.pageMode === 'single'
          ? true
          : this.direction === 'rtl'
            ? pageNumber % 2 === 0
            : pageNumber === 1 || pageNumber % 2 === 1;

      const x = isRightSide ? centerX : centerX - w;
      const aspect = this.pageAspects.get(pageNumber) ?? this.docInfo.pageAspectRatio;
      const content = fitPageContentRect(w, h, aspect);

      return {
        pageNumber,
        side: this.pageMode === 'single' ? 'single' : isRightSide ? 'right' : 'left',
        x,
        y: topY,
        width: w,
        height: h,
        contentX: x + content.x,
        contentY: topY + content.y,
        contentWidth: content.width,
        contentHeight: content.height,
      };
    });
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.rafLoop.dispose();
    if (this.stageEl) {
      this.unbindGestures?.();
      this.stageEl.remove();
    }
    this.bitmapMap.clear();
    this.sheets = [];
    this.stageEl = null;
    this.bookEl = null;
    this.shadowEl = null;
  }

  private buildSheetPool(): void {
    if (!this.bookEl) return;

    for (let i = 0; i < SHEET_POOL_SIZE; i++) {
      const root = document.createElement('div');
      root.className = 'fb-css-sheet';
      root.style.display = 'none';

      const frontFace = document.createElement('div');
      frontFace.className = 'fb-css-face fb-css-front';
      const frontCanvas = document.createElement('canvas');
      frontCanvas.className = 'fb-css-page-canvas';
      const frontShadow = document.createElement('div');
      frontShadow.className = 'fb-css-crease-shadow fb-css-crease-front';
      frontFace.append(frontCanvas, frontShadow);

      const backFace = document.createElement('div');
      backFace.className = 'fb-css-face fb-css-back';
      const backCanvas = document.createElement('canvas');
      backCanvas.className = 'fb-css-page-canvas';
      const backShadow = document.createElement('div');
      backShadow.className = 'fb-css-crease-shadow fb-css-crease-back';
      backFace.append(backCanvas, backShadow);

      root.append(frontFace, backFace);
      this.bookEl.appendChild(root);

      this.sheets.push({
        root,
        frontFace,
        backFace,
        frontCanvas,
        backCanvas,
        frontShadow,
        backShadow,
        sheetIndex: -1,
        frontPage: 0,
        backPage: 0,
        progress: 0,
        targetProgress: 0,
        velocity: 0,
        isHard: false,
        visible: false,
      });
    }
  }

  private computeBookDimensions(): void {
    const padX = this.viewportWidth * 0.07;
    const padY = this.viewportHeight * 0.07;
    const availW = Math.max(180, this.viewportWidth - padX);
    const availH = Math.max(180, this.viewportHeight - padY);
    const ratio = clamp(this.docInfo.pageAspectRatio || 0.707, 0.4, 1.8);

    const spreadMultiplier = this.pageMode === 'single' ? 1 : 2;
    let pageW = availW / spreadMultiplier;
    let pageH = pageW / ratio;
    if (pageH > availH) {
      pageH = availH;
      pageW = pageH * ratio;
    }

    this.pageCssWidth = Math.round(pageW);
    this.pageCssHeight = Math.round(pageH);
    if (this.stageEl) this.stageEl.style.perspective = this.pageCssWidth * 18 + 'px';

    if (this.bookEl) {
      this.bookEl.style.width = `${this.pageCssWidth * 2}px`;
      this.bookEl.style.height = `${this.pageCssHeight}px`;
    }
  }

  private syncBookLayout(immediate: boolean, prevSpreadIndex?: number): void {
    const totalSheets = getTotalSheets(this.docInfo.pageCount, this.pageMode);
    if (totalSheets === 0) return;

    const maxSpread = getMaxSpreadIndex(this.docInfo.pageCount, this.pageMode);
    const activeSpread = clamp(this.currentSpreadIndex, 0, maxSpread);

    const prevSpread = prevSpreadIndex ?? activeSpread;
    const canAnimate = !immediate && Math.abs(activeSpread - prevSpread) === 1;

    const desired = getSheetWindow(activeSpread, totalSheets, SHEET_WINDOW_SIZE);

    // Keep a slot bound to the same physical sheet across turns so the
    // turning sheet continues from its current progress (real page flip).
    const assigned = new Map<number, CssSheetSlot>();
    const usedSlots = new Set<CssSheetSlot>();
    for (const slot of this.sheets) {
      const sheetNumber = slot.sheetIndex;
      if (
        sheetNumber >= 0 &&
        desired.includes(sheetNumber) &&
        !assigned.has(sheetNumber)
      ) {
        assigned.set(sheetNumber, slot);
        usedSlots.add(slot);
      }
    }

    // Prefer recycling settled slots before evicting sheets that are still mid-turn.
    const freeSlots = this.sheets
      .filter((slot) => !usedSlots.has(slot))
      .sort((a, b) => {
        const aBusy = a.visible && Math.abs(a.progress - a.targetProgress) > 0.001 ? 1 : 0;
        const bBusy = b.visible && Math.abs(b.progress - b.targetProgress) > 0.001 ? 1 : 0;
        return aBusy - bBusy;
      });
    let freeCursor = 0;

    for (const logicalSheet of desired) {
      let slot = assigned.get(logicalSheet) ?? null;
      const isNew = slot === null;
      if (!slot) {
        slot = freeSlots[freeCursor++] ?? null;
        if (!slot) break;
        assigned.set(logicalSheet, slot);
        usedSlots.add(slot);
      }

      slot.visible = true;
      slot.root.style.display = 'block';
      slot.sheetIndex = logicalSheet;

      const prevFront = slot.frontPage;
      const prevBack = slot.backPage;

      const faces = getSheetFacePages(
        logicalSheet,
        this.pageMode,
        this.docInfo.pageCount,
        this.direction,
      );
      slot.frontPage = faces.frontPage;
      slot.backPage = faces.backPage;

      slot.isHard = isHardPage(this.docInfo.hardMode, logicalSheet, totalSheets);
      slot.root.classList.toggle('fb-css-hard', slot.isHard);

      const targetProg = getRestingProgressForSheet(
        logicalSheet,
        activeSpread,
        this.pageMode,
        this.direction,
      );
      // Keep the outer pool slots grounded so recycling a page during rapid
      // turns never removes the last stationary sheet on either side.
      const insidePool = isInsideSheetPool(
        slot.sheetIndex,
        activeSpread,
        SHEET_WINDOW_SIZE,
      );
      setTurnTarget(slot, targetProg, canAnimate && !isNew && insidePool);

      if (isNew || prevFront !== slot.frontPage) {
        this.paintSlotFace(slot.frontCanvas, slot.frontPage);
      }
      if (isNew || prevBack !== slot.backPage) {
        this.paintSlotFace(slot.backCanvas, slot.backPage);
      }
    }

    const assignedSlots = new Set(assigned.values());
    for (const slot of this.sheets) {
      if (assignedSlots.has(slot)) continue;
      // Let sheets that slid out of the window finish turning during rapid flips.
      if (
        !immediate &&
        slot.visible &&
        Math.abs(slot.progress - slot.targetProgress) > 0.001
      ) {
        continue;
      }
      slot.visible = false;
      slot.root.style.display = 'none';
      slot.sheetIndex = -1;
      slot.frontPage = 0;
      slot.backPage = 0;
      slot.progress = 0;
      slot.targetProgress = 0;
      slot.velocity = 0;
    }
  }

  private paintPageToActiveSheets(pageNumber: number, data: PageTextureData): void {
    for (const slot of this.sheets) {
      if (!slot.visible) continue;
      if (slot.frontPage === pageNumber) {
        this.drawBitmapToCanvas(slot.frontCanvas, data);
      }
      if (slot.backPage === pageNumber) {
        this.drawBitmapToCanvas(slot.backCanvas, data);
      }
    }
  }

  private paintSlotFace(canvas: HTMLCanvasElement, pageNumber: number): void {
    if (pageNumber <= 0) {
      this.clearCanvas(canvas);
      return;
    }
    const cached = this.bitmapMap.get(pageNumber);
    if (cached) {
      this.drawBitmapToCanvas(canvas, cached);
    } else {
      this.clearCanvas(canvas);
    }
  }

  private drawBitmapToCanvas(canvas: HTMLCanvasElement, data: PageTextureData): void {
    if (canvas.width !== data.width || canvas.height !== data.height) {
      canvas.width = data.width;
      canvas.height = data.height;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const aspect =
      this.pageAspects.get(data.pageNumber) ??
      data.aspectRatio ??
      (data.height > 0 ? data.width / data.height : this.docInfo.pageAspectRatio);
    const fit = fitPageContentRect(this.pageCssWidth, this.pageCssHeight, aspect);
    canvas.style.left = `${(fit.x / Math.max(1, this.pageCssWidth)) * 100}%`;
    canvas.style.top = `${(fit.y / Math.max(1, this.pageCssHeight)) * 100}%`;
    canvas.style.width = `${(fit.width / Math.max(1, this.pageCssWidth)) * 100}%`;
    canvas.style.height = `${(fit.height / Math.max(1, this.pageCssHeight)) * 100}%`;
    try {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(data.bitmap, 0, 0, canvas.width, canvas.height);
    } catch {
      // Ignore if bitmap was closed before draw
    }
  }

  private clearCanvas(canvas: HTMLCanvasElement): void {
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
  }

  private tick(dt: number): boolean {
    if (this.disposed) return false;
    let needsMore = false;

    const panDiffX = this.targetPanX - this.panX;
    const panDiffY = this.targetPanY - this.panY;
    if (Math.abs(panDiffX) > 0.25 || Math.abs(panDiffY) > 0.25) {
      this.panX += panDiffX * Math.min(1, dt * 26);
      this.panY += panDiffY * Math.min(1, dt * 26);
      needsMore = true;
    } else {
      this.panX = this.targetPanX;
      this.panY = this.targetPanY;
      if (panDiffX || panDiffY) this.emitSpreadLayouts();
    }

    let anyMoving = false;
    const durationSec = Math.max(0.18, this.docInfo.duration / 1000);

    for (const slot of this.sheets) {
      if (!slot.visible) continue;
      if (slot !== this.draggingSheet) {
        if (advancePage(slot, durationSec, dt)) {
          anyMoving = true;
          needsMore = true;
        }
      } else {
        anyMoving = true;
        needsMore = true;
      }
    }

    this.applyDomTransforms();

    if (this.animatingFlag && !anyMoving) {
      this.animatingFlag = false;
      this.callbacks.onFlipEnd(this.currentPage);
      this.emitSpreadLayouts();
    }

    return needsMore;
  }

  private applyDomTransforms(): void {
    if (!this.bookEl) return;

    const totalSheets = getTotalSheets(this.docInfo.pageCount, this.pageMode);
    let minSheet = totalSheets;
    let maxSheet = -1;
    for (const sheet of this.sheets) {
      if (!sheet.visible || sheet.sheetIndex < 0) continue;
      minSheet = Math.min(minSheet, sheet.sheetIndex);
      maxSheet = Math.max(maxSheet, sheet.sheetIndex);
    }
    const isRtl = this.direction === 'rtl';
    const hasEarlierOffscreen = minSheet > 0 && minSheet < totalSheets;
    const hasLaterOffscreen = maxSheet >= 0 && maxSheet < totalSheets - 1;
    const { left, right, shift } = pageExtents(this.sheets, this.pageMode === 'single', {
      left: isRtl ? hasLaterOffscreen : hasEarlierOffscreen,
      right: isRtl ? hasEarlierOffscreen : hasLaterOffscreen,
    });
    this.bookShiftX = shift * this.pageCssWidth;
    if (this.shadowEl) {
      this.shadowEl.style.width = (left + right) * 50 + '%';
      this.shadowEl.style.left = (1 - left) * 50 + '%';
    }
    this.bookEl.style.transform =
      `translate3d(${(this.bookShiftX * this.zoom + this.panX).toFixed(2)}px, ${this.panY.toFixed(2)}px, 0) scale(${this.zoom.toFixed(4)})`;

    const activeSpread = this.currentSpreadIndex;
    const facing = Math.min(left, right);

    for (const slot of this.sheets) {
      if (!slot.visible) continue;
      const deg = -slot.progress * 180;
      const dist = Math.abs(slot.sheetIndex - this.currentSpreadIndex);
      const turnFactor = Math.sin(slot.progress * Math.PI);
      const zIndex = Math.round(100 - dist * 2 + turnFactor * 60);

      slot.root.style.zIndex = String(zIndex);
      slot.root.style.transform = `rotateY(${deg.toFixed(2)}deg)`;

      if (this.pageMode === 'single') {
        slot.root.style.opacity = slot.progress < 0.5 ? String(1 - slot.progress * 0.4) : '0';
      } else {
        slot.root.style.opacity = '1';
      }

      const grounded = slot.progress <= 0.001 || slot.progress >= 0.999;
      const isTopRestingPage =
        slot.sheetIndex === activeSpread || slot.sheetIndex === activeSpread - 1;
      const showCrease = !grounded || (isTopRestingPage);
      const foldOpacity = (
        showCrease ? (grounded ? facing * 0.55 : 0.35 + turnFactor * 0.65) : 0
      ).toFixed(3);
      slot.frontShadow.style.opacity = foldOpacity;
      slot.backShadow.style.opacity = foldOpacity;
    }
  }

  private emitSpreadLayouts(): void {
    if (!this.animatingFlag) {
      this.callbacks.onSpreadLayoutChange(this.getSpreadLayouts());
    }
  }

  private bindEvents(host: HTMLElement): void {
    const unbind = bindPageGestures(host, {
      pages: () => this.getSpreadLayouts(),
      zoomAt: (factor, x, y) => this.setZoom(this.zoom * factor, x, y),
      zoomed: () => this.zoom > 1.01,
      scrollWheel: () => this.scrollWheelEnabled,
      zoomRatio: () => this.zoomRatio,
      pan: (dx, dy) => {
        const width = this.pageCssWidth * this.zoom * this.getVisiblePages().length;
        const maxPanX = Math.max(0, (width - this.viewportWidth) / 2 + 16);
        const maxPanY = Math.max(0, (this.pageCssHeight * this.zoom - this.viewportHeight) / 2 + 16);
        this.targetPanX = clamp(this.targetPanX + dx, -maxPanX, maxPanX);
        this.targetPanY = clamp(this.targetPanY + dy, -maxPanY, maxPanY);
        this.rafLoop.requestFrame();
      },
      tap: (right) => right ? this.next() : this.prev(),
      drag: (right, amount) => {
        if (!this.draggingSheet) {
          const forward = right !== (this.direction === 'rtl');
          const index = this.currentSpreadIndex - (forward ? 0 : 1);
          const sheet = this.sheets.find(s => s.visible && s.sheetIndex === index);
          if (!sheet || (forward && this.currentSpreadIndex >= getMaxSpreadIndex(this.docInfo.pageCount, this.pageMode))) return;
          this.draggingSheet = sheet;
          this.dragStartProgress = sheet.targetProgress;
          this.animatingFlag = true;
        }
        const sheet = this.draggingSheet;
        sheet.progress = this.dragStartProgress === 0 ? amount : 1 - amount;
        sheet.elapsed = undefined;
        sheet.velocity = 0;
        this.rafLoop.requestFrame();
      },
      release: (commit, velocity) => {
        const sheet = this.draggingSheet;
        if (!sheet) return;
        this.draggingSheet = null;
        sheet.velocity = velocity;
        if (commit) {
          const forward = sheet.sheetIndex === this.currentSpreadIndex;
          if (forward !== (this.direction === 'rtl')) this.next();
          else this.prev();
        }
        this.rafLoop.requestFrame();
      },
    });
    this.unbindGestures = unbind;
  }
}
