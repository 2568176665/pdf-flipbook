import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FlipbookHandle } from '../../src/components/FlipbookViewer';
import { PageCacheManager } from '../../src/pdf/pageCache';
import { PdfFlipbookElement, registerFlipbookElement } from '../../src/wc';

interface DocMeta {
  pageCount: number;
  aspectRatio: number;
  title: string;
  outline: [];
}

type MockFn = ReturnType<typeof vi.fn>;

interface RenderResult {
  task: { promise: Promise<void>; cancel: () => void };
  toBitmap: () => Promise<{ bitmap: ImageBitmap; width: number; height: number }>;
}

type LoadFn = (
  source: string | Uint8Array | ArrayBuffer,
  cMapUrl?: string,
) => Promise<DocMeta>;
type RenderFn = (
  service: unknown,
  pageNumber: number,
  width: number,
  height: number,
  isThumbnail: boolean,
) => RenderResult;

const mocks = vi.hoisted(() => ({
  engines: [] as unknown[],
  services: [] as unknown[],
  loadImpl: null as unknown,
  renderImpl: null as unknown,
}));

vi.mock('../../src/pdf/pdfService', () => {
  class FakePdfService {
    public load = vi.fn(
      (source: string | Uint8Array | ArrayBuffer, cMapUrl?: string) => {
        if (!mocks.services.includes(this)) mocks.services.push(this);
        const loadImpl = mocks.loadImpl as LoadFn | null;
        if (loadImpl) return loadImpl(source, cMapUrl);
        return Promise.resolve({
          pageCount: 4,
          aspectRatio: 0.75,
          title: 'Mock PDF',
          outline: [] as [],
        });
      },
    );

    public dispose = vi.fn(async () => {});

    public getDocumentProxy = vi.fn(() => null);

    public getPageProxy = vi.fn(async () => {
      throw new Error('No page proxy in viewer test');
    });

    public resolveDestinationPage = vi.fn(async () => null);

    public searchText = vi.fn(async () => []);

    public renderPage = vi.fn(
      (pageNumber: number, width: number, height: number, isThumbnail: boolean) => {
        const renderImpl = mocks.renderImpl as RenderFn | null;
        if (renderImpl) {
          return renderImpl(this, pageNumber, width, height, isThumbnail);
        }
        let rejectTask: (error: Error) => void = () => {};
        let settled = false;
        const promise = new Promise<void>((_resolve, reject) => {
          rejectTask = reject;
        });
        const cancel = vi.fn(() => {
          if (settled) return;
          settled = true;
          const error = new Error('Rendering cancelled');
          error.name = 'RenderingCancelledException';
          rejectTask(error);
        });
        return {
          task: { promise, cancel },
          toBitmap: vi.fn(async () => ({
            bitmap: makeMockBitmap(width, height),
            width,
            height,
          })),
        };
      },
    );
  }
  return { PdfService: FakePdfService };
});

vi.mock('../../src/engine/createFlipEngine', () => ({
  createMountedFlipEngine: vi.fn(
    (
      _preferred: unknown,
      callbacks: { onPageChange?: (page: number) => void },
      _host: unknown,
    ) => {
      const engine = {
        kind: 'css',
        mount: vi.fn(),
        setDocumentInfo: vi.fn(),
        gotoPage: vi.fn((page: number, _immediate?: boolean) => {
          callbacks.onPageChange?.(page);
        }),
        next: vi.fn(),
        prev: vi.fn(),
        setPageMode: vi.fn(),
        setDirection: vi.fn(),
        setTheme: vi.fn(),
        setGestureOptions: vi.fn(),
        setZoom: vi.fn(),
        zoomBy: vi.fn(),
        clearPageTexture: vi.fn(),
        setPageTexture: vi.fn(),
        getSpreadLayouts: vi.fn(() => []),
        getVisiblePages: vi.fn(() => []),
        getCurrentPage: vi.fn(() => 1),
        isAnimating: vi.fn(() => false),
        resize: vi.fn(),
        dispose: vi.fn(),
      };
      mocks.engines.push(engine);
      return engine;
    },
  ),
}));

vi.mock('pdfjs-dist', () => ({
  setLayerDimensions: vi.fn(),
  TextLayer: class {},
  AnnotationLayer: class {},
}));

vi.mock('pdfjs-dist/web/pdf_viewer.mjs', () => ({
  EventBus: class {},
  LinkTarget: { BLANK: '_blank' },
  PDFLinkService: class {
    setDocument() {}
    setViewer() {}
    goToPage() {}
    goToDestination() {}
  },
}));

import { FlipbookViewer } from '../../src/components/FlipbookViewer';

interface MockEngine {
  kind: 'css';
  setDocumentInfo: MockFn;
  gotoPage: MockFn;
  next: MockFn;
  prev: MockFn;
  setPageMode: MockFn;
  setDirection: MockFn;
  setTheme: MockFn;
  setGestureOptions: MockFn;
  setZoom: MockFn;
  zoomBy: MockFn;
  clearPageTexture: MockFn;
  setPageTexture: MockFn;
  getSpreadLayouts: MockFn;
  getVisiblePages: MockFn;
  getCurrentPage: MockFn;
  isAnimating: MockFn;
  resize: MockFn;
  dispose: MockFn;
}

interface MockService {
  load: MockFn;
  dispose: MockFn;
  renderPage: MockFn;
}

function makeMockBitmap(width = 130, height = 170): ImageBitmap {
  return {
    width,
    height,
    close: vi.fn(),
  } as unknown as ImageBitmap;
}

function getEngine(index = -1): MockEngine {
  const engine = mocks.engines.at(index) as MockEngine | undefined;
  if (!engine) throw new Error('Expected a mock engine');
  return engine;
}

function getService(index = -1): MockService {
  const service = mocks.services.at(index) as MockService | undefined;
  if (!service) throw new Error('Expected a mock PDF service');
  return service;
}

function createDeferred<T>() {
  let resolve: (value: T) => void = () => {};
  let reject: (error: unknown) => void = () => {};
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function readyMeta(pageCount = 4): DocMeta {
  return { pageCount, aspectRatio: 0.75, title: 'Test PDF', outline: [] };
}

const registeredTag = 'viewer-test-flipbook';
registerFlipbookElement(registeredTag);

describe('FlipbookViewer audit regressions', () => {
  beforeEach(() => {
    mocks.engines.length = 0;
    mocks.services.length = 0;
    mocks.loadImpl = null;
    mocks.renderImpl = null;
    document.querySelectorAll(registeredTag).forEach((el) => el.remove());
  });

  afterEach(() => {
    cleanup();
    document.querySelectorAll(registeredTag).forEach((el) => el.remove());
    vi.restoreAllMocks();
  });

  it('disposes the previous engine and ignores late loads after source replacement', async () => {
    const firstLoad = createDeferred<DocMeta>();
    const secondLoad = createDeferred<DocMeta>();
    const sources: string[] = [];
    mocks.loadImpl = (source: string | Uint8Array | ArrayBuffer) => {
      const value = String(source);
      sources.push(value);
      return value === 'first.pdf' ? firstLoad.promise : secondLoad.promise;
    };

    const { container, rerender } = render(
      <FlipbookViewer source="first.pdf" engine="css" />,
    );
    await waitFor(() => expect(sources).toEqual(['first.pdf']));
    expect(mocks.engines).toHaveLength(1);
    const firstEngine = getEngine(0);
    const service = getService(0);

    rerender(<FlipbookViewer source="second.pdf" engine="css" />);
    await waitFor(() => expect(sources).toEqual(['first.pdf', 'second.pdf']));
    expect(mocks.engines).toHaveLength(2);
    expect(mocks.services).toHaveLength(1);
    expect(service.dispose).toHaveBeenCalledTimes(1);
    const secondEngine = getEngine(-1);
    expect(firstEngine.dispose).toHaveBeenCalledTimes(1);
    expect(secondEngine.dispose).not.toHaveBeenCalled();

    await act(async () => {
      secondLoad.resolve(readyMeta(6));
      await Promise.resolve();
    });
    const root = container.querySelector('.fb-root');
    await waitFor(() => expect(root?.getAttribute('data-total-pages')).toBe('6'));
    expect(secondEngine.setDocumentInfo).toHaveBeenCalledTimes(1);
    expect(secondEngine.gotoPage).toHaveBeenCalledWith(1, true);

    await act(async () => {
      firstLoad.resolve(readyMeta(9));
      await Promise.resolve();
    });
    expect(root?.getAttribute('data-total-pages')).toBe('6');
    expect(secondEngine.setDocumentInfo).toHaveBeenCalledTimes(1);
    expect(firstEngine.gotoPage).not.toHaveBeenCalled();
  });

  it('surfaces a visible page render failure and retries it from the viewer UI', async () => {
    let attempts = 0;
    mocks.loadImpl = async () => readyMeta(1);
    mocks.renderImpl = (
      _service: unknown,
      _pageNumber: number,
      width: number,
      height: number,
    ) => {
      attempts += 1;
      if (attempts === 1) {
        return {
          task: { promise: Promise.reject(new Error('damaged page')), cancel: vi.fn() },
          toBitmap: vi.fn(),
        };
      }
      return {
        task: { promise: Promise.resolve(), cancel: vi.fn() },
        toBitmap: async () => ({
          bitmap: makeMockBitmap(width, height),
          width,
          height,
        }),
      };
    };

    render(<FlipbookViewer source="broken.pdf" engine="css" />);
    const alert = await screen.findByText('Page 1 could not be rendered.');
    expect(alert).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry page' }));

    await waitFor(() => expect(attempts).toBeGreaterThanOrEqual(2));
    const engine = getEngine();
    await waitFor(() =>
      expect(engine.setPageTexture).toHaveBeenCalledWith(
        1,
        expect.objectContaining({ pageNumber: 1 }),
      ),
    );
    await waitFor(() =>
      expect(screen.queryByText('Page 1 could not be rendered.')).toBeNull(),
    );
  });

  it('advances autoplay in document order when direction is RTL', async () => {
    mocks.loadImpl = async () => readyMeta(6);
    render(
      <FlipbookViewer
        source="rtl.pdf"
        engine="css"
        direction="rtl"
        pageMode="double"
        autoPlay
        autoPlayStart
        autoPlayDuration={15}
      />,
    );
    const engine = getEngine();
    await waitFor(
      () =>
        expect(engine.gotoPage.mock.calls.map((call: unknown[]) => call[0])).toContain(6),
      { timeout: 1500 },
    );
    const pages = engine.gotoPage.mock.calls.map((call: unknown[]) => call[0]);
    expect(pages.slice(0, 4)).toEqual([1, 2, 4, 6]);
  });

  it('scopes keyboard shortcuts to the focused viewer and leaves host controls alone', async () => {
    mocks.loadImpl = async (source: string | Uint8Array | ArrayBuffer) =>
      readyMeta(String(source) === 'one.pdf' ? 4 : 6);
    const { container } = render(
      <div>
        <FlipbookViewer source="one.pdf" engine="css" />
        <input aria-label="Host input" />
        <button type="button">Host button</button>
        <FlipbookViewer source="two.pdf" engine="css" />
      </div>,
    );
    const roots = container.querySelectorAll<HTMLElement>('.fb-root');
    await waitFor(() => expect(roots).toHaveLength(2));
    await waitFor(() => expect(roots[1]?.getAttribute('data-total-pages')).toBe('6'));
    const rootOne = roots[0];
    const rootTwo = roots[1];
    if (!rootOne || !rootTwo) throw new Error('Expected two viewer roots');
    const engineOne = getEngine(0);
    const engineTwo = getEngine(1);

    const hostInput = screen.getByLabelText('Host input');
    hostInput.focus();
    fireEvent.keyDown(hostInput, { key: 'ArrowRight' });
    expect(engineOne.next).not.toHaveBeenCalled();
    expect(engineTwo.next).not.toHaveBeenCalled();

    const hostButton = screen.getByRole('button', { name: 'Host button' });
    hostButton.focus();
    fireEvent.keyDown(hostButton, { key: 'ArrowRight' });
    expect(engineOne.next).not.toHaveBeenCalled();
    expect(engineTwo.next).not.toHaveBeenCalled();

    rootOne.focus();
    fireEvent.pointerDown(rootOne);
    fireEvent.keyDown(rootOne, { key: 'ArrowRight' });
    expect(engineOne.next).toHaveBeenCalledTimes(1);
    expect(engineTwo.next).not.toHaveBeenCalled();

    rootTwo.focus();
    fireEvent.pointerDown(rootTwo);
    fireEvent.keyDown(rootTwo, { key: 'ArrowLeft' });
    expect(engineTwo.prev).toHaveBeenCalledTimes(1);
    expect(engineOne.next).toHaveBeenCalledTimes(1);

    hostInput.focus();
    fireEvent.keyDown(hostInput, { key: 'ArrowRight' });
    expect(engineOne.next).toHaveBeenCalledTimes(1);
    expect(engineTwo.next).not.toHaveBeenCalled();
  });

  it('connects and updates the React scrollWheel and zoomRatio options', async () => {
    mocks.loadImpl = async () => readyMeta(4);
    const { rerender } = render(
      <FlipbookViewer
        source="gestures.pdf"
        engine="css"
        scrollWheel={false}
        zoomRatio={1.5}
      />,
    );
    const engine = getEngine();
    await waitFor(() =>
      expect(engine.setGestureOptions).toHaveBeenLastCalledWith({
        scrollWheel: false,
        zoomRatio: 1.5,
      }),
    );
    rerender(
      <FlipbookViewer
        source="gestures.pdf"
        engine="css"
        scrollWheel
        zoomRatio={2}
      />,
    );
    await waitFor(() =>
      expect(engine.setGestureOptions).toHaveBeenLastCalledWith({
        scrollWheel: true,
        zoomRatio: 2,
      }),
    );
  });

  it('renders via the web component and synchronizes attributes after ready', async () => {
    const element = document.createElement(registeredTag) as PdfFlipbookElement;
    element.setAttribute('src', 'wc.pdf');
    element.setAttribute('engine', 'css');
    element.setAttribute('theme', 'light');
    element.setAttribute('page-mode', 'single');
    element.setAttribute('direction', 'ltr');
    element.setAttribute('sound', 'true');
    element.setAttribute('max-dpr', '1');

    const updateSpy = vi.spyOn(PageCacheManager.prototype, 'updatePrefetchWindow');
    const maxDprSpy = vi.spyOn(PageCacheManager.prototype, 'setMaxDpr');
    mocks.loadImpl = async () => readyMeta(8);

    const ready = new Promise<Event>((resolve) => {
      element.addEventListener('ready', (event) => resolve(event), { once: true });
    });
    document.body.appendChild(element);
    const readyEvent = await ready;
    expect((readyEvent as CustomEvent<{ totalPages: number }>).detail.totalPages).toBe(8);
    expect(mocks.engines).toHaveLength(1);
    const engine = getEngine();
    expect(element.getHandle()).not.toBeNull();
    expect(element.shadowRoot?.querySelector('.fb-root')?.getAttribute('data-page-mode')).toBe(
      'single',
    );
    updateSpy.mockClear();
    maxDprSpy.mockClear();
    engine.setPageMode.mockClear();
    engine.setDirection.mockClear();

    element.setAttribute('page-mode', 'double');
    await waitFor(() =>
      expect(
        element.shadowRoot?.querySelector('.fb-root')?.getAttribute('data-page-mode'),
      ).toBe('double'),
    );
    expect(engine.setPageMode).toHaveBeenCalledWith('double');
    expect(updateSpy).toHaveBeenCalledWith(
      expect.objectContaining({ pageMode: 'double' }),
    );

    element.setAttribute('direction', 'rtl');
    await waitFor(() =>
      expect(element.shadowRoot?.querySelector('.fb-root')?.getAttribute('dir')).toBe('rtl'),
    );
    expect(engine.setDirection).toHaveBeenCalledWith('rtl');
    expect(updateSpy).toHaveBeenCalledWith(expect.objectContaining({ direction: 'rtl' }));

    element.setAttribute('sound', 'false');
    await waitFor(() =>
      expect(element.shadowRoot?.textContent).toContain('Turn on Sound'),
    );

    element.setAttribute('max-dpr', '2');
    await waitFor(() => expect(maxDprSpy).toHaveBeenCalledWith(2));
    expect(mocks.engines).toHaveLength(1);
    expect(engine.setDocumentInfo).toHaveBeenCalledTimes(1);
  });

  it('removes the viewer and releases resources when the web component src is cleared', async () => {
    mocks.loadImpl = async () => readyMeta(4);
    const element = document.createElement(registeredTag) as PdfFlipbookElement;
    element.setAttribute('src', 'remove.pdf');
    element.setAttribute('engine', 'css');
    const ready = new Promise<void>((resolve) => {
      element.addEventListener('ready', () => resolve(), { once: true });
    });
    document.body.appendChild(element);
    await ready;
    expect(element.shadowRoot?.querySelector('.fb-root')).not.toBeNull();
    const engine = getEngine();
    const service = getService(0);

    element.removeAttribute('src');
    await waitFor(() => expect(element.shadowRoot?.querySelector('.fb-root')).toBeNull());
    expect(element.getHandle()).toBeNull();
    expect(engine.dispose).toHaveBeenCalled();
    expect(service.dispose).toHaveBeenCalled();
    expect(mocks.engines).toHaveLength(1);
  });

  it('exposes imperative gotoPage through a forwarded viewer handle', async () => {
    mocks.loadImpl = async () => readyMeta(10);
    const handle = { current: null as FlipbookHandle | null };
    render(
      <FlipbookViewer
        ref={(instance) => {
          handle.current = instance;
        }}
        source="handle.pdf"
        engine="css"
      />,
    );
    await waitFor(() => expect(handle.current).not.toBeNull());
    handle.current?.gotoPage(5);
    const engine = getEngine();
    expect(engine.gotoPage).toHaveBeenLastCalledWith(5, false);
    expect(engine.setDocumentInfo).toHaveBeenCalledTimes(1);
  });
});
