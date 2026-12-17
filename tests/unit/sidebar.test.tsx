import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Sidebar } from '../../src/components/Sidebar';
import { PageCacheManager, type PageRenderExecutor } from '../../src/pdf/pageCache';

type IntersectionCallback = (
  entries: IntersectionObserverEntry[],
  observer: IntersectionObserver,
) => void;

class FakeIntersectionObserver {
  public static instances: FakeIntersectionObserver[] = [];
  public root: Element | Document | null;
  public rootMargin: string;
  public thresholds: readonly number[] = [];
  public observed: Element[] = [];

  constructor(
    private readonly callback: IntersectionCallback,
    options?: IntersectionObserverInit,
  ) {
    this.root = options?.root ?? null;
    this.rootMargin = options?.rootMargin ?? '0px';
    FakeIntersectionObserver.instances.push(this);
  }

  public observe(target: Element): void {
    this.observed.push(target);
  }

  public unobserve(target: Element): void {
    this.observed = this.observed.filter((item) => item !== target);
  }

  public disconnect(): void {
    this.observed = [];
  }

  public takeRecords(): IntersectionObserverEntry[] {
    return [];
  }

  public trigger(target: Element): void {
    this.callback(
      [{ isIntersecting: true, target } as IntersectionObserverEntry],
      this as unknown as IntersectionObserver,
    );
  }
}

function findObserverFor(target: Element): FakeIntersectionObserver {
  const observer = [...FakeIntersectionObserver.instances]
    .reverse()
    .find((candidate) => candidate.observed.includes(target));
  if (!observer) throw new Error('No IntersectionObserver registered for row');
  return observer;
}

function makeBitmap(width = 130, height = 170): ImageBitmap {
  return { width, height, close: vi.fn() } as unknown as ImageBitmap;
}

function makeThumbnailExecutor(): {
  executor: PageRenderExecutor;
  renderPage: ReturnType<typeof vi.fn>;
} {
  const renderPage = vi.fn(
    (
      _pageNumber: number,
      targetWidth: number,
      targetHeight: number,
      isThumbnail: boolean,
    ) => ({
      task: { promise: Promise.resolve(), cancel: vi.fn() },
      toBitmap: async () => ({
        bitmap: makeBitmap(targetWidth, targetHeight),
        width: targetWidth,
        height: targetHeight,
      }),
      isThumbnail,
    }),
  );
  return {
    executor: {
      renderPage: (pageNumber, targetWidth, targetHeight, isThumbnail) =>
        renderPage(pageNumber, targetWidth, targetHeight, isThumbnail),
    },
    renderPage,
  };
}

const originalClientHeight = Object.getOwnPropertyDescriptor(
  HTMLElement.prototype,
  'clientHeight',
);
const caches: PageCacheManager[] = [];

function renderSidebar(
  pageCache: PageCacheManager,
  activeSidebar: 'none' | 'outline' | 'thumbnails',
) {
  return (
    <Sidebar
      activeSidebar={activeSidebar}
      totalPages={500}
      currentPage={1}
      outline={[]}
      pageCache={pageCache}
      documentVersion={1}
      onSelectPage={vi.fn()}
      onSelectOutlineNode={vi.fn()}
    />
  );
}

describe('Sidebar thumbnail audit regressions', () => {
  beforeEach(() => {
    FakeIntersectionObserver.instances = [];
    vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver);
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return this.classList.contains('fb-sidemenu-body') ? 600 : 0;
      },
    });
  });

  afterEach(() => {
    cleanup();
    for (const cache of caches.splice(0)) cache.dispose();
    vi.unstubAllGlobals();
    if (originalClientHeight) {
      Object.defineProperty(HTMLElement.prototype, 'clientHeight', originalClientHeight);
    } else {
      Reflect.deleteProperty(HTMLElement.prototype, 'clientHeight');
    }
  });

  it('only mounts visible rows with a buffer and requests thumbnails on intersection', async () => {
    const { executor, renderPage } = makeThumbnailExecutor();
    const cache = new PageCacheManager({
      maxBudgetBytes: 8 * 1024 * 1024,
      maxConcurrency: 4,
    });
    caches.push(cache);
    cache.setExecutor(executor);

    render(renderSidebar(cache, 'thumbnails'));

    const mounted = screen.getAllByRole('button', { name: /^Go to page \d+$/ });
    expect(mounted.map((button) => button.getAttribute('aria-label'))).toEqual([
      'Go to page 1',
      'Go to page 2',
      'Go to page 3',
      'Go to page 4',
      'Go to page 5',
      'Go to page 6',
    ]);
    expect(screen.queryByLabelText('Go to page 7')).toBeNull();
    expect(screen.queryByLabelText('Go to page 60')).toBeNull();
    expect(renderPage).not.toHaveBeenCalled();

    const page3Row = screen.getByLabelText('Go to page 3');
    const page3Observer = findObserverFor(page3Row);
    act(() => page3Observer.trigger(page3Row));
    await waitFor(() => expect(cache.has(3, true)).toBe(true));
    expect(renderPage).toHaveBeenCalledTimes(1);
    expect(renderPage.mock.calls[0]?.[0]).toBe(3);

    const peekSpy = vi.spyOn(cache, 'peek');
    const page4Row = screen.getByLabelText('Go to page 4');
    const page4Observer = findObserverFor(page4Row);
    act(() => page4Observer.trigger(page4Row));
    await waitFor(() => expect(cache.has(4, true)).toBe(true));
    await waitFor(() => expect(peekSpy.mock.calls.length).toBeGreaterThan(0));
    expect(peekSpy.mock.calls.every((call) => call[0] === 4)).toBe(true);
  });

  it('cancels active and queued thumbnail renders when switching to outline', async () => {
    const tasks: Array<{ page: number; cancel: ReturnType<typeof vi.fn> }> = [];
    const executor: PageRenderExecutor = {
      renderPage: (page, width, height) => {
        let rejectTask: (error: Error) => void = () => {};
        let settled = false;
        const promise = new Promise<void>((_resolve, reject) => {
          rejectTask = reject;
        });
        const cancel = vi.fn(() => {
          if (settled) return;
          settled = true;
          const error = new Error('cancelled');
          error.name = 'RenderingCancelledException';
          rejectTask(error);
        });
        tasks.push({ page, cancel });
        return {
          task: { promise, cancel },
          toBitmap: async () => ({
            bitmap: makeBitmap(width, height),
            width,
            height,
          }),
        };
      },
    };
    const cache = new PageCacheManager({
      maxBudgetBytes: 8 * 1024 * 1024,
      maxConcurrency: 1,
    });
    caches.push(cache);
    cache.setExecutor(executor);

    const view = render(renderSidebar(cache, 'thumbnails'));
    const page1Row = screen.getByLabelText('Go to page 1');
    const page2Row = screen.getByLabelText('Go to page 2');
    const page1Observer = findObserverFor(page1Row);
    const page2Observer = findObserverFor(page2Row);
    act(() => {
      page1Observer.trigger(page1Row);
      page2Observer.trigger(page2Row);
    });
    await waitFor(() => expect(cache.getBudgetStats().activeCount).toBe(1));
    expect(cache.getBudgetStats().queuedCount).toBe(1);
    expect(tasks.map((task) => task.page)).toEqual([1]);

    view.rerender(renderSidebar(cache, 'outline'));
    await waitFor(() => expect(tasks[0]?.cancel).toHaveBeenCalledTimes(1));
    expect(cache.getBudgetStats().activeCount).toBe(0);
    expect(cache.getBudgetStats().queuedCount).toBe(0);
    expect(tasks.map((task) => task.page)).toEqual([1]);
  });

  it('cancels active thumbnail renders when the sidebar unmounts', async () => {
    const tasks: Array<{ page: number; cancel: ReturnType<typeof vi.fn> }> = [];
    const executor: PageRenderExecutor = {
      renderPage: (page, width, height) => {
        let rejectTask: (error: Error) => void = () => {};
        let settled = false;
        const promise = new Promise<void>((_resolve, reject) => {
          rejectTask = reject;
        });
        const cancel = vi.fn(() => {
          if (settled) return;
          settled = true;
          const error = new Error('cancelled');
          error.name = 'RenderingCancelledException';
          rejectTask(error);
        });
        tasks.push({ page, cancel });
        return {
          task: { promise, cancel },
          toBitmap: async () => ({
            bitmap: makeBitmap(width, height),
            width,
            height,
          }),
        };
      },
    };
    const cache = new PageCacheManager({
      maxBudgetBytes: 8 * 1024 * 1024,
      maxConcurrency: 1,
    });
    caches.push(cache);
    cache.setExecutor(executor);

    const view = render(renderSidebar(cache, 'thumbnails'));
    const page1Row = screen.getByLabelText('Go to page 1');
    const page1Observer = findObserverFor(page1Row);
    act(() => page1Observer.trigger(page1Row));
    await waitFor(() => expect(cache.getBudgetStats().activeCount).toBe(1));
    expect(tasks).toHaveLength(1);

    view.unmount();
    await waitFor(() => expect(tasks[0]?.cancel).toHaveBeenCalledTimes(1));
    expect(cache.getBudgetStats().activeCount).toBe(0);
    expect(cache.getBudgetStats().queuedCount).toBe(0);
  });
});
