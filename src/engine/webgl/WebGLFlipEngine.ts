import * as THREE from 'three';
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
  spreadIndexToPage,
  type BookDocumentInfo,
  type FlipEngine,
  type FlipEngineCallbacks,
  type FlipGestureOptions,
  type PageTextureData,
  type SpreadSlotLayout,
} from '../types';
import type { Direction, PageMode, ResolvedTheme } from '../../types/flipbook';
import { createBookShadowMaterial, type BookShadowUniforms } from './bookShadowShader';
import { createPageCurlMaterial, type PageCurlUniforms } from './pageCurlShader';

interface SheetSlot {
  mesh: THREE.Mesh<THREE.BoxGeometry, THREE.ShaderMaterial>;
  uniforms: PageCurlUniforms;
  sheetIndex: number;
  frontPage: number;
  backPage: number;
  progress: number;
  targetProgress: number;
  velocity: number;
  elapsed?: number;
  cornerBias: number;
  targetCornerBias: number;
  isHard: boolean;
  visible: boolean;
}

const SHEET_WINDOW_SIZE = 7;
const SHEET_POOL_SIZE = 11;
const BASE_PAGE_HEIGHT = 2.0;
const SHEET_THICKNESS = 0.008;
const SEGMENT_X = 36;
const SEGMENT_Y = 12;

export class WebGLFlipEngine implements FlipEngine {
  public readonly kind = 'webgl' as const;

  private readonly callbacks: FlipEngineCallbacks;
  private readonly rafLoop: RafLoop;

  private renderer: THREE.WebGLRenderer | null = null;
  private canvasEl: HTMLCanvasElement | null = null;
  private scene: THREE.Scene | null = null;
  private camera: THREE.PerspectiveCamera | null = null;
  private bookGroup: THREE.Group | null = null;
  private shadowPlane: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial> | null = null;
  private shadowUniforms: BookShadowUniforms | null = null;
  private leftStackMesh: THREE.Mesh<THREE.BoxGeometry, THREE.MeshBasicMaterial> | null = null;
  private rightStackMesh: THREE.Mesh<THREE.BoxGeometry, THREE.MeshBasicMaterial> | null = null;

  private sheetGeometry: THREE.BoxGeometry | null = null;
  private sheets: SheetSlot[] = [];

  private readonly textureMap = new Map<number, THREE.Texture>();
  private readonly pageAspects = new Map<number, number>();

  private docInfo: BookDocumentInfo = {
    pageCount: 0,
    pageAspectRatio: 0.707,
    hardMode: 'none',
    duration: 700,
    stiffness: 1.5,
  };

  private pageWidth = BASE_PAGE_HEIGHT * 0.707;
  private pageHeight = BASE_PAGE_HEIGHT;

  private currentPage = 1;
  private currentSpreadIndex = 0;
  private pageMode: PageMode = 'double';
  private direction: Direction = 'ltr';

  private zoom = 1;
  private readonly minZoom = 1;
  private readonly maxZoom = 3.2;
  private zoomRatio = 1.25;
  private scrollWheelEnabled = true;
  private panX = 0;
  private panY = 0;
  private targetPanX = 0;
  private targetPanY = 0;

  private bookCenterX = 0;

  private viewportWidth = 800;
  private viewportHeight = 600;

  // Interactive drag state (all inside engine, zero React involvement at 60fps)
  private draggingSheet: SheetSlot | null = null;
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

    const width = Math.max(container.clientWidth, 320);
    const height = Math.max(container.clientHeight, 240);
    this.viewportWidth = width;
    this.viewportHeight = height;

    const canvas = document.createElement('canvas');
    this.canvasEl = canvas;
    canvas.className = 'fb-canvas fb-webgl-canvas';
    canvas.style.display = 'block';
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.touchAction = 'none';
    container.appendChild(canvas);

    const context = canvas.getContext('webgl2', {
      alpha: true,
      antialias: true,
      powerPreference: 'high-performance',
    });

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      context: context ?? undefined,
      alpha: true,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(width, height, false);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NoToneMapping;

    this.scene = new THREE.Scene();

    this.camera = new THREE.PerspectiveCamera(24, width / height, 0.1, 100);
    this.camera.position.set(0, 0, 5.2);
    this.camera.lookAt(0, 0, 0);

    const ambient = new THREE.AmbientLight('#ffffff', 0.85);
    this.scene.add(ambient);

    const keyLight = new THREE.DirectionalLight('#fffdf8', 0.5);
    keyLight.position.set(-1.5, 2.5, 4);
    this.scene.add(keyLight);

    this.bookGroup = new THREE.Group();
    this.scene.add(this.bookGroup);

    const { material: shadowMat, uniforms: shadowUniforms } = createBookShadowMaterial();
    this.shadowUniforms = shadowUniforms;
    const shadowGeo = new THREE.PlaneGeometry(1, 1);
    this.shadowPlane = new THREE.Mesh(shadowGeo, shadowMat);
    this.shadowPlane.position.set(0, 0, -0.085);
    this.shadowPlane.renderOrder = -10;
    this.bookGroup.add(this.shadowPlane);

    // Paper-edge colour for the page block. Basic material keeps this neutral
    // so the stack never reads as a dark slab next to bright pages.
    const stackMat = new THREE.MeshBasicMaterial({ color: '#f1eee7' });
    this.leftStackMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), stackMat);
    this.rightStackMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), stackMat.clone());
    this.leftStackMesh.visible = false;
    this.rightStackMesh.visible = false;
    this.bookGroup.add(this.leftStackMesh);
    this.bookGroup.add(this.rightStackMesh);

    this.buildSheetPool();
    this.bindEvents(container);
    this.fitCamera();
    this.syncBookLayout(true);
    this.rafLoop.requestFrame();
  }

  public setDocumentInfo(info: BookDocumentInfo): void {
    this.docInfo = info;
    this.pageAspects.clear();
    this.pageHeight = BASE_PAGE_HEIGHT;
    this.pageWidth = BASE_PAGE_HEIGHT * clamp(info.pageAspectRatio || 0.707, 0.4, 1.8);
    this.rebuildGeometryForAspect();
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
    this.syncBookLayout(true);
    this.fitCamera();
    this.rafLoop.requestFrame();
  }

  public gotoPage(page: number, immediate = false): void {
    if (this.docInfo.pageCount <= 0) return;
    const clampedPage = clamp(Math.round(page), 1, this.docInfo.pageCount);
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) immediate = true;
    const targetSpread = pageToSpreadIndex(clampedPage, this.pageMode);

    if (clampedPage === this.currentPage && targetSpread === this.currentSpreadIndex && !immediate) {
      return;
    }

    const prevPage = this.currentPage;
    const prevSpread = this.currentSpreadIndex;
    this.currentPage = clampedPage;
    this.currentSpreadIndex = targetSpread;

    if (!immediate && prevPage !== clampedPage) {
      this.setAnimating(true);
      this.callbacks.onFlipStart(prevPage, clampedPage);
    }

    this.callbacks.onPageChange(clampedPage);
    this.syncBookLayout(immediate, prevSpread);
    this.callbacks.onRequestPages(this.getVisiblePages());
    this.rafLoop.requestFrame();

    if (immediate) {
      this.setAnimating(false);
      this.callbacks.onFlipEnd(clampedPage);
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
    this.fitCamera();
    this.syncBookLayout(true);
    this.callbacks.onRequestPages(this.getVisiblePages());
    this.emitSpreadLayouts();
    this.rafLoop.requestFrame();
  }

  public setDirection(direction: Direction): void {
    if (this.direction === direction) return;
    this.direction = direction;
    this.syncBookLayout(true);
    this.callbacks.onRequestPages(this.getVisiblePages());
    this.emitSpreadLayouts();
    this.rafLoop.requestFrame();
  }

  public setTheme(theme: ResolvedTheme): void {
    const paperColor = theme === 'dark' ? '#f4f2ec' : '#fbfaf6';
    const edgeColor = theme === 'dark' ? '#b8b4aa' : '#e4dfd4';
    for (const slot of this.sheets) {
      slot.uniforms.uPaperColor.value.set(paperColor);
      slot.uniforms.uEdgeColor.value.set(edgeColor);
    }
    if (this.shadowPlane) {
      if (this.shadowUniforms) {
        this.shadowUniforms.uStrength.value = theme === 'dark' ? 0.52 : 0.34;
      }
    }
    this.rafLoop.requestFrame();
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
    // Pan is in world units. Preserve the point under the cursor as the camera moves.
    const scale = this.worldPerPixel() * (this.zoom / nextZoom - 1);
    this.panX = this.targetPanX = nextZoom === 1 ? 0 : this.panX + x * scale;
    this.panY = this.targetPanY = nextZoom === 1 ? 0 : this.panY - y * scale;
    this.zoom = nextZoom;
    this.fitCamera();
    this.callbacks.onZoomChange(this.zoom, this.minZoom, this.maxZoom);
    this.emitSpreadLayouts();
    this.rafLoop.requestFrame();
  }

  public zoomBy(delta: number): void {
    const step = delta > 0 ? this.zoomRatio : 1 / this.zoomRatio;
    this.setZoom(this.zoom * step);
  }

  public resize(width: number, height: number): void {
    if (!this.renderer || !this.camera || !this.scene || this.disposed) return;
    this.viewportWidth = Math.max(1, width);
    this.viewportHeight = Math.max(1, height);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (this.renderer.getPixelRatio() !== dpr) this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(this.viewportWidth, this.viewportHeight, false);
    this.camera.aspect = this.viewportWidth / this.viewportHeight;
    this.fitCamera();
    this.emitSpreadLayouts();
    // ResizeObserver runs after RAF. Repaint the cleared drawing buffer before compositing.
    this.renderer.render(this.scene, this.camera);
  }

  public setPageTexture(pageNumber: number, data: PageTextureData): void {
    if (this.disposed) return;
    const oldTex = this.textureMap.get(pageNumber);
    if (oldTex) {
      oldTex.dispose();
    }

    const texture = new THREE.Texture(data.bitmap as unknown as HTMLImageElement);
    texture.flipY = false;
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = false;
    texture.needsUpdate = true;

    this.textureMap.set(pageNumber, texture);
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
    this.assignTexturesToSheets();
    if (aspectChanged) this.emitSpreadLayouts();
    this.rafLoop.requestFrame();
  }

  public clearPageTexture(pageNumber: number): void {
    if (this.disposed) return;
    const tex = this.textureMap.get(pageNumber);
    if (tex) {
      tex.dispose();
      this.textureMap.delete(pageNumber);
    }
    const hadAspect = this.pageAspects.delete(pageNumber);
    if (tex || hadAspect) {
      this.assignTexturesToSheets();
      this.emitSpreadLayouts();
      this.rafLoop.requestFrame();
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
    if (!this.camera || !this.bookGroup || this.docInfo.pageCount <= 0) {
      return [];
    }

    const visiblePages = this.getVisiblePages();
    const layouts: SpreadSlotLayout[] = [];
    const halfH = this.pageHeight * 0.5;

    for (const pageNumber of visiblePages) {
      const isRightSide =
        this.pageMode === 'single'
          ? true
          : this.direction === 'rtl'
            ? pageNumber % 2 === 0
            : pageNumber === 1 || pageNumber % 2 === 1;

      const minX = isRightSide ? 0 : -this.pageWidth;
      const maxX = isRightSide ? this.pageWidth : 0;

      const topLeft = this.projectLocalToScreen(minX + this.bookCenterX, halfH, 0);
      const bottomRight = this.projectLocalToScreen(maxX + this.bookCenterX, -halfH, 0);

      const x = Math.min(topLeft.x, bottomRight.x);
      const y = Math.min(topLeft.y, bottomRight.y);
      const w = Math.abs(bottomRight.x - topLeft.x);
      const h = Math.abs(bottomRight.y - topLeft.y);
      const aspect = this.pageAspects.get(pageNumber) ?? this.docInfo.pageAspectRatio;
      const content = fitPageContentRect(w, h, aspect);

      layouts.push({
        pageNumber,
        side: this.pageMode === 'single' ? 'single' : isRightSide ? 'right' : 'left',
        x,
        y,
        width: w,
        height: h,
        contentX: x + content.x,
        contentY: y + content.y,
        contentWidth: content.width,
        contentHeight: content.height,
      });
    }

    return layouts;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.rafLoop.dispose();

    const canvas = this.renderer?.domElement;
    const mountedCanvas = canvas ?? this.canvasEl;
    if (mountedCanvas) {
      this.unbindGestures?.();
      mountedCanvas.remove();
    }
    this.canvasEl = null;

    for (const tex of this.textureMap.values()) {
      tex.dispose();
    }
    this.textureMap.clear();

    for (const slot of this.sheets) {
      slot.mesh.material.dispose();
    }
    this.sheets = [];

    this.sheetGeometry?.dispose();
    this.sheetGeometry = null;

    if (this.shadowPlane) {
      this.shadowPlane.geometry.dispose();
      this.shadowPlane.material.dispose();
      this.shadowPlane = null;
    }
    if (this.leftStackMesh) {
      this.leftStackMesh.geometry.dispose();
      this.leftStackMesh.material.dispose();
      this.leftStackMesh = null;
    }
    if (this.rightStackMesh) {
      this.rightStackMesh.geometry.dispose();
      this.rightStackMesh.material.dispose();
      this.rightStackMesh = null;
    }

    this.renderer?.dispose();
    this.renderer = null;
    this.scene = null;
    this.camera = null;
    this.bookGroup = null;
  }

  private buildSheetPool(): void {
    if (!this.bookGroup) return;
    this.sheetGeometry = this.createSheetGeometry(this.pageWidth, this.pageHeight);

    for (let i = 0; i < SHEET_POOL_SIZE; i++) {
      const { material, uniforms } = createPageCurlMaterial(this.pageWidth, this.pageHeight);
      const mesh = new THREE.Mesh(this.sheetGeometry, material);
      mesh.visible = false;
      mesh.frustumCulled = false;
      this.bookGroup.add(mesh);

      this.sheets.push({
        mesh,
        uniforms,
        sheetIndex: -1,
        frontPage: 0,
        backPage: 0,
        progress: 0,
        targetProgress: 0,
        velocity: 0,
        cornerBias: 0,
        targetCornerBias: 0,
        isHard: false,
        visible: false,
      });
    }
  }

  private createSheetGeometry(width: number, height: number): THREE.BoxGeometry {
    const geo = new THREE.BoxGeometry(
      width,
      height,
      SHEET_THICKNESS,
      SEGMENT_X,
      SEGMENT_Y,
      1,
    );
    // Anchor at the spine (x = 0) extending to +width
    geo.translate(width / 2, 0, 0);
    return geo;
  }

  private rebuildGeometryForAspect(): void {
    const newGeo = this.createSheetGeometry(this.pageWidth, this.pageHeight);
    for (const slot of this.sheets) {
      slot.mesh.geometry = newGeo;
      slot.uniforms.uPageWidth.value = this.pageWidth;
      slot.uniforms.uPageHeight.value = this.pageHeight;
    }
    this.sheetGeometry?.dispose();
    this.sheetGeometry = newGeo;
  }

  private syncBookLayout(immediate: boolean, prevSpreadIndex?: number): void {
    const totalSheets = getTotalSheets(this.docInfo.pageCount, this.pageMode);
    if (totalSheets === 0) return;

    const maxSpread = getMaxSpreadIndex(this.docInfo.pageCount, this.pageMode);
    const activeSpread = clamp(this.currentSpreadIndex, 0, maxSpread);

    const prevSpread = prevSpreadIndex ?? activeSpread;
    const spreadDelta = activeSpread - prevSpread;
    // Only single-spread steps turn a physical sheet. Larger jumps snap.
    const canAnimate = !immediate && Math.abs(spreadDelta) === 1;

    // Desired physical sheets around the active spread. The turning sheet of a
    // one-spread step always lives inside both the previous and the next window.
    const desired = getSheetWindow(activeSpread, totalSheets, SHEET_WINDOW_SIZE);

    // Keep existing slots bound to their physical sheet so an in-flight turn
    // continues from its current progress instead of snapping/restarting.
    const assigned = new Map<number, SheetSlot>();
    const usedSlots = new Set<SheetSlot>();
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

    for (const sheetNumber of desired) {
      let slot = assigned.get(sheetNumber) ?? null;
      const isNewAssignment = slot === null;
      if (!slot) {
        slot = freeSlots[freeCursor++] ?? null;
        if (!slot) break;
        assigned.set(sheetNumber, slot);
        usedSlots.add(slot);
      }

      slot.sheetIndex = sheetNumber;
      const faces = getSheetFacePages(
        sheetNumber,
        this.pageMode,
        this.docInfo.pageCount,
        this.direction,
      );
      slot.frontPage = faces.frontPage;
      slot.backPage = faces.backPage;

      slot.isHard = isHardPage(this.docInfo.hardMode, sheetNumber, totalSheets);
      slot.uniforms.uIsHard.value = slot.isHard ? 1 : 0;
      slot.uniforms.uCurlStrength.value = clamp(this.docInfo.stiffness * 0.45, 0.15, 1.0);
      slot.visible = true;
      slot.mesh.visible = true;

      const targetProg = getRestingProgressForSheet(
        sheetNumber,
        activeSpread,
        this.pageMode,
        this.direction,
      );
      // Keep the outer pool slots grounded so recycling a page during rapid
      // turns never removes the last stationary sheet on either side.
      const insidePool = isInsideSheetPool(sheetNumber, activeSpread, SHEET_WINDOW_SIZE);
      setTurnTarget(slot, targetProg, canAnimate && !isNewAssignment && insidePool);
      if (!canAnimate || isNewAssignment) {
        slot.cornerBias = 0;
        slot.targetCornerBias = 0;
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
      slot.mesh.visible = false;
      slot.sheetIndex = -1;
      slot.frontPage = 0;
      slot.backPage = 0;
      slot.progress = 0;
      slot.targetProgress = 0;
      slot.velocity = 0;
      slot.cornerBias = 0;
      slot.targetCornerBias = 0;
    }

    this.updateShadowPlane();
    this.assignTexturesToSheets();
  }

  private updateShadowPlane(): void {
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
    const shadowCenterX = (right - left) * this.pageWidth * 0.5;
    this.bookCenterX = shift * this.pageWidth;
    if (!this.shadowPlane) return;
    const maxStackDepth = 0.045;
    const bookWidth = (left + right) * this.pageWidth;

    // The shadow plane is larger than the book so the shader can paint a soft,
    // feathered penumbra outside the paper edges (instead of a hard rectangle).
    const planeWidth = bookWidth + 0.62;
    const planeHeight = this.pageHeight + 0.62;
    this.shadowPlane.scale.set(planeWidth, planeHeight, 1);
    this.shadowPlane.position.set(shadowCenterX, 0, -maxStackDepth - 0.065);

    if (this.shadowUniforms) {
      this.shadowUniforms.uPlaneSize.value.set(planeWidth, planeHeight);
      this.shadowUniforms.uBookHalf.value.set(bookWidth * 0.5, this.pageHeight * 0.5);
      this.shadowUniforms.uShadowOffset.value.set(0.018, -0.045);
    }
  }

  private assignTexturesToSheets(): void {
    for (const slot of this.sheets) {
      if (!slot.visible) continue;
      const frontTex = this.textureMap.get(slot.frontPage) ?? null;
      const backTex = this.textureMap.get(slot.backPage) ?? null;
      slot.uniforms.uFrontMap.value = frontTex;
      slot.uniforms.uHasFrontMap.value = frontTex ? 1 : 0;
      slot.uniforms.uBackMap.value = backTex;
      slot.uniforms.uHasBackMap.value = backTex ? 1 : 0;
      this.assignFitUniform(slot.uniforms.uFrontFit, slot.frontPage);
      this.assignFitUniform(slot.uniforms.uBackFit, slot.backPage);
    }
  }

  private assignFitUniform(
    uniform: THREE.IUniform<THREE.Vector4>,
    pageNumber: number,
  ): void {
    if (pageNumber <= 0) {
      uniform.value.set(0, 0, 1, 1);
      return;
    }
    const aspect = this.pageAspects.get(pageNumber) ?? this.docInfo.pageAspectRatio;
    const fit = fitPageContentRect(this.pageWidth, this.pageHeight, aspect);
    uniform.value.set(
      fit.x / Math.max(1e-6, this.pageWidth),
      fit.y / Math.max(1e-6, this.pageHeight),
      fit.width / Math.max(1e-6, this.pageWidth),
      fit.height / Math.max(1e-6, this.pageHeight),
    );
  }

  private tick(dt: number): boolean {
    if (this.disposed || !this.renderer || !this.scene || !this.camera || !this.bookGroup) {
      return false;
    }

    let needsMoreFrames = false;

    // Smooth camera pan
    const panDiffX = this.targetPanX - this.panX;
    const panDiffY = this.targetPanY - this.panY;
    if (Math.abs(panDiffX) > 0.0005 || Math.abs(panDiffY) > 0.0005) {
      this.panX += panDiffX * Math.min(1, dt * 26);
      this.panY += panDiffY * Math.min(1, dt * 26);
      needsMoreFrames = true;
    } else {
      this.panX = this.targetPanX;
      this.panY = this.targetPanY;
      if (panDiffX || panDiffY) this.emitSpreadLayouts();
    }

    this.bookGroup.position.y = this.panY;

    let anySheetMoving = false;
    let maxTurnFactor = 0;
    let shadowEdge = 0;
    const durationSec = Math.max(0.18, this.docInfo.duration / 1000);
    const totalSheets = getTotalSheets(this.docInfo.pageCount, this.pageMode);
    let leftWeight = 0;
    let rightWeight = 0;
    const order = this.direction === 'rtl' && this.pageMode !== 'single' ? -1 : 1;
    let topLeft: SheetSlot | undefined;
    let topRight: SheetSlot | undefined;
    let leftGrounded = 0;
    let rightGrounded = 0;

    for (const slot of this.sheets) {
      if (!slot.visible) continue;

      if (slot !== this.draggingSheet) {
        if (advancePage(slot, durationSec, dt)) {
          anySheetMoving = true;
          needsMoreFrames = true;
        }

        const cornerDiff = slot.targetCornerBias - slot.cornerBias;
        if (Math.abs(cornerDiff) > 0.002) {
          slot.cornerBias += cornerDiff * Math.min(1, dt * 12);
          needsMoreFrames = true;
        } else {
          slot.cornerBias = slot.targetCornerBias;
        }
      } else {
        anySheetMoving = true;
        needsMoreFrames = true;
      }

      const turnFactor = Math.sin(slot.progress * Math.PI);
      if (turnFactor > maxTurnFactor) {
        maxTurnFactor = turnFactor;
        shadowEdge = Math.cos(slot.progress * Math.PI);
      }

      // Only draw the exposed face of each stack and any sheets in flight.
      if (slot.progress === 0 && (!topRight || order * (slot.sheetIndex - topRight.sheetIndex) < 0)) {
        topRight = slot;
      }
      if (slot.progress === 1 && (!topLeft || order * (slot.sheetIndex - topLeft.sheetIndex) > 0)) {
        topLeft = slot;
      }

      // In single-page mode, fade turning sheet as it passes 90 degrees
      if (this.pageMode === 'single') {
        slot.uniforms.uOpacity.value = slot.progress < 0.5 ? 1 - slot.progress * 0.4 : 0;
      } else {
        slot.uniforms.uOpacity.value = 1;
      }

      slot.uniforms.uProgress.value = slot.progress;
      slot.uniforms.uCornerBias.value = slot.cornerBias;
      const distance = Math.abs(slot.sheetIndex - this.currentSpreadIndex);
      slot.mesh.renderOrder = slot.progress > 0 && slot.progress < 1
        ? Math.round(100 - distance * 2 + turnFactor * 50)
        : 0;

      const progress = clamp(slot.progress, 0, 1);
      const leftness = progress;
      leftWeight += leftness;
      rightWeight += 1 - leftness;
      if (leftness >= 0.98) leftGrounded += 1;
      if (1 - leftness >= 0.98) rightGrounded += 1;
    }

    this.updateShadowPlane();
    this.bookGroup.position.x = this.bookCenterX + this.panX;
    this.updateStackMeshesFromProgress(leftWeight, rightWeight, leftGrounded, rightGrounded, totalSheets);

    // Apply subtle dynamic shadow on resting sheets while a sheet turns overhead
    const facing = 1 - Math.abs(this.bookCenterX * 2 / this.pageWidth);
    for (const slot of this.sheets) {
      if (!slot.visible) continue;
      const inFlight = slot.progress > 0 && slot.progress < 1;
      slot.mesh.visible = inFlight ||
        slot === topRight || (this.pageMode !== 'single' && slot === topLeft);
      // Resting pages must not compete for depth with a nearly coplanar
      // landing sheet. Only overlapping turns need depth between sheets.
      slot.mesh.material.depthWrite = inFlight || !anySheetMoving;
      slot.uniforms.uGutterStrength.value = facing;
      const isTurning = Math.sin(slot.progress * Math.PI) > 0.05;
      const side = slot.progress < 0.5 ? 1 : -1;
      slot.uniforms.uShadowEdge.value = Math.abs(shadowEdge);
      slot.uniforms.uShadowReceive.value = isTurning
        ? 0
        : maxTurnFactor * clamp(0.5 + side * shadowEdge * 6, 0, 1);
    }

    if (this.animatingFlag && !anySheetMoving) {
      this.setAnimating(false);
      this.callbacks.onFlipEnd(this.currentPage);
      this.emitSpreadLayouts();
    }

    this.renderer.render(this.scene, this.camera);
    return needsMoreFrames;
  }

  private updateStackMeshesFromProgress(
    leftWeight: number,
    rightWeight: number,
    leftGrounded: number,
    rightGrounded: number,
    totalSheets: number,
  ): void {
    if (!this.leftStackMesh || !this.rightStackMesh) return;

    if (this.pageMode === 'single') {
      this.leftStackMesh.visible = false;
      this.rightStackMesh.visible = false;
      return;
    }

    const maxStackDepth = 0.045;
    const safeTotal = Math.max(1, totalSheets);
    const leftDepth = Math.max(0.004, (leftWeight / safeTotal) * maxStackDepth);
    const rightDepth = Math.max(0.004, (rightWeight / safeTotal) * maxStackDepth);

    // Only reveal a stack once at least one page has actually landed on it.
    // While the cover turns, its left stack does not exist yet, so showing a
    // slab there would look like an untextured page underneath the curl.
    this.leftStackMesh.visible = leftGrounded > 0;
    this.leftStackMesh.scale.set(this.pageWidth * 0.992, this.pageHeight * 0.992, leftDepth);
    this.leftStackMesh.position.set(-this.pageWidth * 0.5, 0, -leftDepth * 0.5 - 0.055);

    this.rightStackMesh.visible = rightGrounded > 0;
    this.rightStackMesh.scale.set(this.pageWidth * 0.992, this.pageHeight * 0.992, rightDepth);
    this.rightStackMesh.position.set(this.pageWidth * 0.5, 0, -rightDepth * 0.5 - 0.055);
  }

  private setAnimating(next: boolean): void {
    this.animatingFlag = next;
  }

  private worldPerPixel(): number {
    if (!this.camera) return 0;
    return 2 * this.camera.position.z * Math.tan(this.camera.fov * Math.PI / 360) / this.viewportHeight;
  }

  private fitCamera(): void {
    if (!this.camera) return;
    const fovRad = (this.camera.fov * Math.PI) / 180;
    const spreadWidth = this.pageMode === 'single' ? this.pageWidth : this.pageWidth * 2;
    const aspect = Math.max(0.2, this.viewportWidth / Math.max(1, this.viewportHeight));

    const padFactor = 1.075;
    const distV = (this.pageHeight * padFactor) / (2 * Math.tan(fovRad / 2));
    const distH = (spreadWidth * padFactor) / (2 * Math.tan(fovRad / 2) * aspect);
    const baseDist = Math.max(distV, distH);

    this.camera.aspect = aspect;
    this.camera.position.z = baseDist / this.zoom;
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
  }

  private projectLocalToScreen(x: number, y: number, z: number): { x: number; y: number } {
    if (!this.camera) return { x: 0, y: 0 };
    const v = new THREE.Vector3(x + this.panX, y + this.panY, z);
    v.project(this.camera);
    return {
      x: ((v.x + 1) * 0.5) * this.viewportWidth,
      y: ((1 - v.y) * 0.5) * this.viewportHeight,
    };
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
        const worldScale = this.worldPerPixel();
        const halfWidth = this.pageWidth * this.getVisiblePages().length / 2;
        const maxPanX = Math.max(0, halfWidth - (this.viewportWidth / 2 - 16) * worldScale);
        const maxPanY = Math.max(0, this.pageHeight / 2 - (this.viewportHeight / 2 - 16) * worldScale);
        this.targetPanX = clamp(this.targetPanX + dx * worldScale, -maxPanX, maxPanX);
        this.targetPanY = clamp(this.targetPanY - dy * worldScale, -maxPanY, maxPanY);
        this.rafLoop.requestFrame();
      },
      tap: (right) => right ? this.next() : this.prev(),
      drag: (right, amount, corner) => {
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
        sheet.cornerBias = corner;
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

export { spreadIndexToPage };
