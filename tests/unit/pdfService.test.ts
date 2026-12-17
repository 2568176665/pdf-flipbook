import { afterEach, describe, expect, it, vi } from 'vitest';

const pdfMocks = vi.hoisted(() => ({
  getDocument: vi.fn(),
}));

vi.mock('pdfjs-dist', () => ({
  getDocument: pdfMocks.getDocument,
  GlobalWorkerOptions: { workerSrc: '' },
}));

import { PdfService } from '../../src/pdf/pdfService';

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createLoadingTask(promise: Promise<unknown>, onDestroy?: () => void) {
  return {
    promise,
    destroy: vi.fn(async () => {
      onDestroy?.();
    }),
  };
}

function createPageProxy(options: {
  width?: number;
  height?: number;
  text?: string;
  render?: () => { promise: Promise<void>; cancel: () => void };
  textContent?: Promise<{ items: Array<{ str: string }> }>;
} = {}) {
  const width = options.width ?? 400;
  const height = options.height ?? 600;
  const page = {
    getViewport: vi.fn(({ scale = 1 }: { scale?: number } = {}) => ({
      width: width * scale,
      height: height * scale,
      scale,
      clone: () => page.getViewport({ scale }),
    })),
    getTextContent: vi.fn(() =>
      options.textContent ?? Promise.resolve({ items: [{ str: options.text ?? '' }] })),
    getAnnotations: vi.fn(async () => []),
    cleanup: vi.fn(),
    render: vi.fn(
      options.render ?? (() => ({ promise: Promise.resolve(), cancel: vi.fn() })),
    ),
  };
  return page;
}

function createDocument(options: {
  numPages?: number;
  title?: string;
  getPage?: (pageNumber: number) => Promise<unknown>;
  getMetadata?: () => Promise<{ info: { Title?: string } }>;
  getOutline?: () => Promise<unknown[]>;
  getPageIndex?: (ref: unknown) => Promise<number>;
} = {}) {
  const doc = {
    numPages: options.numPages ?? 2,
    getPage: vi.fn(options.getPage ?? ((pageNumber: number) =>
      Promise.resolve(createPageProxy({ text: `page ${pageNumber}` })))),
    getMetadata: vi.fn(options.getMetadata ?? (() => Promise.resolve({
      info: { Title: options.title ?? 'Test PDF' },
    }))),
    getOutline: vi.fn(options.getOutline ?? (() => Promise.resolve([]))),
    getDestination: vi.fn(async () => null),
    getPageIndex: vi.fn(options.getPageIndex ?? (() => Promise.resolve(0))),
    destroy: vi.fn(async () => {}),
    cleanup: vi.fn(),
    annotationStorage: {},
  };
  return doc;
}

afterEach(() => {
  pdfMocks.getDocument.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('PdfService document generations and cleanup', () => {
  it('loads PDFs with range streaming and deferred auto-fetch', async () => {
    const service = new PdfService();
    const doc = createDocument({ numPages: 1 });
    pdfMocks.getDocument.mockReturnValueOnce(createLoadingTask(Promise.resolve(doc)));

    await service.load('/catalog.pdf', '/cmaps/');

    expect(pdfMocks.getDocument).toHaveBeenCalledWith(expect.objectContaining({
      url: '/catalog.pdf',
      cMapUrl: '/cmaps/',
      cMapPacked: true,
      enableXfa: false,
      disableStream: true,
      disableAutoFetch: true,
      rangeChunkSize: 131072,
    }));
    await service.dispose();
  });

  it('ignores a late page request from an older document without touching the new one', async () => {
    const service = new PdfService();
    const pageA = createDeferred<unknown>();
    const pageB = createPageProxy({ text: 'B page' });
    const docA = createDocument({
      numPages: 3,
      getPage: (pageNumber) => (pageNumber === 1 ? pageA.promise : Promise.resolve(createPageProxy())),
    });
    const docB = createDocument({ numPages: 2, getPage: () => Promise.resolve(pageB) });
    const taskA = createLoadingTask(Promise.resolve(docA));
    const taskB = createLoadingTask(Promise.resolve(docB));
    pdfMocks.getDocument.mockReturnValueOnce(taskA).mockReturnValueOnce(taskB);

    const loadingA = service.load('doc-a');
    loadingA.catch(() => {});
    await vi.waitFor(() => expect(docA.getPage).toHaveBeenCalledWith(1));

    const loadingB = service.load('doc-b');
    await expect(loadingB).resolves.toMatchObject({ pageCount: 2 });
    expect(taskA.destroy).toHaveBeenCalledTimes(1);
    expect(service.getDocumentProxy()).toBe(docB);

    const latePageA = createPageProxy({ text: 'stale' });
    pageA.resolve(latePageA);
    await expect(loadingA).rejects.toMatchObject({ name: 'RenderingCancelledException' });
    expect(service.getDocumentProxy()).toBe(docB);
    expect(docB.destroy).not.toHaveBeenCalled();
    expect(await service.getPageProxy(1)).toBe(pageB);
    expect(service.getRetainedPageCount()).toBe(1);
    await service.dispose();
  });

  it('ignores stale outline and destination work after replacement', async () => {
    const service = new PdfService();
    const pageIndexA = createDeferred<number>();
    const pageIndexB = createPageProxy();
    const docA = createDocument({
      numPages: 2,
      getPageIndex: () => pageIndexA.promise,
    });
    const docB = createDocument({
      numPages: 2,
      getPage: () => Promise.resolve(pageIndexB),
      getPageIndex: () => Promise.resolve(2),
    });
    const taskA = createLoadingTask(Promise.resolve(docA));
    const taskB = createLoadingTask(Promise.resolve(docB));
    pdfMocks.getDocument.mockReturnValueOnce(taskA).mockReturnValueOnce(taskB);

    await service.load('doc-a');
    const staleDestination = service.resolveDestinationPage([{ num: 7, gen: 0 }]);
    await vi.waitFor(() => expect(docA.getPageIndex).toHaveBeenCalledTimes(1));
    await expect(service.load('doc-b')).resolves.toMatchObject({ pageCount: 2 });
    pageIndexA.resolve(9);
    await expect(staleDestination).resolves.toBeNull();
    await expect(service.resolveDestinationPage([{ num: 7, gen: 0 }])).resolves.toBe(3);
    expect(service.getDocumentProxy()).toBe(docB);
    await service.dispose();
  });

  it('clears a failed load and destroys its loading task', async () => {
    const service = new PdfService();
    const doc = createDocument({
      numPages: 1,
      getPage: () => Promise.reject(new Error('broken page tree')),
    });
    const task = createLoadingTask(Promise.resolve(doc));
    pdfMocks.getDocument.mockReturnValueOnce(task);
    await expect(service.load('broken')).rejects.toThrow('broken page tree');
    expect(task.destroy).toHaveBeenCalledTimes(1);
    expect(service.getDocumentProxy()).toBeNull();
    expect(service.getRetainedPageCount()).toBe(0);
    await expect(service.getPageProxy(1)).rejects.toThrow('PDF document not loaded');
  });

  it('cancels and zeroes an in-flight render when the document is replaced', async () => {
    const service = new PdfService();
    const renderDeferred = createDeferred<void>();
    const page = createPageProxy({
      render: () => ({
        promise: renderDeferred.promise,
        cancel: vi.fn(() => {
          const error = new Error('Rendering cancelled');
          error.name = 'RenderingCancelledException';
          renderDeferred.reject(error);
        }),
      }),
    });
    const doc = createDocument({
      numPages: 1,
      getPage: () => Promise.resolve(page),
    });
    pdfMocks.getDocument.mockReturnValueOnce(createLoadingTask(Promise.resolve(doc)));
    await service.load('doc');

    const contextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue({ fillRect: vi.fn(), fillStyle: '#fff' } as never);
    const { task, toBitmap } = service.renderPage(1, 200, 300, false);
    await vi.waitFor(() => expect(page.render).toHaveBeenCalledTimes(1));
    const rejected = task.promise.catch((error: unknown) => error);
    task.cancel();
    const renderError = await rejected;
    expect(renderError).toMatchObject({ name: 'RenderingCancelledException' });
    await expect(toBitmap()).rejects.toMatchObject({ name: 'RenderingCancelledException' });
    contextSpy.mockRestore();
    await service.dispose();
  });

  it('closes a bitmap created for an obsolete document generation', async () => {
    const service = new PdfService();
    const page = createPageProxy();
    const doc = createDocument({ numPages: 1, getPage: () => Promise.resolve(page) });
    const initialTask = createLoadingTask(Promise.resolve(doc));
    pdfMocks.getDocument.mockReturnValueOnce(initialTask);
    await service.load('doc');

    const contextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue({ fillRect: vi.fn(), fillStyle: '#fff' } as never);
    const bitmap = {
      width: 200,
      height: 300,
      close: vi.fn(),
    } as unknown as ImageBitmap;
    let resolveBitmap!: (bitmap: ImageBitmap) => void;
    const createBitmap = vi.fn(() => new Promise<ImageBitmap>((resolve) => {
      resolveBitmap = resolve;
    }));
    vi.stubGlobal('createImageBitmap', createBitmap);
    const { task, toBitmap } = service.renderPage(1, 200, 300, false);
    task.promise.catch(() => {});
    const bitmapPromise = toBitmap();
    const settled = bitmapPromise.catch((error: unknown) => error);
    await vi.waitFor(() => expect(createBitmap).toHaveBeenCalledTimes(1));

    const replacementTask = createLoadingTask(new Promise<never>(() => {}));
    pdfMocks.getDocument.mockReturnValueOnce(replacementTask);
    const replacement = service.load('replacement');
    replacement.catch(() => {});
    expect(initialTask.destroy).toHaveBeenCalledTimes(1);

    resolveBitmap(bitmap);
    await expect(settled).resolves.toMatchObject({ name: 'RenderingCancelledException' });
    expect(bitmap.close).toHaveBeenCalledTimes(1);
    contextSpy.mockRestore();
    await service.dispose();
  });
});

describe('PdfService search memory and cancellation', () => {
  it('releases each search-only page reference and keeps retained pages separate', async () => {
    const service = new PdfService();
    const loadPage = createPageProxy({ text: 'page one' });
    const searchPages = [
      createPageProxy({ text: 'page one' }),
      createPageProxy({ text: 'Needle here and needle again' }),
      createPageProxy({ text: 'last needle' }),
    ];
    let calls = 0;
    const doc = createDocument({
      numPages: 3,
      getPage: () => {
        calls++;
        return Promise.resolve(calls === 1 ? loadPage : searchPages[calls - 2]);
      },
    });
    pdfMocks.getDocument.mockReturnValueOnce(createLoadingTask(Promise.resolve(doc)));
    await service.load('searchable');
    expect(service.getRetainedPageCount()).toBe(1);
    expect(loadPage.cleanup).not.toHaveBeenCalled();

    const matches = await service.searchText('needle');
    expect(matches).toEqual([
      expect.objectContaining({ pageNumber: 2, matchCount: 2 }),
      expect.objectContaining({ pageNumber: 3, matchCount: 1 }),
    ]);
    for (const page of searchPages) {
      expect(page.cleanup).toHaveBeenCalledTimes(1);
    }
    expect(loadPage.cleanup).not.toHaveBeenCalled();
    expect(service.getRetainedPageCount()).toBe(1);
    await service.dispose();
  });

  it('cleans up the current search page when aborted and does not open later pages', async () => {
    const service = new PdfService();
    const textDeferred = createDeferred<{ items: Array<{ str: string }> }>();
    const searchPage = createPageProxy({ textContent: textDeferred.promise });
    const doc = createDocument({
      numPages: 4,
      getPage: (pageNumber) => Promise.resolve(
        pageNumber === 2 ? searchPage : createPageProxy(),
      ),
    });
    pdfMocks.getDocument.mockReturnValueOnce(createLoadingTask(Promise.resolve(doc)));
    await service.load('abortable');
    const controller = new AbortController();
    const search = service.searchText('needle', controller.signal);
    await vi.waitFor(() => expect(doc.getPage).toHaveBeenCalledWith(2));
    controller.abort();
    textDeferred.resolve({ items: [{ str: 'needle' }] });
    await expect(search).resolves.toEqual([]);
    expect(searchPage.cleanup).toHaveBeenCalledTimes(1);
    expect(doc.getPage).not.toHaveBeenCalledWith(3);
    await service.dispose();
  });
});
