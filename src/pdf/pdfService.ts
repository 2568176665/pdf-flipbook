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

export interface PdfLinkTargetResolver {
  navigateToPage: (pageNumber: number) => void;
}

export class PdfService implements PageRenderExecutor {
  private loadingTask: PDFDocumentLoadingTask | null = null;
  private document: PDFDocumentProxy | null = null;
  private readonly pageCache = new Map<number, PDFPageProxy>();
  private readonly refPageCache = new Map<string, number>();
  private disposed = false;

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
    this.disposed = false;

    const srcParam =
      typeof source === 'string'
        ? { url: source }
        : { data: source instanceof ArrayBuffer ? new Uint8Array(source) : source };

    this.loadingTask = pdfjsLib.getDocument({
      ...srcParam,
      cMapUrl: cMapUrl ?? '/cmaps/',
      cMapPacked: true,
      enableXfa: false,
    });

    const doc = await this.loadingTask.promise;
    if (this.disposed) {
      await doc.destroy();
      throw new Error('PdfService disposed during load');
    }

    this.document = doc;

    const firstPage = await this.getPageProxy(1);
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

    const outline = await this.extractOutline();

    return {
      pageCount: doc.numPages,
      aspectRatio,
      title,
      outline,
    };
  }

  public getDocumentProxy(): PDFDocumentProxy | null {
    return this.document;
  }

  public async getPageProxy(pageNumber: number): Promise<PDFPageProxy> {
    if (this.disposed || !this.document) {
      throw new Error('PDF document not loaded');
    }
    const existing = this.pageCache.get(pageNumber);
    if (existing) return existing;
    const page = await this.document.getPage(pageNumber);
    if (this.disposed) {
      throw new Error('PdfService disposed');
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
    let activeRenderTask: { promise: Promise<void>; cancel: () => void } | null = null;
    let cancelled = false;

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, targetWidth);
    canvas.height = Math.max(1, targetHeight);

    const promise = (async () => {
      const page = await this.getPageProxy(pageNumber);
      if (cancelled || this.disposed) {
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

      if (cancelled || this.disposed) {
        renderTask.cancel();
      }
      await renderTask.promise;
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
      if (typeof createImageBitmap === 'function') {
        const bitmap = await createImageBitmap(canvas);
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
    if (!this.document || !dest) return null;
    try {
      const explicitDest =
        typeof dest === 'string' ? await this.document.getDestination(dest) : dest;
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
        const pageIndex = await this.document.getPageIndex(
          ref as Parameters<PDFDocumentProxy['getPageIndex']>[0],
        );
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
    if (!trimmed || !this.document) return [];
    const normalizedQuery = trimmed.toLowerCase();
    const results: PdfSearchMatch[] = [];

    for (let p = 1; p <= this.document.numPages; p++) {
      if (signal?.aborted || this.disposed) break;
      const page = await this.getPageProxy(p);
      const textContent = await page.getTextContent();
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
    }

    return results;
  }

  private async extractOutline(): Promise<OutlineNode[]> {
    if (!this.document) return [];
    try {
      const raw = await this.document.getOutline();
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
