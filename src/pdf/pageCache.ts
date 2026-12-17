import { clamp, getSpreadPages } from '../engine/types';
import type { Direction, PageMode } from '../types/flipbook';

export type CachePriorityTier = 1 | 2 | 3 | 4 | 5;

export const PRIORITY_CURRENT_SPREAD: CachePriorityTier = 5;
export const PRIORITY_NEXT_SPREAD: CachePriorityTier = 4;
export const PRIORITY_NEXT_TWO_SPREADS: CachePriorityTier = 3;
export const PRIORITY_PREV_SPREAD: CachePriorityTier = 2;
export const PRIORITY_THUMBNAIL: CachePriorityTier = 1;

export interface CancelableRenderTask {
  promise: Promise<void>;
  cancel(): void;
}

export interface RenderedPageResource {
  pageNumber: number;
  width: number;
  height: number;
  bitmap: ImageBitmap;
  byteSize: number;
  isThumbnail: boolean;
}

export interface PageRenderFailure {
  pageNumber: number;
  isThumbnail: boolean;
  error: unknown;
}

export interface PageCacheOptions {
  /** Maximum GPU/bitmap memory budget in bytes (default: 96 MB) */
  maxBudgetBytes?: number;
  /** Maximum effective DPR cap (default: 2) */
  maxDpr?: number;
  /** Maximum single texture dimension in pixels (default: 2048) */
  maxTextureSize?: number;
  /** Maximum concurrent PDF page renders (default: 2) */
  maxConcurrency?: number;
  /** Called whenever a cached entry is evicted or disposed */
  onEvict?: (entry: RenderedPageResource) => void;
  /** Called whenever a page render finishes and is stored */
  onPageReady?: (entry: RenderedPageResource) => void;
  /** Called when a visible (current spread) page cannot be rendered */
  onPageError?: (failure: PageRenderFailure) => void;
}

export interface PageRenderExecutor {
  renderPage(
    pageNumber: number,
    targetWidth: number,
    targetHeight: number,
    isThumbnail: boolean,
  ): {
    task: CancelableRenderTask;
    toBitmap: () => Promise<{ bitmap: ImageBitmap; width: number; height: number }>;
  };
}

interface QueuedRenderJob {
  key: string;
  pageNumber: number;
  isThumbnail: boolean;
  priority: CachePriorityTier;
  sequence: number;
  targetWidth: number;
  targetHeight: number;
}

interface ActiveRenderJob extends QueuedRenderJob {
  task: CancelableRenderTask;
  cancelled: boolean;
}

export function computeEffectiveDpr(deviceDpr: number, maxDpr = 2): number {
  const safeDpr = Number.isFinite(deviceDpr) && deviceDpr > 0 ? deviceDpr : 1;
  return clamp(safeDpr, 1, Math.max(1, maxDpr));
}

export function computeTextureDimensions(
  cssWidth: number,
  cssHeight: number,
  deviceDpr: number,
  maxDpr = 2,
  maxTextureSize = 2048,
): { width: number; height: number; dpr: number; byteSize: number } {
  const dpr = computeEffectiveDpr(deviceDpr, maxDpr);
  const rawW = Math.max(1, Math.round(cssWidth * dpr));
  const rawH = Math.max(1, Math.round(cssHeight * dpr));
  const maxDim = Math.max(rawW, rawH);
  const scale = maxDim > maxTextureSize ? maxTextureSize / maxDim : 1;
  const width = Math.max(1, Math.round(rawW * scale));
  const height = Math.max(1, Math.round(rawH * scale));
  // Real RGBA texture byte footprint (4 bytes per pixel)
  const byteSize = width * height * 4;
  return { width, height, dpr, byteSize };
}

export function computePrefetchPlan(
  activePage: number,
  pageCount: number,
  pageMode: PageMode,
  direction: Direction,
): Array<{ pageNumber: number; priority: CachePriorityTier }> {
  if (pageCount <= 0) return [];
  const step = pageMode === 'single' ? 1 : 2;
  const forwardSign = direction === 'rtl' ? -1 : 1;

  const plan = new Map<number, CachePriorityTier>();
  const addSpread = (page: number, priority: CachePriorityTier) => {
    if (page < 1 || page > pageCount) return;
    for (const p of getSpreadPages(page, pageCount, pageMode)) {
      const existing = plan.get(p);
      if (existing === undefined || priority > existing) {
        plan.set(p, priority);
      }
    }
  };

  addSpread(activePage, PRIORITY_CURRENT_SPREAD);
  addSpread(activePage + forwardSign * step, PRIORITY_NEXT_SPREAD);
  addSpread(activePage + forwardSign * step * 2, PRIORITY_NEXT_TWO_SPREADS);
  addSpread(activePage + forwardSign * step * 3, PRIORITY_NEXT_TWO_SPREADS);
  addSpread(activePage - forwardSign * step, PRIORITY_PREV_SPREAD);

  return Array.from(plan.entries()).map(([pageNumber, priority]) => ({
    pageNumber,
    priority,
  }));
}

function makeCacheKey(pageNumber: number, isThumbnail: boolean): string {
  return `${isThumbnail ? 'thumb' : 'page'}:${pageNumber}`;
}

/**
 * UI-independent LRU texture cache + priority prefetch queue.
 * Tracks real RGBA byte sizes, caps high DPR, continues prefetching during
 * animations, and cancels obsolete RenderTasks immediately on rapid page turns.
 */
export class PageCacheManager {
  private readonly entries = new Map<string, RenderedPageResource>();
  private readonly queue = new Map<string, QueuedRenderJob>();
  private readonly active = new Map<string, ActiveRenderJob>();
  private readonly pinnedKeys = new Set<string>();
  private readonly failedKeys = new Set<string>();
  private readonly pageListeners = new Map<number, Set<() => void>>();

  private currentBytes = 0;
  private maxBudgetBytes: number;
  private maxDpr: number;
  private maxTextureSize: number;
  private maxConcurrency: number;
  private sequenceCounter = 0;
  private disposed = false;

  private executor: PageRenderExecutor | null = null;
  private readonly onEvict?: (entry: RenderedPageResource) => void;
  private readonly onPageReady?: (entry: RenderedPageResource) => void;
  private readonly onPageError?: (failure: PageRenderFailure) => void;

  constructor(options: PageCacheOptions = {}) {
    this.maxBudgetBytes = options.maxBudgetBytes ?? 96 * 1024 * 1024;
    this.maxDpr = options.maxDpr ?? 2;
    this.maxTextureSize = options.maxTextureSize ?? 2048;
    this.maxConcurrency = Math.max(1, options.maxConcurrency ?? 2);
    this.onEvict = options.onEvict;
    this.onPageReady = options.onPageReady;
    this.onPageError = options.onPageError;
  }

  public setExecutor(executor: PageRenderExecutor | null): void {
    this.executor = executor;
    if (executor && !this.disposed) {
      this.pumpQueue();
    }
  }

  public setMaxDpr(maxDpr: number): void {
    const next = Number.isFinite(maxDpr) ? Math.max(1, maxDpr) : 2;
    if (next === this.maxDpr) return;
    this.maxDpr = next;
    if (!this.disposed) this.pumpQueue();
  }

  public getBudgetStats(): {
    usedBytes: number;
    maxBudgetBytes: number;
    entryCount: number;
    activeCount: number;
    queuedCount: number;
  } {
    return {
      usedBytes: this.currentBytes,
      maxBudgetBytes: this.maxBudgetBytes,
      entryCount: this.entries.size,
      activeCount: this.active.size,
      queuedCount: this.queue.size,
    };
  }

  public get(pageNumber: number, isThumbnail = false): RenderedPageResource | undefined {
    const key = makeCacheKey(pageNumber, isThumbnail);
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    // Refresh LRU position by deleting and re-inserting at the tail
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry;
  }

  public has(pageNumber: number, isThumbnail = false): boolean {
    return this.entries.has(makeCacheKey(pageNumber, isThumbnail));
  }

  /** Look up without refreshing LRU order. */
  public peek(pageNumber: number, isThumbnail = false): RenderedPageResource | undefined {
    return this.entries.get(makeCacheKey(pageNumber, isThumbnail));
  }

  /** Subscribe to cache changes for one page (used by individual thumbnails). */
  public subscribePage(pageNumber: number, listener: () => void): () => void {
    let listeners = this.pageListeners.get(pageNumber);
    if (!listeners) {
      listeners = new Set();
      this.pageListeners.set(pageNumber, listeners);
    }
    listeners.add(listener);
    return () => {
      const current = this.pageListeners.get(pageNumber);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) this.pageListeners.delete(pageNumber);
    };
  }

  private notifyPage(pageNumber: number): void {
    const listeners = this.pageListeners.get(pageNumber);
    if (!listeners) return;
    for (const listener of Array.from(listeners)) {
      try {
        listener();
      } catch {
        // Listener failures must not break cache internals
      }
    }
  }

  /** Allow failed current-spread pages to be requested again. */
  public retryFailedPages(): void {
    if (this.failedKeys.size === 0) return;
    this.failedKeys.clear();
  }

  /**
   * Updates prefetch window around the current spread.
   * Safe to call mid-animation so prefetching continues uninterrupted.
   */
  public updatePrefetchWindow(params: {
    activePage: number;
    pageCount: number;
    pageMode: PageMode;
    direction: Direction;
    pageCssWidth: number;
    pageCssHeight: number;
    zoom?: number;
    deviceDpr?: number;
  }): void {
    if (this.disposed) return;

    const {
      activePage,
      pageCount,
      pageMode,
      direction,
      pageCssWidth,
      pageCssHeight,
      zoom = 1,
      deviceDpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
    } = params;

    const plan = computePrefetchPlan(activePage, pageCount, pageMode, direction);
    const desiredKeys = new Set<string>();
    const currentSpreadPages = new Set(getSpreadPages(activePage, pageCount, pageMode));

    this.pinnedKeys.clear();
    for (const p of currentSpreadPages) {
      this.pinnedKeys.add(makeCacheKey(p, false));
    }

    // Only the visible spread needs zoom-resolution textures.
    const dimensions = (scale: number) => computeTextureDimensions(
      pageCssWidth * scale,
      pageCssHeight * scale,
      deviceDpr,
      this.maxDpr,
      this.maxTextureSize,
    );
    const base = dimensions(1);
    const requested = zoom === 1 ? base : dimensions(zoom);
    const pageBudget = this.maxBudgetBytes / Math.max(1, currentSpreadPages.size);
    const scale = Math.min(1, Math.sqrt(pageBudget / requested.byteSize));
    const visible = {
      width: Math.max(1, Math.floor(requested.width * scale)),
      height: Math.max(1, Math.floor(requested.height * scale)),
    };
    const visibleBytes = visible.width * visible.height * 4 * currentSpreadPages.size;

    for (const item of plan) {
      const current = currentSpreadPages.has(item.pageNumber);
      if (!current && visibleBytes + base.byteSize > this.maxBudgetBytes) continue;
      const dims = current ? visible : base;
      const key = makeCacheKey(item.pageNumber, false);
      desiredKeys.add(key);

      const activeJob = this.active.get(key);
      if (activeJob) {
        if ((!current || activeJob.targetWidth * activeJob.targetHeight * 4 <= pageBudget) &&
            Math.abs(activeJob.targetWidth - dims.width) <= 48 &&
            Math.abs(activeJob.targetHeight - dims.height) <= 48) {
          activeJob.priority = item.priority;
          continue;
        }
        this.cancelJob(key, activeJob);
      }

      const cached = this.entries.get(key);
      if (cached) {
        const needsResize =
          (current && cached.byteSize > pageBudget) ||
          Math.abs(cached.width - dims.width) > 48 ||
          Math.abs(cached.height - dims.height) > 48;
        if (!needsResize) {
          this.queue.delete(key);
          // Touch LRU entry so high-priority window pages stay hot
          this.entries.delete(key);
          this.entries.set(key, cached);
          continue;
        }
      }
      if (this.failedKeys.has(key)) continue;

      const existingQueued = this.queue.get(key);
      if (existingQueued) {
        existingQueued.priority = item.priority;
        existingQueued.targetWidth = dims.width;
        existingQueued.targetHeight = dims.height;
      } else {
        this.queue.set(key, {
          key,
          pageNumber: item.pageNumber,
          isThumbnail: false,
          priority: item.priority,
          sequence: ++this.sequenceCounter,
          targetWidth: dims.width,
          targetHeight: dims.height,
        });
      }
    }

    // Drop queued page jobs that fell outside the active prefetch window
    for (const [key, job] of this.queue) {
      if (!job.isThumbnail && !desiredKeys.has(key)) {
        this.queue.delete(key);
      }
    }

    // Cancel active non-thumbnail RenderTasks that are no longer needed (e.g. rapid flipping)
    for (const [key, job] of this.active) {
      if (!job.isThumbnail && !desiredKeys.has(key) && !job.cancelled) {
        this.cancelJob(key, job);
      }
    }

    this.pumpQueue();
  }

  public requestThumbnail(pageNumber: number, width = 140, height = 198): void {
    if (this.disposed) return;
    const key = makeCacheKey(pageNumber, true);
    if (this.entries.has(key) || this.active.has(key) || this.queue.has(key)) {
      return;
    }
    this.queue.set(key, {
      key,
      pageNumber,
      isThumbnail: true,
      priority: PRIORITY_THUMBNAIL,
      sequence: ++this.sequenceCounter,
      targetWidth: width,
      targetHeight: height,
    });
    this.pumpQueue();
  }

  public cancelThumbnails(): void {
    for (const [key, job] of this.queue) {
      if (job.isThumbnail) {
        this.queue.delete(key);
      }
    }
    for (const [key, job] of Array.from(this.active.entries())) {
      if (!job.isThumbnail) continue;
      this.cancelJob(key, job);
    }
    this.pumpQueue();
  }

  public clearAll(): void {
    this.queue.clear();
    for (const [, job] of this.active) {
      if (!job.cancelled) {
        job.cancelled = true;
        try {
          job.task.cancel();
        } catch {
          // Ignore
        }
      }
    }
    this.active.clear();
    this.pinnedKeys.clear();
    this.failedKeys.clear();

    for (const entry of this.entries.values()) {
      this.releaseEntry(entry);
    }
    this.entries.clear();
    this.currentBytes = 0;
    for (const pageNumber of this.pageListeners.keys()) {
      this.notifyPage(pageNumber);
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearAll();
    this.executor = null;
  }

  /**
   * Re-arm a cache that was disposed during a development StrictMode
   * mount/unmount/mount cycle. Clears any stale state and accepts new jobs.
   */
  public revive(): void {
    this.disposed = false;
    this.clearAll();
  }

  private cancelJob(key: string, job: ActiveRenderJob): void {
    job.cancelled = true;
    this.active.delete(key);
    try {
      job.task.cancel();
    } catch {
      // PDF.js may have already finished the task.
    }
  }

  private pumpQueue(): void {
    if (this.disposed || !this.executor) return;

    while (this.active.size < this.maxConcurrency && this.queue.size > 0) {
      const nextJob = this.pickHighestPriorityJob();
      if (!nextJob) break;
      this.queue.delete(nextJob.key);
      this.startJob(nextJob);
    }
  }

  private pickHighestPriorityJob(): QueuedRenderJob | undefined {
    let best: QueuedRenderJob | undefined;
    for (const job of this.queue.values()) {
      if (!best) {
        best = job;
        continue;
      }
      if (job.priority > best.priority) {
        best = job;
      } else if (job.priority === best.priority && job.sequence < best.sequence) {
        best = job;
      }
    }
    return best;
  }

  private startJob(job: QueuedRenderJob): void {
    if (!this.executor || this.disposed) return;

    const { task, toBitmap } = this.executor.renderPage(
      job.pageNumber,
      job.targetWidth,
      job.targetHeight,
      job.isThumbnail,
    );

    const activeJob: ActiveRenderJob = {
      ...job,
      task,
      cancelled: false,
    };
    this.active.set(job.key, activeJob);

    task.promise
      .then(async () => {
        if (this.disposed || activeJob.cancelled) return;
        const { bitmap, width, height } = await toBitmap();
        if (this.disposed || activeJob.cancelled) {
          try {
            bitmap.close();
          } catch {
            // Ignore closed bitmap
          }
          return;
        }
        const entry: RenderedPageResource = {
          pageNumber: job.pageNumber,
          width,
          height,
          bitmap,
          byteSize: width * height * 4,
          isThumbnail: job.isThumbnail,
        };
        if (this.insertEntry(job.key, entry)) {
          this.notifyPage(job.pageNumber);
          this.onPageReady?.(entry);
        }
      })
      .catch((error: unknown) => {
        // Silently ignore intentional RenderTask cancellations
        if (
          activeJob.cancelled ||
          this.disposed ||
          (error instanceof Error && error.name === 'RenderingCancelledException')
        ) {
          return;
        }
        // Report failures for the visible spread; background prefetch and
        // thumbnail failures remain non-fatal.
        const visible =
          !job.isThumbnail &&
          (this.pinnedKeys.has(job.key) || job.priority === PRIORITY_CURRENT_SPREAD);
        if (visible) {
          this.failedKeys.add(job.key);
          this.notifyPage(job.pageNumber);
          this.onPageError?.({
            pageNumber: job.pageNumber,
            isThumbnail: false,
            error,
          });
        }
      })
      .finally(() => {
        if (this.active.get(job.key) === activeJob) {
          this.active.delete(job.key);
        }
        if (!this.disposed) {
          this.pumpQueue();
        }
      });
  }

  private insertEntry(key: string, entry: RenderedPageResource): boolean {
    const existing = this.entries.get(key);
    if (entry.isThumbnail) {
      const bytesWithoutExisting = this.currentBytes - (existing?.byteSize ?? 0);
      const newBytes = bytesWithoutExisting + entry.byteSize;
      if (newBytes > this.maxBudgetBytes) {
        // A thumbnail is never allowed to push a visible (pinned) page out.
        let evictableBytes = 0;
        for (const [otherKey, other] of this.entries) {
          if (otherKey === key || this.pinnedKeys.has(otherKey)) continue;
          evictableBytes += other.byteSize;
        }
        if (newBytes - evictableBytes > this.maxBudgetBytes) {
          this.releaseEntry(entry);
          return false;
        }
      }
    }
    if (existing) {
      this.entries.delete(key);
      this.currentBytes -= existing.byteSize;
      this.releaseEntry(existing);
    }

    this.entries.set(key, entry);
    this.currentBytes += entry.byteSize;
    this.evictToBudget(key);
    // Never let a non-pinned background render leave the cache over budget.
    if (this.currentBytes > this.maxBudgetBytes && !this.pinnedKeys.has(key)) {
      const inserted = this.entries.get(key);
      if (inserted) {
        this.entries.delete(key);
        this.currentBytes -= inserted.byteSize;
        this.releaseEntry(inserted);
      }
      return false;
    }
    return true;
  }

  private evictToBudget(justInsertedKey: string): void {
    if (this.currentBytes <= this.maxBudgetBytes) return;

    // First pass: evict oldest non-pinned entries
    for (const [key, entry] of this.entries) {
      if (this.currentBytes <= this.maxBudgetBytes) break;
      if (key === justInsertedKey || this.pinnedKeys.has(key)) continue;
      this.entries.delete(key);
      this.currentBytes -= entry.byteSize;
      this.releaseEntry(entry);
    }

    // Pinned (visible spread) entries are kept even if their combined size is
    // over a very small budget; only background/thumbnail entries are evicted.
  }

  private releaseEntry(entry: RenderedPageResource): void {
    try {
      this.onEvict?.(entry);
    } finally {
      try {
        entry.bitmap.close();
      } catch {
        // Ignore if already closed
      }
      this.notifyPage(entry.pageNumber);
    }
  }
}
