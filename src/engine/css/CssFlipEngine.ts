import { stepTurn } from '../stepTurn';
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
  isHard: boolean;
  visible: boolean;
}

const SHEET_POOL_SIZE = 7;

export class CssFlipEngine implements FlipEngine {
  public readonly kind = 'css' as const;

  private readonly callbacks: FlipEngineCallbacks;
  private readonly rafLoop: RafLoop;

  private stageEl: HTMLDivElement | null = null;
  private bookEl: HTMLDivElement | null = null;
  private shadowEl: HTMLDivElement | null = null;
  private sheets: CssSheetSlot[] = [];

  private readonly bitmapMap = new Map<number, PageTextureData>();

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
  private panX = 0;
  private panY = 0;
  private targetPanX = 0;
  private targetPanY = 0;

  private bookShiftX = 0;
  private targetBookShiftX = 0;
  private bookOffsetY = -19;

  private draggingSheet: CssSheetSlot | null = null;
  private dragStartX = 0;
  private dragStartProgress = 0;
  private dragLastX = 0;
  private dragLastTimeMs = 0;
  private dragVelocity = 0;
  private isPanning = false;
  private panLastX = 0;
  private panLastY = 0;
  private pointerDown = false;
  private pointerMoved = false;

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
    this.bookOffsetY = -Math.round(this.viewportHeight * 0.0264);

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
    this.bindEvents(stage);
    this.computeBookDimensions();
    this.syncBookLayout(true);
    this.applyDomTransforms();
  }

  public setDocumentInfo(info: BookDocumentInfo): void {
    this.docInfo = info;
    this.currentSpreadIndex = pageToSpreadIndex(this.currentPage, this.pageMode);
    this.computeBookDimensions();
    this.syncBookLayout(true);
    this.applyDomTransforms();
  }

  public gotoPage(page: number, immediate = false): void {
    if (this.docInfo.pageCount <= 0) return;
    const clamped = clamp(Math.round(page), 1, this.docInfo.pageCount);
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
    const step = this.pageMode === 'single' ? 1 : 2;
    const delta = this.direction === 'rtl' ? -step : step;
    this.gotoPage(clamp(this.currentPage + delta, 1, this.docInfo.pageCount));
  }

  public prev(): void {
    if (this.docInfo.pageCount <= 0) return;
    const step = this.pageMode === 'single' ? 1 : 2;
    const delta = this.direction === 'rtl' ? step : -step;
    this.gotoPage(clamp(this.currentPage + delta, 1, this.docInfo.pageCount));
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

  public setZoom(zoom: number): void {
    const nextZoom = clamp(zoom, this.minZoom, this.maxZoom);
    if (Math.abs(nextZoom - this.zoom) < 0.001) return;
    this.zoom = nextZoom;
    if (this.zoom <= 1.001) {
      this.zoom = 1;
      this.targetPanX = 0;
      this.targetPanY = 0;
    }
    this.computeBookDimensions();
    this.applyDomTransforms();
    this.callbacks.onZoomChange(this.zoom, this.minZoom, this.maxZoom);
    this.emitSpreadLayouts();
    this.rafLoop.requestFrame();
  }

  public zoomBy(delta: number): void {
    const step = delta > 0 ? 1.25 : 1 / 1.25;
    this.setZoom(this.zoom * step);
  }

  public resize(width: number, height: number): void {
    if (this.disposed) return;
    this.viewportWidth = Math.max(1, width);
    this.viewportHeight = Math.max(1, height);
    this.bookOffsetY = -Math.round(this.viewportHeight * 0.0264);
    this.computeBookDimensions();
    this.syncBookLayout(true);
    this.applyDomTransforms();
    this.emitSpreadLayouts();
  }

  public setPageTexture(pageNumber: number, data: PageTextureData): void {
    if (this.disposed) return;
    this.bitmapMap.set(pageNumber, data);
    this.paintPageToActiveSheets(pageNumber, data);
  }

  public clearPageTexture(pageNumber: number): void {
    this.bitmapMap.delete(pageNumber);
    for (const slot of this.sheets) {
      if (slot.frontPage === pageNumber) {
        this.clearCanvas(slot.frontCanvas);
      }
      if (slot.backPage === pageNumber) {
        this.clearCanvas(slot.backCanvas);
      }
    }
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
    const topY = (this.viewportHeight - h) * 0.5 + this.panY + this.bookOffsetY;

    return visible.map((pageNumber) => {
      const isRightSide =
        this.pageMode === 'single'
          ? true
          : this.direction === 'rtl'
            ? pageNumber % 2 === 0
            : pageNumber === 1 || pageNumber % 2 === 1;

      const x =
        this.pageMode === 'single'
          ? centerX - w * 0.5
          : isRightSide
            ? centerX
            : centerX - w;

      return {
        pageNumber,
        side: this.pageMode === 'single' ? 'single' : isRightSide ? 'right' : 'left',
        x,
        y: topY,
        width: w,
        height: h,
      };
    });
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.rafLoop.dispose();
    if (this.stageEl) {
      this.unbindEvents(this.stageEl);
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
    const padX = Math.min(80, this.viewportWidth * 0.1);
    const padY = Math.min(90, this.viewportHeight * 0.14);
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

    if (this.bookEl) {
      this.bookEl.style.width = `${this.pageCssWidth * 2}px`;
      this.bookEl.style.height = `${this.pageCssHeight}px`;
    }
  }

  private getTotalSheets(): number {
    if (this.docInfo.pageCount <= 0) return 0;
    if (this.pageMode === 'single') return this.docInfo.pageCount;
    return Math.ceil(this.docInfo.pageCount / 2);
  }

  private restingTargetForSheet(
    sheetNumber: number,
    activeSpread: number,
    isRtl: boolean,
  ): number {
    const restsOnLeft =
      this.pageMode === 'single'
        ? sheetNumber < activeSpread
        : isRtl
          ? sheetNumber >= activeSpread
          : sheetNumber < activeSpread;
    return restsOnLeft ? 1 : 0;
  }

  private syncBookLayout(immediate: boolean, prevSpreadIndex?: number): void {
    const totalSheets = this.getTotalSheets();
    if (totalSheets === 0) return;

    const maxSpread = getMaxSpreadIndex(this.docInfo.pageCount, this.pageMode);
    const activeSpread = clamp(this.currentSpreadIndex, 0, maxSpread);
    const isRtl = this.direction === 'rtl';

    if (this.pageMode === 'single') {
      this.targetBookShiftX = -this.pageCssWidth * 0.5;
    } else if (activeSpread === 0) {
      this.targetBookShiftX = isRtl ? this.pageCssWidth * 0.5 : -this.pageCssWidth * 0.5;
    } else if (activeSpread === maxSpread && this.docInfo.pageCount % 2 === 0) {
      this.targetBookShiftX = isRtl ? -this.pageCssWidth * 0.5 : this.pageCssWidth * 0.5;
    } else {
      this.targetBookShiftX = 0;
    }

    if (immediate) {
      this.bookShiftX = this.targetBookShiftX;
    }

    const prevSpread = prevSpreadIndex ?? activeSpread;
    const canAnimate = !immediate && Math.abs(activeSpread - prevSpread) === 1;

    const halfPool = Math.floor(SHEET_POOL_SIZE / 2);
    const desired: number[] = [];
    for (let offset = -halfPool; offset <= SHEET_POOL_SIZE - halfPool - 1; offset++) {
      const logicalSheet = activeSpread + offset;
      if (logicalSheet >= 0 && logicalSheet < totalSheets) {
        desired.push(logicalSheet);
      }
    }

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

    const freeSlots = this.sheets.filter((slot) => !usedSlots.has(slot));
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

      if (this.pageMode === 'single') {
        slot.frontPage = logicalSheet + 1;
        slot.backPage = 0;
      } else {
        slot.frontPage = logicalSheet * 2 + 1;
        slot.backPage =
          logicalSheet * 2 + 2 <= this.docInfo.pageCount ? logicalSheet * 2 + 2 : 0;
      }

      slot.isHard = isHardPage(this.docInfo.hardMode, logicalSheet, totalSheets);
      slot.root.classList.toggle('fb-css-hard', slot.isHard);

      const targetProg = this.restingTargetForSheet(logicalSheet, activeSpread, isRtl);
      slot.targetProgress = targetProg;

      if (isNew) {
        slot.progress = targetProg;
        slot.velocity = 0;
      } else if (immediate || !canAnimate) {
        slot.progress = targetProg;
        slot.velocity = 0;
      }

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
      slot.visible = false;
      slot.root.style.display = 'none';
      slot.sheetIndex = -1;
      slot.frontPage = 0;
      slot.backPage = 0;
      slot.progress = 0;
      slot.targetProgress = 0;
      slot.velocity = 0;
    }

    if (this.shadowEl) {
      const isSingleVisible =
        this.pageMode === 'single' ||
        activeSpread === 0 ||
        (activeSpread === maxSpread && this.docInfo.pageCount % 2 === 0);
      this.shadowEl.style.width = isSingleVisible ? '50%' : '100%';
      this.shadowEl.style.left =
        this.pageMode === 'single'
          ? '50%'
          : activeSpread === 0
            ? isRtl
              ? '0%'
              : '50%'
            : activeSpread === maxSpread && this.docInfo.pageCount % 2 === 0
              ? isRtl
                ? '50%'
                : '0%'
              : '0%';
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

    const shiftDiff = this.targetBookShiftX - this.bookShiftX;
    if (Math.abs(shiftDiff) > 0.25) {
      this.bookShiftX += shiftDiff * Math.min(1, dt * 10);
      needsMore = true;
    } else {
      this.bookShiftX = this.targetBookShiftX;
    }

    const panDiffX = this.targetPanX - this.panX;
    const panDiffY = this.targetPanY - this.panY;
    if (Math.abs(panDiffX) > 0.25 || Math.abs(panDiffY) > 0.25) {
      this.panX += panDiffX * Math.min(1, dt * 16);
      this.panY += panDiffY * Math.min(1, dt * 16);
      needsMore = true;
    } else {
      this.panX = this.targetPanX;
      this.panY = this.targetPanY;
    }

    let anyMoving = false;
    const durationSec = Math.max(0.18, this.docInfo.duration / 1000);
    const omega = 7.5 / durationSec;

    for (const slot of this.sheets) {
      if (!slot.visible) continue;
      if (slot !== this.draggingSheet) {
        if (stepTurn(slot, omega, dt)) {
          anyMoving = true;
          needsMore = true;
        }
      } else {
        anyMoving = true;
        needsMore = true;
      }
    }

    this.applyDomTransforms();

    if (this.animatingFlag && !anyMoving && Math.abs(shiftDiff) <= 0.25) {
      this.animatingFlag = false;
      this.callbacks.onFlipEnd(this.currentPage);
      this.emitSpreadLayouts();
    }

    return needsMore;
  }

  private applyDomTransforms(): void {
    if (!this.bookEl) return;

    this.bookEl.style.transform =
      `translate3d(${(this.bookShiftX * this.zoom + this.panX).toFixed(2)}px, ${(this.panY + this.bookOffsetY).toFixed(2)}px, 0) scale(${this.zoom.toFixed(4)})`;

    const activeSpread = this.currentSpreadIndex;
    const hasFacingPair =
      this.pageMode !== 'single' &&
      activeSpread >= 1 &&
      activeSpread * 2 + 1 <= this.docInfo.pageCount;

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
      const showCrease = !grounded || (hasFacingPair && isTopRestingPage);
      const foldOpacity = (
        showCrease ? (grounded ? 0.6 : 0.35 + turnFactor * 0.65) : 0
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

  private bindEvents(stage: HTMLDivElement): void {
    stage.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
    window.addEventListener('pointercancel', this.onPointerUp);
    stage.addEventListener('wheel', this.onWheel, { passive: false });
  }

  private unbindEvents(stage: HTMLDivElement): void {
    stage.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    window.removeEventListener('pointercancel', this.onPointerUp);
    stage.removeEventListener('wheel', this.onWheel);
  }

  private readonly onPointerDown = (e: PointerEvent): void => {
    if (e.button !== 0 || this.docInfo.pageCount <= 0) return;
    this.pointerDown = true;
    this.pointerMoved = false;
    this.dragStartX = e.clientX;
    this.dragLastX = e.clientX;
    this.dragLastTimeMs = performance.now();
    this.dragVelocity = 0;

    if (this.zoom > 1.01) {
      this.isPanning = true;
      this.panLastX = e.clientX;
      this.panLastY = e.clientY;
      return;
    }

    const rect = this.stageEl?.getBoundingClientRect();
    if (!rect) return;
    const relX = (e.clientX - rect.left) / Math.max(1, rect.width);
    const candidate = this.pickDraggableSheet(relX < 0.5 ? 'left' : 'right');
    if (candidate) {
      this.draggingSheet = candidate;
      this.dragStartProgress = candidate.progress;
      this.animatingFlag = true;
      this.rafLoop.requestFrame();
    }
  };

  private readonly onPointerMove = (e: PointerEvent): void => {
    if (!this.pointerDown) return;
    const dx = e.clientX - this.dragStartX;
    if (Math.abs(dx) > 4) {
      this.pointerMoved = true;
    }

    if (this.isPanning) {
      const mx = e.clientX - this.panLastX;
      const my = e.clientY - this.panLastY;
      this.panLastX = e.clientX;
      this.panLastY = e.clientY;
      const maxPanX = this.pageCssWidth * (this.zoom - 1);
      const maxPanY = this.pageCssHeight * (this.zoom - 1) * 0.5;
      this.targetPanX = clamp(this.targetPanX + mx, -maxPanX, maxPanX);
      this.targetPanY = clamp(this.targetPanY + my, -maxPanY, maxPanY);
      this.rafLoop.requestFrame();
      return;
    }

    if (this.draggingSheet) {
      const now = performance.now();
      const dtMs = Math.max(8, now - this.dragLastTimeMs);
      const stepDx = e.clientX - this.dragLastX;
      const spanPx = Math.max(160, this.pageCssWidth * 1.4);
      const deltaProgress = -dx / spanPx;
      this.dragVelocity = (-stepDx / spanPx) / (dtMs / 1000);
      this.dragLastX = e.clientX;
      this.dragLastTimeMs = now;

      this.draggingSheet.progress = clamp(this.dragStartProgress + deltaProgress, 0.01, 0.99);
      this.draggingSheet.targetProgress = this.draggingSheet.progress;
      this.rafLoop.requestFrame();
    }
  };

  private readonly onPointerUp = (e: PointerEvent): void => {
    if (!this.pointerDown) return;
    this.pointerDown = false;
    this.isPanning = false;

    const sheet = this.draggingSheet;
    this.draggingSheet = null;

    if (sheet) {
      if (!this.pointerMoved) {
        const rect = this.stageEl?.getBoundingClientRect();
        const relX = rect ? (e.clientX - rect.left) / Math.max(1, rect.width) : 0.5;
        if (relX < 0.5) this.prev();
        else this.next();
        return;
      }

      const commitByDistance =
        this.dragStartProgress < 0.5 ? sheet.progress > 0.35 : sheet.progress < 0.65;
      const commitByInertia =
        this.dragStartProgress < 0.5 ? this.dragVelocity > 0.9 : this.dragVelocity < -0.9;

      if (commitByDistance || commitByInertia) {
        sheet.velocity = clamp(this.dragVelocity, -3.5, 3.5);
        const goingForward =
          this.direction === 'rtl'
            ? this.dragStartProgress > 0.5
            : this.dragStartProgress < 0.5;
        const step = this.pageMode === 'single' ? 1 : 2;
        const delta = goingForward
          ? this.direction === 'rtl'
            ? -step
            : step
          : this.direction === 'rtl'
            ? step
            : -step;
        this.gotoPage(clamp(this.currentPage + delta, 1, this.docInfo.pageCount));
      } else {
        sheet.targetProgress = this.dragStartProgress;
        sheet.velocity = clamp(this.dragVelocity * 0.5, -2, 2);
        this.rafLoop.requestFrame();
      }
      return;
    }

    if (!this.pointerMoved && this.zoom <= 1.01) {
      const rect = this.stageEl?.getBoundingClientRect();
      const relX = rect ? (e.clientX - rect.left) / Math.max(1, rect.width) : 0.5;
      if (relX < 0.5) this.prev();
      else this.next();
    }
  };

  private readonly onWheel = (e: WheelEvent): void => {
    if (Math.abs(e.deltaY) < 1) return;
    e.preventDefault();
    this.zoomBy(e.deltaY < 0 ? 1 : -1);
  };

  private pickDraggableSheet(side: 'left' | 'right'): CssSheetSlot | null {
    const targetIdx =
      side === 'right'
        ? this.direction === 'rtl'
          ? this.currentSpreadIndex - 1
          : this.currentSpreadIndex
        : this.direction === 'rtl'
          ? this.currentSpreadIndex
          : this.currentSpreadIndex - 1;

    for (const slot of this.sheets) {
      if (slot.visible && slot.sheetIndex === targetIdx) {
        return slot;
      }
    }
    return null;
  }
}
