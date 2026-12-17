import { describe, expect, it, vi } from 'vitest';
import {
  PRIORITY_CURRENT_SPREAD,
  PRIORITY_NEXT_SPREAD,
  PRIORITY_NEXT_TWO_SPREADS,
  PRIORITY_PREV_SPREAD,
  PageCacheManager,
  computeEffectiveDpr,
  computePrefetchPlan,
  computeTextureDimensions,
  type CancelableRenderTask,
  type PageRenderExecutor,
  type RenderedPageResource,
} from '../../src/pdf/pageCache';

function createDeferred() {
  let resolve!: () => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createMockBitmap(): ImageBitmap & { closed: boolean } {
  const obj = {
    width: 100,
    height: 100,
    closed: false,
    close() {
      this.closed = true;
    },
  };
  return obj as unknown as ImageBitmap & { closed: boolean };
}

describe('computeEffectiveDpr & computeTextureDimensions', () => {
  it('caps high DPR values at maxDpr and clamps texture dimensions', () => {
    expect(computeEffectiveDpr(1, 2)).toBe(1);
    expect(computeEffectiveDpr(1.5, 2)).toBe(1.5);
    expect(computeEffectiveDpr(3.5, 2)).toBe(2);
    expect(computeEffectiveDpr(Number.NaN, 2)).toBe(1);

    const dims = computeTextureDimensions(800, 1200, 3, 2, 2048);
    expect(dims.dpr).toBe(2);
    // 800*2=1600, 1200*2=2400 -> scaled down so max dimension is 2048
    expect(dims.height).toBe(2048);
    expect(dims.width).toBe(Math.round(1600 * (2048 / 2400)));
    expect(dims.byteSize).toBe(dims.width * dims.height * 4);
  });
});

describe('computePrefetchPlan', () => {
  it('orders priorities: current > next > next two > prev (LTR double)', () => {
    const plan = computePrefetchPlan(4, 14, 'double', 'ltr');
    const byPage = new Map(plan.map((item) => [item.pageNumber, item.priority]));

    // Current spread: pages 4, 5
    expect(byPage.get(4)).toBe(PRIORITY_CURRENT_SPREAD);
    expect(byPage.get(5)).toBe(PRIORITY_CURRENT_SPREAD);

    // Next spread: pages 6, 7
    expect(byPage.get(6)).toBe(PRIORITY_NEXT_SPREAD);
    expect(byPage.get(7)).toBe(PRIORITY_NEXT_SPREAD);

    // Next two spreads: pages 8, 9, 10, 11
    expect(byPage.get(8)).toBe(PRIORITY_NEXT_TWO_SPREADS);
    expect(byPage.get(9)).toBe(PRIORITY_NEXT_TWO_SPREADS);
    expect(byPage.get(10)).toBe(PRIORITY_NEXT_TWO_SPREADS);
    expect(byPage.get(11)).toBe(PRIORITY_NEXT_TWO_SPREADS);

    // Previous spread: pages 2, 3
    expect(byPage.get(2)).toBe(PRIORITY_PREV_SPREAD);
    expect(byPage.get(3)).toBe(PRIORITY_PREV_SPREAD);
  });

  it('reverses forward and backward directions in RTL mode', () => {
    const plan = computePrefetchPlan(6, 12, 'double', 'rtl');
    const byPage = new Map(plan.map((item) => [item.pageNumber, item.priority]));

    expect(byPage.get(6)).toBe(PRIORITY_CURRENT_SPREAD);
    expect(byPage.get(7)).toBe(PRIORITY_CURRENT_SPREAD);
    // Forward in RTL moves toward lower page numbers
    expect(byPage.get(4)).toBe(PRIORITY_NEXT_SPREAD);
    expect(byPage.get(5)).toBe(PRIORITY_NEXT_SPREAD);
    expect(byPage.get(8)).toBe(PRIORITY_PREV_SPREAD);
    expect(byPage.get(9)).toBe(PRIORITY_PREV_SPREAD);
  });
});

describe('PageCacheManager', () => {
  it('executes higher priority renders first and evicts LRU entries by byte budget', async () => {
    const evicted: RenderedPageResource[] = [];
    const renderOrder: number[] = [];
    const bitmaps: Array<ImageBitmap & { closed: boolean }> = [];

    // Each page at 100x100 = 40,000 bytes; budget 120,000 bytes holds max 3 pages
    const executor: PageRenderExecutor = {
      renderPage(pageNumber, targetWidth, targetHeight) {
        renderOrder.push(pageNumber);
        const task: CancelableRenderTask = {
          promise: Promise.resolve(),
          cancel: () => {},
        };
        return {
          task,
          toBitmap: async () => {
            const bm = createMockBitmap();
            bitmaps.push(bm);
            return { bitmap: bm, width: targetWidth, height: targetHeight };
          },
        };
      },
    };

    const cache = new PageCacheManager({
      maxBudgetBytes: 120_000,
      maxConcurrency: 1,
      maxDpr: 1,
      onEvict: (entry) => evicted.push(entry),
    });
    cache.setExecutor(executor);

    cache.updatePrefetchWindow({
      activePage: 2,
      pageCount: 10,
      pageMode: 'single',
      direction: 'ltr',
      pageCssWidth: 100,
      pageCssHeight: 100,
      deviceDpr: 1,
    });

    // Wait for async queue microtasks
    await new Promise((r) => setTimeout(r, 30));

    // Page 2 (current) first, then 3 (next), then 4 & 5 (next two), then 1 (prev)
    expect(renderOrder).toEqual([2, 3, 4, 5, 1]);

    const stats = cache.getBudgetStats();
    expect(stats.usedBytes).toBeLessThanOrEqual(120_000);
    expect(stats.entryCount).toBe(3);
    // Current page 2 was pinned and should remain in cache
    expect(cache.has(2)).toBe(true);
    expect(evicted.length).toBe(2);
    expect(evicted.every((e) => bitmaps.includes(e.bitmap as ImageBitmap & { closed: boolean }))).toBe(
      true,
    );

    cache.dispose();
    expect(bitmaps.every((b) => b.closed)).toBe(true);
  });

  it('cancels obsolete RenderTasks immediately on rapid flipping', async () => {
    const cancelSpy = vi.fn();
    const deferreds = new Map<number, ReturnType<typeof createDeferred>>();

    const executor: PageRenderExecutor = {
      renderPage(pageNumber, targetWidth, targetHeight) {
        const d = createDeferred();
        deferreds.set(pageNumber, d);
        const task: CancelableRenderTask = {
          promise: d.promise,
          cancel: () => {
            cancelSpy(pageNumber);
            const err = new Error('Rendering cancelled');
            err.name = 'RenderingCancelledException';
            d.reject(err);
          },
        };
        return {
          task,
          toBitmap: async () => ({
            bitmap: createMockBitmap(),
            width: targetWidth,
            height: targetHeight,
          }),
        };
      },
    };

    const cache = new PageCacheManager({
      maxBudgetBytes: 50 * 1024 * 1024,
      maxConcurrency: 2,
      maxDpr: 1,
    });
    cache.setExecutor(executor);

    // Rapid jump from page 1 to page 15 -> page 1 & 2 fall out of prefetch window
    cache.updatePrefetchWindow({
      activePage: 1,
      pageCount: 20,
      pageMode: 'single',
      direction: 'ltr',
      pageCssWidth: 200,
      pageCssHeight: 300,
      deviceDpr: 1,
    });

    cache.updatePrefetchWindow({
      activePage: 15,
      pageCount: 20,
      pageMode: 'single',
      direction: 'ltr',
      pageCssWidth: 200,
      pageCssHeight: 300,
      deviceDpr: 1,
    });

    expect(cancelSpy).toHaveBeenCalledWith(1);
    expect(cancelSpy).toHaveBeenCalledWith(2);

    // Resolve page 15
    deferreds.get(15)?.resolve();
    await new Promise((r) => setTimeout(r, 20));
    expect(cache.has(15)).toBe(true);

    cache.dispose();
  });
});

it('upgrades only visible pages on zoom and replaces stale in-flight sizes', async () => {
  const cache = new PageCacheManager({ maxConcurrency: 6 });
  const pending = createDeferred();
  const cancel = vi.fn();
  const sizes: number[][] = [];
  cache.setExecutor({
    renderPage(page, width, height) {
      sizes.push([page, width]);
      return {
        task: { promise: pending.promise, cancel },
        toBitmap: async () => ({ bitmap: createMockBitmap(), width, height }),
      };
    },
  });
  const window = {
    activePage: 1, pageCount: 4, pageMode: 'single', direction: 'ltr',
    pageCssWidth: 200, pageCssHeight: 300, deviceDpr: 1,
  } as const;
  cache.updatePrefetchWindow(window);
  cache.updatePrefetchWindow({ ...window, zoom: 2 });
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(sizes).toEqual([[1, 200], [2, 200], [3, 200], [4, 200], [1, 400]]);
  pending.resolve();
  await vi.waitFor(() => expect(cache.has(1)).toBe(true));
  cache.dispose();
});

it('fits both visible pages in a tight budget without prefetch evicting them', async () => {
  const maxBudgetBytes = 2 * 1024 * 1024;
  const cache = new PageCacheManager({ maxBudgetBytes });
  cache.setExecutor({
    renderPage(_page, width, height) {
      return {
        task: { promise: Promise.resolve(), cancel: vi.fn() },
        toBitmap: async () => ({ bitmap: createMockBitmap(), width, height }),
      };
    },
  });
  cache.updatePrefetchWindow({
    activePage: 2, pageCount: 8, pageMode: 'double', direction: 'ltr',
    pageCssWidth: 480, pageCssHeight: 660, deviceDpr: 2, zoom: 2,
  });
  await vi.waitFor(() => expect(cache.getBudgetStats().activeCount).toBe(0));
  expect(cache.has(2) && cache.has(3)).toBe(true);
  expect(cache.getBudgetStats().usedBytes).toBeLessThanOrEqual(maxBudgetBytes);
  cache.dispose();
});

describe('PageCacheManager audit regressions', () => {
  it('never lets a thumbnail evict two visible 512x512 pages at a 2 MiB budget', async () => {
    const maxBudgetBytes = 2 * 1024 * 1024;
    const onEvict = vi.fn();
    const cache = new PageCacheManager({ maxBudgetBytes, onEvict, maxConcurrency: 2 });
    const bitmaps: Array<ImageBitmap & { closed: boolean }> = [];
    cache.setExecutor({
      renderPage(_page, width, height) {
        return {
          task: { promise: Promise.resolve(), cancel: vi.fn() },
          toBitmap: async () => {
            const bitmap = createMockBitmap();
            bitmaps.push(bitmap);
            return { bitmap, width, height };
          },
        };
      },
    });
    cache.updatePrefetchWindow({
      activePage: 2, pageCount: 8, pageMode: 'double', direction: 'ltr',
      pageCssWidth: 512, pageCssHeight: 512, deviceDpr: 1, zoom: 1,
    });
    await vi.waitFor(() => {
      expect(cache.has(2)).toBe(true);
      expect(cache.has(3)).toBe(true);
      expect(cache.getBudgetStats().activeCount).toBe(0);
    });
    expect(cache.getBudgetStats().usedBytes).toBe(maxBudgetBytes);

    cache.requestThumbnail(4, 130, 170);
    await vi.waitFor(() => expect(cache.getBudgetStats().activeCount).toBe(0));
    expect(cache.has(4, true)).toBe(false);
    expect(cache.has(2)).toBe(true);
    expect(cache.has(3)).toBe(true);
    expect(cache.getBudgetStats().usedBytes).toBe(maxBudgetBytes);
    expect(onEvict).toHaveBeenCalledTimes(1);
    expect(onEvict.mock.calls[0]?.[0]).toMatchObject({
      pageNumber: 4,
      isThumbnail: true,
    });
    cache.dispose();
  });

  it('reports visible failures, ignores background failures, and retries failed pages', async () => {
    const onPageError = vi.fn();
    const onPageReady = vi.fn();
    let pageOneFails = true;
    const rendered: number[] = [];
    const cache = new PageCacheManager({ maxConcurrency: 1, onPageError, onPageReady });
    cache.setExecutor({
      renderPage(page) {
        rendered.push(page);
        const promise = page === 1 && pageOneFails
          ? Promise.reject(new Error('corrupt page'))
          : Promise.resolve();
        return {
          task: { promise, cancel: vi.fn() },
          toBitmap: async () => ({
            bitmap: createMockBitmap(), width: 100, height: 100,
          }),
        };
      },
    });
    const window = {
      activePage: 1, pageCount: 3, pageMode: 'single', direction: 'ltr',
      pageCssWidth: 100, pageCssHeight: 150, deviceDpr: 1,
    } as const;
    cache.updatePrefetchWindow(window);
    await vi.waitFor(() => {
      expect(onPageReady).toHaveBeenCalled();
      expect(onPageReady.mock.calls.every((call) => call[0].pageNumber !== 1)).toBe(true);
      expect(cache.getBudgetStats().activeCount).toBe(0);
      expect(cache.getBudgetStats().queuedCount).toBe(0);
    });
    expect(onPageError).toHaveBeenCalledTimes(1);
    expect(onPageError.mock.calls[0]?.[0]).toMatchObject({
      pageNumber: 1,
      isThumbnail: false,
    });
    expect(cache.has(1)).toBe(false);
    await vi.waitFor(() => expect(cache.has(2)).toBe(true));
    expect(rendered.filter((page) => page === 1)).toHaveLength(1);

    // A second window update skips the recorded failure until retry is requested.
    cache.updatePrefetchWindow(window);
    expect(rendered.filter((page) => page === 1)).toHaveLength(1);

    pageOneFails = false;
    cache.retryFailedPages();
    cache.updatePrefetchWindow(window);
    await vi.waitFor(() => expect(cache.has(1)).toBe(true));
    expect(rendered.filter((page) => page === 1)).toHaveLength(2);
    expect(onPageError).toHaveBeenCalledTimes(1);
    cache.dispose();
  });

  it('keeps cancellation silent instead of reporting a visible page failure', async () => {
    const onPageError = vi.fn();
    const deferred = createDeferred();
    const cache = new PageCacheManager({ maxConcurrency: 1, onPageError });
    cache.setExecutor({
      renderPage(_page, width, height) {
        return {
          task: {
            promise: deferred.promise,
            cancel: () => {
              const error = new Error('Rendering cancelled');
              error.name = 'RenderingCancelledException';
              deferred.reject(error);
            },
          },
          toBitmap: async () => ({
            bitmap: createMockBitmap(), width, height,
          }),
        };
      },
    });
    cache.updatePrefetchWindow({
      activePage: 1, pageCount: 8, pageMode: 'single', direction: 'ltr',
      pageCssWidth: 100, pageCssHeight: 150, deviceDpr: 1,
    });
    cache.updatePrefetchWindow({
      activePage: 8, pageCount: 8, pageMode: 'single', direction: 'ltr',
      pageCssWidth: 100, pageCssHeight: 150, deviceDpr: 1,
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(onPageError).not.toHaveBeenCalled();
    cache.dispose();
  });

  it('cancels queued and running thumbnail work when the panel closes', async () => {
    const cancelSpy = vi.fn();
    const toBitmap = vi.fn();
    const cache = new PageCacheManager({ maxConcurrency: 1 });
    const deferreds = new Map<number, ReturnType<typeof createDeferred>>();
    cache.setExecutor({
      renderPage(page) {
        const deferred = createDeferred();
        deferreds.set(page, deferred);
        return {
          task: {
            promise: deferred.promise,
            cancel: () => {
              cancelSpy(page);
              const error = new Error('Rendering cancelled');
              error.name = 'RenderingCancelledException';
              deferred.reject(error);
            },
          },
          toBitmap,
        };
      },
    });
    cache.requestThumbnail(1, 130, 170);
    cache.requestThumbnail(2, 130, 170);
    expect(cancelSpy).not.toHaveBeenCalled();
    cache.cancelThumbnails();
    expect(cancelSpy).toHaveBeenCalledWith(1);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(cancelSpy).toHaveBeenCalledTimes(1);
    expect(toBitmap).not.toHaveBeenCalled();
    expect(cache.getBudgetStats()).toMatchObject({
      activeCount: 0,
      queuedCount: 0,
      entryCount: 0,
    });
    expect(cache.has(1, true)).toBe(false);
    expect(cache.has(2, true)).toBe(false);
    cache.dispose();
  });

  it('closes a bitmap that resolves after dispose without publishing it', async () => {
    const deferred = createDeferred();
    let resolveBitmap!: (value: { bitmap: ImageBitmap; width: number; height: number }) => void;
    const bitmap = createMockBitmap();
    const onPageReady = vi.fn();
    const cache = new PageCacheManager({ maxConcurrency: 1, onPageReady });
    cache.setExecutor({
      renderPage() {
        return {
          task: { promise: deferred.promise, cancel: vi.fn() },
          toBitmap: () =>
            new Promise((resolve) => {
              resolveBitmap = resolve;
            }),
        };
      },
    });
    cache.requestThumbnail(1, 130, 170);
    deferred.resolve();
    await vi.waitFor(() => expect(resolveBitmap).toBeTypeOf('function'));
    cache.dispose();
    resolveBitmap({ bitmap, width: 130, height: 170 });
    await vi.waitFor(() => expect(bitmap.closed).toBe(true));
    expect(onPageReady).not.toHaveBeenCalled();
    expect(cache.has(1, true)).toBe(false);
  });

  it('re-renders visible pages at the new cap when maxDpr changes', async () => {
    const sizes: number[][] = [];
    const cache = new PageCacheManager({ maxDpr: 1 });
    cache.setExecutor({
      renderPage(page, width, height) {
        sizes.push([page, width, height]);
        return {
          task: { promise: Promise.resolve(), cancel: vi.fn() },
          toBitmap: async () => ({
            bitmap: createMockBitmap(), width, height,
          }),
        };
      },
    });
    const window = {
      activePage: 1, pageCount: 1, pageMode: 'single', direction: 'ltr',
      pageCssWidth: 200, pageCssHeight: 300, deviceDpr: 2, zoom: 1,
    } as const;
    cache.updatePrefetchWindow(window);
    await vi.waitFor(() => expect(cache.get(1)).toMatchObject({ width: 200, height: 300 }));

    cache.setMaxDpr(2);
    cache.updatePrefetchWindow(window);
    await vi.waitFor(() => expect(cache.get(1)).toMatchObject({ width: 400, height: 600 }));
    expect(sizes).toEqual([[1, 200, 300], [1, 400, 600]]);
    cache.dispose();
  });
});
