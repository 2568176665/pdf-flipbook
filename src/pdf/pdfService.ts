import * as pdfjsLib from 'pdfjs-dist';
import type {
  PDFDocumentLoadingTask,
  PDFDocumentProxy,
  PDFPageProxy,
} from 'pdfjs-dist';
import type { OutlineNode } from '../types/flipbook';
import type { CancelableRenderTask, PageRenderExecutor } from './pageCache';

let workerConfigured = false;

export function ensurePdfWorkerConfigured(): void {
  if (workerConfigured) return;
  workerConfigured = true;
  if (typeof window !== 'undefined' && !pdfjsLib.GlobalWorkerOptions.workerSrc) {
    pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
      'pdfjs-dist/build/pdf.worker.min.mjs',
      import.meta.url,
    ).toString();
  }
}

export interface PdfSearchMatch {
  pageNumber: number;
  snippet: string;
  matchCount: number;
}

export class PdfService implements PageRenderExecutor {
  private loadingTask: PDFDocumentLoadingTask | null = null;
  private document: PDFDocumentProxy | null = null;
  private readonly pageCache = new Map<number, PDFPageProxy>();
  private readonly refPageCache = new Map<string, number>();
  /** Monotonic id of the active document load; stale async work checks this. */
  private generation = 0;
  private disposed = false;

  public getGeneration(): number {
    return this.generation;
  }

  /** Viewer page objects retained outside the texture cache. */
  public getRetainedPageCount(): number {
    return this.pageCache.size;
  }

  private staleError(): Error {
    const err = new Error('PDF document was replaced or disposed');
    err.name = 'RenderingCancelledException';
    return err;
  }

  public async load(
    source: string | Uint8Array | ArrayBuffer,
    cMapUrl?: string,
  ): Promise<{
    pageCount: number;
    aspectRatio: number;
    title: string;
    outline: OutlineNode[];
  }> {
    ensurePdfWorkerConfigured();
    const generation = ++this.generation;
    this.disposed = false;

    const previousTask = this.loadingTask;
    const previousDoc = this.document;
    this.loadingTask = null;
    this.document = null;
    this.pageCache.clear();
    this.refPageCache.clear();
    if (previousTask) {
      void previousTask.destroy().catch(() => {
        // Previous document is already gone
      });
    } else if (previousDoc) {
      void previousDoc.destroy().catch(() => {
        // Previous document is already gone
      });
    }

    const srcParam =
      typeof source === 'string'
        ? { url: source }
        : { data: source instanceof ArrayBuffer ? new Uint8Array(source) : source };

    const loadingTask = pdfjsLib.getDocument({
      ...srcParam,
      cMapUrl: cMapUrl ?? '/cmaps/',
      cMapPacked: true,
      enableXfa: false,
      // Fetch only the byte ranges needed for the visible pages. Servers
      // without Accept-Ranges fall back to a full download transparently.
      disableStream: true,
      disableAutoFetch: true,
      rangeChunkSize: 131072,
    });
    this.loadingTask = loadingTask;
    let loadedDoc: PDFDocumentProxy | null = null;

    try {
      const doc = await loadingTask.promise;
      if (this.disposed || generation !== this.generation) {
        await doc.destroy().catch(() => {
          // Ignore destroy errors on stale document
        });
        throw this.staleError();
      }

      this.document = doc;
      loadedDoc = doc;

      const firstPage = await this.getPageProxyForGeneration(1, generation, doc);
      if (this.disposed || generation !== this.generation || !this.document) {
        throw this.staleError();
      }
      const viewport = firstPage.getViewport({ scale: 1 });
      const aspectRatio = viewport.width / Math.max(1, viewport.height);

      let title = '';
      try {
        const metadata = await doc.getMetadata();
        const info = metadata.info as Record<string, unknown> | undefined;
        if (info && typeof info['Title'] === 'string') {
          title = info['Title'].trim();
        }
      } catch {
        // Metadata is optional
      }

      if (this.disposed || generation !== this.generation) {
        throw this.staleError();
      }
      const outline = await this.extractOutline(generation, doc);
      if (this.disposed || generation !== this.generation) {
        throw this.staleError();
      }

      return {
        pageCount: doc.numPages,
        aspectRatio,
        title,
        outline,
      };
    } catch (err) {
      if (generation === this.generation && this.loadingTask === loadingTask) {
        this.loadingTask = null;
        if (this.document === loadedDoc) {
          this.document = null;
        }
        this.pageCache.clear();
        this.refPageCache.clear();
        void loadingTask.destroy().catch(() => {
          // Ignore cleanup errors after a failed load
        });
      }
      throw err;
    }
  }

  public getDocumentProxy(): PDFDocumentProxy | null {
    return this.document;
  }

  public async getPageProxy(pageNumber: number): Promise<PDFPageProxy> {
    const generation = this.generation;
    const doc = this.document;
    if (this.disposed || !doc) {
      throw new Error('PDF document not loaded');
    }
    const existing = this.pageCache.get(pageNumber);
    if (existing) return existing;
    return this.getPageProxyForGeneration(pageNumber, generation, doc);
  }

  private async getPageProxyForGeneration(
    pageNumber: number,
    generation: number,
    doc: PDFDocumentProxy,
  ): Promise<PDFPageProxy> {
    if (this.disposed || generation !== this.generation || this.document !== doc) {
      throw this.staleError();
    }
    const existing = this.pageCache.get(pageNumber);
    if (existing) return existing;
    const page = await doc.getPage(pageNumber);
    if (this.disposed || generation !== this.generation || this.document !== doc) {
      throw this.staleError();
    }
    this.pageCache.set(pageNumber, page);
    return page;
  }

  public renderPage(
    pageNumber: number,
    targetWidth: number,
    targetHeight: number,
    _isThumbnail: boolean,
  ): {
    task: CancelableRenderTask;
    toBitmap: () => Promise<{ bitmap: ImageBitmap; width: number; height: number }>;
  } {
    const generation = this.generation;
    let activeRenderTask: { promise: Promise<void>; cancel: () => void } | null = null;
    let cancelled = false;

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, targetWidth);
    canvas.height = Math.max(1, targetHeight);

    const promise = (async () => {
      const page = await this.getPageProxy(pageNumber);
      if (cancelled || this.disposed || generation !== this.generation) {
        const err = new Error('Rendering cancelled');
        err.name = 'RenderingCancelledException';
        throw err;
      }

      const baseViewport = page.getViewport({ scale: 1 });
      const scaleX = targetWidth / Math.max(1, baseViewport.width);
      const scaleY = targetHeight / Math.max(1, baseViewport.height);
      const scale = Math.min(scaleX, scaleY);
      const viewport = page.getViewport({ scale });

      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));

      const ctx = canvas.getContext('2d', { alpha: false });
      if (!ctx) {
        throw new Error('2D canvas context unavailable');
      }

      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      const renderTask = page.render({
        canvasContext: ctx,
        canvas,
        viewport,
      });
      activeRenderTask = renderTask;

      if (cancelled || this.disposed || generation !== this.generation) {
        renderTask.cancel();
      }
      try {
        await renderTask.promise;
      } catch (error) {
        canvas.width = 0;
        canvas.height = 0;
        throw error;
      }
      if (cancelled || this.disposed || generation !== this.generation) {
        canvas.width = 0;
        canvas.height = 0;
        throw this.staleError();
      }
    })();

    const task: CancelableRenderTask = {
      promise,
      cancel: () => {
        cancelled = true;
        if (activeRenderTask) {
          try {
            activeRenderTask.cancel();
          } catch {
            // Ignore cancel errors
          }
        }
      },
    };

    const toBitmap = async (): Promise<{
      bitmap: ImageBitmap;
      width: number;
      height: number;
    }> => {
      if (cancelled || this.disposed || generation !== this.generation) {
        throw this.staleError();
      }
      if (typeof createImageBitmap === 'function') {
        let bitmap: ImageBitmap;
        try {
          bitmap = await createImageBitmap(canvas);
        } catch (error) {
          canvas.width = 0;
          canvas.height = 0;
          throw error;
        }
        if (cancelled || this.disposed || generation !== this.generation) {
          if (typeof bitmap.close === 'function') bitmap.close();
          throw this.staleError();
        }
        const result = {
          bitmap,
          width: canvas.width,
          height: canvas.height,
        };
        // Release intermediate canvas backing memory promptly
        canvas.width = 0;
        canvas.height = 0;
        return result;
      }
      // Fallback shim for non-browser unit test environments
      if (cancelled || this.disposed || generation !== this.generation) {
        throw this.staleError();
      }
      return {
        bitmap: canvas as unknown as ImageBitmap,
        width: canvas.width,
        height: canvas.height,
      };
    };

    return { task, toBitmap };
  }

  public async resolveDestinationPage(
    dest: string | unknown[] | null,
  ): Promise<number | null> {
    const generation = this.generation;
    const doc = this.document;
    if (!doc || !dest || this.disposed) return null;
    try {
      const explicitDest =
        typeof dest === 'string' ? await doc.getDestination(dest) : dest;
      if (this.disposed || generation !== this.generation || this.document !== doc) {
        return null;
      }
      if (!Array.isArray(explicitDest) || explicitDest.length === 0) return null;
      const ref = explicitDest[0];
      if (typeof ref === 'number') {
        return ref + 1;
      }
      if (ref && typeof ref === 'object' && 'num' in ref && 'gen' in ref) {
        const refObj = ref as { num: number; gen: number };
        const cacheKey = `${refObj.num}:${refObj.gen}`;
        const cached = this.refPageCache.get(cacheKey);
        if (cached !== undefined) return cached;
        const pageIndex = await doc.getPageIndex(
          ref as Parameters<PDFDocumentProxy['getPageIndex']>[0],
        );
        if (this.disposed || generation !== this.generation || this.document !== doc) {
          return null;
        }
        const pageNumber = pageIndex + 1;
        this.refPageCache.set(cacheKey, pageNumber);
        return pageNumber;
      }
    } catch {
      return null;
    }
    return null;
  }

  public async searchText(query: string, signal?: AbortSignal): Promise<PdfSearchMatch[]> {
    const trimmed = query.trim();
    const generation = this.generation;
    const doc = this.document;
    if (!trimmed || !doc || this.disposed) return [];
    const normalizedQuery = trimmed.toLowerCase();
    const results: PdfSearchMatch[] = [];

    for (let p = 1; p <= doc.numPages; p++) {
      if (signal?.aborted || this.disposed || generation !== this.generation) break;
      // Do not route search through the viewer's page map: search visits every
      // page and would retain PDFPageProxy objects for the lifetime of the doc.
      let page: PDFPageProxy | null = null;
      try {
        page = await doc.getPage(p);
        if (signal?.aborted || this.disposed || generation !== this.generation) break;
        const textContent = await page.getTextContent();
        if (signal?.aborted || this.disposed || generation !== this.generation) break;
        const fullText = textContent.items
          .map((item) => ('str' in item ? item.str : ''))
          .join(' ');
        const lower = fullText.toLowerCase();

        let count = 0;
        let firstIdx = -1;
        let pos = 0;
        while (true) {
          const idx = lower.indexOf(normalizedQuery, pos);
          if (idx === -1) break;
          if (firstIdx === -1) firstIdx = idx;
          count++;
          pos = idx + normalizedQuery.length;
        }

        if (count > 0 && firstIdx !== -1) {
          const start = Math.max(0, firstIdx - 32);
          const end = Math.min(fullText.length, firstIdx + trimmed.length + 48);
          const prefix = start > 0 ? '…' : '';
          const suffix = end < fullText.length ? '…' : '';
          results.push({
            pageNumber: p,
            snippet: `${prefix}${fullText.slice(start, end).trim()}${suffix}`,
            matchCount: count,
          });
        }
      } catch {
        // A page that cannot be read must not abort the whole search.
      } finally {
        try {
          page?.cleanup();
        } catch {
          // Ignore cleanup errors for pages already released
        }
      }
    }

    return results;
  }

  private async extractOutline(
    generation: number,
    doc: PDFDocumentProxy,
  ): Promise<OutlineNode[]> {
    try {
      const raw = await doc.getOutline();
      if (this.disposed || generation !== this.generation) return [];
      if (!raw || raw.length === 0) return [];

      const convert = (items: typeof raw): OutlineNode[] =>
        items.map((item) => ({
          title: (item.title || '').replace(/\0/g, '').trim(),
          dest: item.dest ?? null,
          url: item.url ?? null,
          items: item.items ? convert(item.items) : [],
        }));

      return convert(raw);
    } catch {
      return [];
    }
  }

  public async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.generation++;
    const loadingTask = this.loadingTask;
    const doc = this.document;
    this.loadingTask = null;
    this.document = null;
    this.pageCache.clear();
    this.refPageCache.clear();
    try {
      if (loadingTask) {
        await loadingTask.destroy();
      }
    } catch {
      // Ignore destroy errors
    }
    try {
      if (doc) {
        await doc.destroy();
      }
    } catch {
      // Ignore destroy errors
    }
  }
}
