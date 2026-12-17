import * as THREE from 'three';
import { stepTurn } from '../stepTurn';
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
  cornerBias: number;
  targetCornerBias: number;
  isHard: boolean;
  visible: boolean;
}

const SHEET_POOL_SIZE = 7;
const BASE_PAGE_HEIGHT = 2.0;
const SHEET_THICKNESS = 0.008;
const SEGMENT_X = 36;
const SEGMENT_Y = 12;

export class WebGLFlipEngine implements FlipEngine {
  public readonly kind = 'webgl' as const;

  private readonly callbacks: FlipEngineCallbacks;
  private readonly rafLoop: RafLoop;

  private container: HTMLElement | null = null;
  private renderer: THREE.WebGLRenderer | null = null;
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
  private panX = 0;
  private panY = 0;
  // Matches the online layout, where the book sits slightly above the vertical
  // centre so the bottom toolbar never overlaps the lower page edge/shadow.
  private readonly bookOffsetY = 0.061;
  private targetPanX = 0;
  private targetPanY = 0;

  private bookCenterX = 0;
  private targetBookCenterX = 0;

  private viewportWidth = 800;
  private viewportHeight = 600;

  // Interactive drag state (all inside engine, zero React involvement at 60fps)
  private draggingSheet: SheetSlot | null = null;
  private dragStartX = 0;
  private dragStartY = 0;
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
    this.container = container;

    const width = Math.max(container.clientWidth, 320);
    const height = Math.max(container.clientHeight, 240);
    this.viewportWidth = width;
    this.viewportHeight = height;

    const canvas = document.createElement('canvas');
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

    this.camera = new THREE.PerspectiveCamera(32, width / height, 0.1, 100);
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
    this.bindEvents(canvas);
    this.fitCamera();
    this.syncBookLayout(true);
    this.rafLoop.requestFrame();
  }

  public setDocumentInfo(info: BookDocumentInfo): void {
    this.docInfo = info;
    this.pageHeight = BASE_PAGE_HEIGHT;
    this.pageWidth = BASE_PAGE_HEIGHT * clamp(info.pageAspectRatio || 0.707, 0.4, 1.8);
    this.rebuildGeometryForAspect();
    this.currentSpreadIndex = pageToSpreadIndex(this.currentPage, this.pageMode);
    this.syncBookLayout(true);
    this.fitCamera();
    this.rafLoop.requestFrame();
  }

  public gotoPage(page: number, immediate = false): void {
    if (this.docInfo.pageCount <= 0) return;
    const clampedPage = clamp(Math.round(page), 1, this.docInfo.pageCount);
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
    const step = this.pageMode === 'single' ? 1 : 2;
    const delta = this.direction === 'rtl' ? -step : step;
    const target = clamp(this.currentPage + delta, 1, this.docInfo.pageCount);
    this.gotoPage(target);
  }

  public prev(): void {
    if (this.docInfo.pageCount <= 0) return;
    const step = this.pageMode === 'single' ? 1 : 2;
    const delta = this.direction === 'rtl' ? step : -step;
    const target = clamp(this.currentPage + delta, 1, this.docInfo.pageCount);
    this.gotoPage(target);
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

  public setZoom(zoom: number): void {
    const nextZoom = clamp(zoom, this.minZoom, this.maxZoom);
    if (Math.abs(nextZoom - this.zoom) < 0.001) return;
    this.zoom = nextZoom;
    if (this.zoom <= 1.001) {
      this.zoom = 1;
      this.targetPanX = 0;
      this.targetPanY = 0;
    }
    this.fitCamera();
    this.callbacks.onZoomChange(this.zoom, this.minZoom, this.maxZoom);
    this.emitSpreadLayouts();
    this.rafLoop.requestFrame();
  }

  public zoomBy(delta: number): void {
    const step = delta > 0 ? 1.25 : 1 / 1.25;
    this.setZoom(this.zoom * step);
  }

  public resize(width: number, height: number): void {
    if (!this.renderer || !this.camera || this.disposed) return;
    this.viewportWidth = Math.max(1, width);
    this.viewportHeight = Math.max(1, height);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(this.viewportWidth, this.viewportHeight, false);
    this.camera.aspect = this.viewportWidth / this.viewportHeight;
    this.fitCamera();
    this.emitSpreadLayouts();
    this.rafLoop.requestFrame();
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
    this.assignTexturesToSheets();
    this.rafLoop.requestFrame();
  }

  public clearPageTexture(pageNumber: number): void {
    const tex = this.textureMap.get(pageNumber);
    if (tex) {
      tex.dispose();
      this.textureMap.delete(pageNumber);
      this.assignTexturesToSheets();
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

      layouts.push({
        pageNumber,
        side: this.pageMode === 'single' ? 'single' : isRightSide ? 'right' : 'left',
        x,
        y,
        width: w,
        height: h,
      });
    }

    return layouts;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.rafLoop.dispose();

    const canvas = this.renderer?.domElement;
    if (canvas) {
      this.unbindEvents(canvas);
      canvas.remove();
    }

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
    this.container = null;
  }

  private buildSheetPool(): void {
    if (!this.bookGroup) return;
    this.sheetGeometry = this.createSheetGeometry(this.pageWidth, this.pageHeight);

    for (let i = 0; i < SHEET_POOL_SIZE; i++) {
      const { material, uniforms } = createPageCurlMaterial(
        this.pageWidth,
        this.pageHeight,
        SHEET_THICKNESS,
      );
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

  private getTotalSheets(): number {
    if (this.docInfo.pageCount <= 0) return 0;
    if (this.pageMode === 'single') return this.docInfo.pageCount;
    return Math.ceil(this.docInfo.pageCount / 2);
  }

  /**
   * Where a physical sheet rests for a given spread: progress 0 = right stack
   * (front page showing), progress 1 = left stack (back page showing).
   */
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
    return restsOnLeft ? 1.0 : 0.0;
  }

  private syncBookLayout(immediate: boolean, prevSpreadIndex?: number): void {
    const totalSheets = this.getTotalSheets();
    if (totalSheets === 0) return;

    const maxSpread = getMaxSpreadIndex(this.docInfo.pageCount, this.pageMode);
    const activeSpread = clamp(this.currentSpreadIndex, 0, maxSpread);
    const isRtl = this.direction === 'rtl';

    // Center the single-cover or single-page spread gracefully
    if (this.pageMode === 'single') {
      this.targetBookCenterX = -this.pageWidth * 0.5;
    } else if (activeSpread === 0) {
      this.targetBookCenterX = isRtl ? this.pageWidth * 0.5 : -this.pageWidth * 0.5;
    } else if (
      activeSpread === totalSheets &&
      this.docInfo.pageCount % 2 === 0
    ) {
      this.targetBookCenterX = isRtl ? -this.pageWidth * 0.5 : this.pageWidth * 0.5;
    } else {
      this.targetBookCenterX = 0;
    }

    if (immediate) {
      this.bookCenterX = this.targetBookCenterX;
    }

    const prevSpread = prevSpreadIndex ?? activeSpread;
    const spreadDelta = activeSpread - prevSpread;
    // Only single-spread steps turn a physical sheet. Larger jumps snap.
    const canAnimate = !immediate && Math.abs(spreadDelta) === 1;

    // Desired physical sheets around the active spread. The turning sheet of a
    // one-spread step always lives inside both the previous and the next window.
    const halfPool = Math.floor(SHEET_POOL_SIZE / 2);
    const desired: number[] = [];
    for (let offset = -halfPool; offset <= SHEET_POOL_SIZE - halfPool - 1; offset++) {
      const sheetNumber = activeSpread + offset;
      if (sheetNumber >= 0 && sheetNumber < totalSheets) {
        desired.push(sheetNumber);
      }
    }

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

    const freeSlots = this.sheets.filter((slot) => !usedSlots.has(slot));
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
      if (this.pageMode === 'single') {
        slot.frontPage = sheetNumber + 1;
        slot.backPage = 0;
      } else {
        slot.frontPage = sheetNumber * 2 + 1;
        slot.backPage =
          sheetNumber * 2 + 2 <= this.docInfo.pageCount ? sheetNumber * 2 + 2 : 0;
      }

      slot.isHard = isHardPage(this.docInfo.hardMode, sheetNumber, totalSheets);
      slot.uniforms.uIsHard.value = slot.isHard ? 1 : 0;
      slot.uniforms.uIsSingleMode.value = this.pageMode === 'single' ? 1 : 0;
      slot.uniforms.uCurlStrength.value = clamp(this.docInfo.stiffness * 0.45, 0.15, 1.0);
      slot.visible = true;
      slot.mesh.visible = true;

      const targetProg = this.restingTargetForSheet(sheetNumber, activeSpread, isRtl);
      slot.targetProgress = targetProg;

      if (isNewAssignment) {
        // Newly entering sheets start at rest on their final side.
        slot.progress = targetProg;
        slot.velocity = 0;
        slot.cornerBias = 0;
        slot.targetCornerBias = 0;
      } else if (immediate || !canAnimate) {
        slot.progress = targetProg;
        slot.velocity = 0;
        slot.cornerBias = 0;
        slot.targetCornerBias = 0;
      }
      // Otherwise the slot already exists: the turning sheet keeps its current
      // progress, and tick() drives it smoothly toward targetProgress.
    }

    const assignedSlots = new Set(assigned.values());
    for (const slot of this.sheets) {
      if (assignedSlots.has(slot)) continue;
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

    this.updateShadowPlane(activeSpread, totalSheets, isRtl);
    this.assignTexturesToSheets();
  }

  private updateShadowPlane(
    activeSpread: number,
    totalSheets: number,
    isRtl: boolean,
  ): void {
    if (!this.shadowPlane) return;

    const maxStackDepth = 0.045;

    const isSingleCover = this.pageMode !== 'single' && activeSpread === 0;
    const isSingleEnd =
      this.pageMode !== 'single' &&
      activeSpread === totalSheets &&
      this.docInfo.pageCount % 2 === 0;

    let shadowCenterX = 0;
    let bookWidth = this.pageWidth * 2;
    if (this.pageMode === 'single') {
      shadowCenterX = this.pageWidth * 0.5;
      bookWidth = this.pageWidth;
    } else if (isSingleCover) {
      shadowCenterX = isRtl ? -this.pageWidth * 0.5 : this.pageWidth * 0.5;
      bookWidth = this.pageWidth;
    } else if (isSingleEnd) {
      shadowCenterX = isRtl ? this.pageWidth * 0.5 : -this.pageWidth * 0.5;
      bookWidth = this.pageWidth;
    }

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
    }
  }

  private tick(dt: number): boolean {
    if (this.disposed || !this.renderer || !this.scene || !this.camera || !this.bookGroup) {
      return false;
    }

    let needsMoreFrames = false;

    // Smooth book horizontal centering
    const centerDiff = this.targetBookCenterX - this.bookCenterX;
    if (Math.abs(centerDiff) > 0.0005) {
      this.bookCenterX += centerDiff * Math.min(1, dt * 10);
      needsMoreFrames = true;
    } else {
      this.bookCenterX = this.targetBookCenterX;
    }

    // Smooth camera pan
    const panDiffX = this.targetPanX - this.panX;
    const panDiffY = this.targetPanY - this.panY;
    if (Math.abs(panDiffX) > 0.0005 || Math.abs(panDiffY) > 0.0005) {
      this.panX += panDiffX * Math.min(1, dt * 16);
      this.panY += panDiffY * Math.min(1, dt * 16);
      needsMoreFrames = true;
    } else {
      this.panX = this.targetPanX;
      this.panY = this.targetPanY;
    }

    this.bookGroup.position.x = this.bookCenterX + this.panX;
    this.bookGroup.position.y = this.panY + this.bookOffsetY;

    let anySheetMoving = false;
    let maxTurnFactor = 0;
    const durationSec = Math.max(0.18, this.docInfo.duration / 1000);
    // Critically damped spring stiffness derived from configured duration
    const omega = 7.5 / durationSec;
    const activeSpread = this.currentSpreadIndex;
    const totalSheets = this.getTotalSheets();
    const hasFacingPair =
      this.pageMode !== 'single' &&
      activeSpread >= 1 &&
      activeSpread * 2 + 1 <= this.docInfo.pageCount;
    const isRtl = this.direction === 'rtl';
    let leftWeight = 0;
    let rightWeight = 0;
    let leftGrounded = 0;
    let rightGrounded = 0;

    for (const slot of this.sheets) {
      if (!slot.visible) continue;

      if (slot !== this.draggingSheet) {
        if (stepTurn(slot, omega, dt)) {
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
      if (turnFactor > maxTurnFactor) maxTurnFactor = turnFactor;

      // Subtle Z layering so resting sheets stack neatly without z-fighting
      const distFromSpread = Math.abs(slot.sheetIndex - this.currentSpreadIndex);
      const restingZ = -distFromSpread * 0.004;
      const activeLiftZ = turnFactor * 0.06;
      slot.mesh.position.z = restingZ + activeLiftZ;

      // In single-page mode, fade turning sheet as it passes 90 degrees
      if (this.pageMode === 'single') {
        slot.uniforms.uOpacity.value = slot.progress < 0.5 ? 1 - slot.progress * 0.4 : 0;
      } else {
        slot.uniforms.uOpacity.value = 1;
      }

      // The spine/gutter occlusion only makes sense when two pages actually
      // face each other. Covers and single-page mode keep a clean outer edge.
      const grounded = slot.progress <= 0.001 || slot.progress >= 0.999;
      const isTopRestingPage =
        slot.sheetIndex === activeSpread || slot.sheetIndex === activeSpread - 1;
      const gutterStrength = !grounded
        ? this.pageMode === 'single'
          ? 0.6
          : 1.0
        : hasFacingPair && isTopRestingPage
          ? 1.0
          : 0.0;
      slot.uniforms.uGutterStrength.value = gutterStrength;

      slot.uniforms.uProgress.value = slot.progress;
      slot.uniforms.uCornerBias.value = slot.cornerBias;
      slot.mesh.renderOrder = Math.round(100 - distFromSpread * 2 + turnFactor * 50);

      const progress = clamp(slot.progress, 0, 1);
      const leftness = isRtl ? 1 - progress : progress;
      leftWeight += leftness;
      rightWeight += 1 - leftness;
      if (leftness >= 0.98) leftGrounded += 1;
      if (1 - leftness >= 0.98) rightGrounded += 1;
    }

    this.updateStackMeshesFromProgress(leftWeight, rightWeight, leftGrounded, rightGrounded, totalSheets);

    // Apply subtle dynamic shadow on resting sheets while a sheet turns overhead
    for (const slot of this.sheets) {
      if (!slot.visible) continue;
      const isTurning = Math.sin(slot.progress * Math.PI) > 0.05;
      slot.uniforms.uShadowReceive.value = isTurning ? 0 : maxTurnFactor;
    }

    if (this.animatingFlag && !anySheetMoving && Math.abs(centerDiff) <= 0.0005) {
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
    this.leftStackMesh.position.set(-this.pageWidth * 0.5, 0, -leftDepth * 0.5 - 0.012);

    this.rightStackMesh.visible = rightGrounded > 0;
    this.rightStackMesh.scale.set(this.pageWidth * 0.992, this.pageHeight * 0.992, rightDepth);
    this.rightStackMesh.position.set(this.pageWidth * 0.5, 0, -rightDepth * 0.5 - 0.012);
  }

  private setAnimating(next: boolean): void {
    this.animatingFlag = next;
  }

  private fitCamera(): void {
    if (!this.camera) return;
    const fovRad = (this.camera.fov * Math.PI) / 180;
    const spreadWidth = this.pageMode === 'single' ? this.pageWidth : this.pageWidth * 2;
    const aspect = Math.max(0.2, this.viewportWidth / Math.max(1, this.viewportHeight));

    const padFactor = 1.16;
    const distV = (this.pageHeight * padFactor) / (2 * Math.tan(fovRad / 2));
    const distH = (spreadWidth * padFactor) / (2 * Math.tan(fovRad / 2) * aspect);
    const baseDist = Math.max(distV, distH);

    this.camera.aspect = aspect;
    this.camera.position.z = baseDist / this.zoom;
    this.camera.updateProjectionMatrix();
  }

  private projectLocalToScreen(x: number, y: number, z: number): { x: number; y: number } {
    if (!this.camera) return { x: 0, y: 0 };
    const v = new THREE.Vector3(x + this.panX, y + this.panY + this.bookOffsetY, z);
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

  private bindEvents(canvas: HTMLCanvasElement): void {
    canvas.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
    window.addEventListener('pointercancel', this.onPointerUp);
    canvas.addEventListener('wheel', this.onWheel, { passive: false });
  }

  private unbindEvents(canvas: HTMLCanvasElement): void {
    canvas.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    window.removeEventListener('pointercancel', this.onPointerUp);
    canvas.removeEventListener('wheel', this.onWheel);
  }

  private readonly onPointerDown = (e: PointerEvent): void => {
    if (e.button !== 0 || this.docInfo.pageCount <= 0) return;
    this.pointerDown = true;
    this.pointerMoved = false;
    this.dragStartX = e.clientX;
    this.dragStartY = e.clientY;
    this.dragLastX = e.clientX;
    this.dragLastTimeMs = performance.now();
    this.dragVelocity = 0;

    if (this.zoom > 1.01) {
      this.isPanning = true;
      this.panLastX = e.clientX;
      this.panLastY = e.clientY;
      return;
    }

    const rect = this.container?.getBoundingClientRect();
    if (!rect) return;
    const relX = (e.clientX - rect.left) / Math.max(1, rect.width);
    const relY = (e.clientY - rect.top) / Math.max(1, rect.height);
    const cornerBias = clamp((0.5 - relY) * 2, -1, 1);

    const candidate = this.pickDraggableSheet(relX < 0.5 ? 'left' : 'right');
    if (candidate) {
      this.draggingSheet = candidate;
      this.dragStartProgress = candidate.progress;
      candidate.targetCornerBias = cornerBias;
      candidate.cornerBias = cornerBias;
      this.setAnimating(true);
      this.rafLoop.requestFrame();
    }
  };

  private readonly onPointerMove = (e: PointerEvent): void => {
    if (!this.pointerDown) return;
    const dx = e.clientX - this.dragStartX;
    const dy = e.clientY - this.dragStartY;
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
      this.pointerMoved = true;
    }

    if (this.isPanning) {
      const moveX = e.clientX - this.panLastX;
      const moveY = e.clientY - this.panLastY;
      this.panLastX = e.clientX;
      this.panLastY = e.clientY;
      const worldScale = (this.pageHeight * 1.2) / Math.max(1, this.viewportHeight * this.zoom);
      const maxPanX = this.pageWidth * (this.zoom - 1) * 0.75;
      const maxPanY = this.pageHeight * (this.zoom - 1) * 0.45;
      this.targetPanX = clamp(this.targetPanX + moveX * worldScale, -maxPanX, maxPanX);
      this.targetPanY = clamp(this.targetPanY - moveY * worldScale, -maxPanY, maxPanY);
      this.rafLoop.requestFrame();
      return;
    }

    if (this.draggingSheet) {
      const now = performance.now();
      const dtMs = Math.max(8, now - this.dragLastTimeMs);
      const stepDx = e.clientX - this.dragLastX;
      const dragSpanPx = Math.max(160, this.viewportWidth * 0.48);
      const deltaProgress = -dx / dragSpanPx;
      this.dragVelocity = (-stepDx / dragSpanPx) / (dtMs / 1000);
      this.dragLastX = e.clientX;
      this.dragLastTimeMs = now;

      this.draggingSheet.progress = clamp(this.dragStartProgress + deltaProgress, 0.01, 0.99);
      this.draggingSheet.targetProgress = this.draggingSheet.progress;

      const rect = this.container?.getBoundingClientRect();
      if (rect) {
        const relY = (e.clientY - rect.top) / Math.max(1, rect.height);
        this.draggingSheet.cornerBias = clamp((0.5 - relY) * 2, -1, 1);
        this.draggingSheet.targetCornerBias = this.draggingSheet.cornerBias;
      }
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
      const commitByDistance =
        this.dragStartProgress < 0.5 ? sheet.progress > 0.35 : sheet.progress < 0.65;
      const commitByInertia =
        this.dragStartProgress < 0.5 ? this.dragVelocity > 0.9 : this.dragVelocity < -0.9;

      if (!this.pointerMoved) {
        // Clean click on left or right side flips a page
        const rect = this.container?.getBoundingClientRect();
        const relX = rect ? (e.clientX - rect.left) / Math.max(1, rect.width) : 0.5;
        if (relX < 0.5) {
          this.prev();
        } else {
          this.next();
        }
        return;
      }

      if (commitByDistance || commitByInertia) {
        sheet.velocity = clamp(this.dragVelocity, -3.5, 3.5);
        sheet.targetCornerBias = 0;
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
        // Spring rebound back to resting state
        sheet.targetProgress = this.dragStartProgress;
        sheet.targetCornerBias = 0;
        sheet.velocity = clamp(this.dragVelocity * 0.5, -2, 2);
        this.rafLoop.requestFrame();
      }
      return;
    }

    if (!this.pointerMoved && this.zoom <= 1.01) {
      const rect = this.container?.getBoundingClientRect();
      const relX = rect ? (e.clientX - rect.left) / Math.max(1, rect.width) : 0.5;
      if (relX < 0.5) {
        this.prev();
      } else {
        this.next();
      }
    }
  };

  private readonly onWheel = (e: WheelEvent): void => {
    if (Math.abs(e.deltaY) < 1) return;
    e.preventDefault();
    this.zoomBy(e.deltaY < 0 ? 1 : -1);
  };

  private pickDraggableSheet(side: 'left' | 'right'): SheetSlot | null {
    const targetSheetIdx =
      side === 'right'
        ? this.direction === 'rtl'
          ? this.currentSpreadIndex - 1
          : this.currentSpreadIndex
        : this.direction === 'rtl'
          ? this.currentSpreadIndex
          : this.currentSpreadIndex - 1;

    for (const slot of this.sheets) {
      if (slot.visible && slot.sheetIndex === targetSheetIdx) {
        return slot;
      }
    }
    return null;
  }
}

export { spreadIndexToPage };
