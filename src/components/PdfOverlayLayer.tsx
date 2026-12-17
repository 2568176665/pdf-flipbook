import { useEffect, useRef } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import { EventBus, LinkTarget, PDFLinkService } from 'pdfjs-dist/web/pdf_viewer.mjs';
import type { SpreadSlotLayout } from '../engine/types';
import { fitPageContentRect } from '../engine/stepTurn';
import type { PdfService } from '../pdf/pdfService';

interface PdfOverlayLayerProps {
  pdfService: PdfService;
  documentVersion: number;
  layouts: SpreadSlotLayout[];
  isAnimating: boolean;
  enabled: boolean;
  retryAttempt?: number;
  onLayerError?: (pageNumber: number, message: string) => void;
  onNavigatePage: (pageNumber: number) => void;
}

interface PageLayerSlotProps {
  pdfService: PdfService;
  documentVersion: number;
  layout: SpreadSlotLayout;
  retryAttempt: number;
  onLayerError?: (pageNumber: number, message: string) => void;
  onNavigatePage: (pageNumber: number) => void;
}

function PageLayerSlot({
  pdfService,
  documentVersion,
  layout,
  retryAttempt,
  onLayerError,
  onNavigatePage,
}: PageLayerSlotProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const onNavigateRef = useRef(onNavigatePage);
  const onLayerErrorRef = useRef(onLayerError);
  onNavigateRef.current = onNavigatePage;
  onLayerErrorRef.current = onLayerError;

  useEffect(() => {
    const host = hostRef.current;
    const doc = pdfService.getDocumentProxy();
    if (!host || !doc || layout.width < 10 || layout.height < 10) return;

    let cancelled = false;
    let activeTextLayer: pdfjsLib.TextLayer | null = null;
    let cancelAnnotation: (() => void) | null = null;

    const textDiv = document.createElement('div');
    textDiv.className = 'textLayer';
    const annotationDiv = document.createElement('div');
    annotationDiv.className = 'annotationLayer';
    host.replaceChildren(textDiv, annotationDiv);

    const eventBus = new EventBus();
    const linkService = new PDFLinkService({
      eventBus,
      externalLinkTarget: LinkTarget.BLANK,
      externalLinkRel: 'noopener noreferrer',
    });
    linkService.setDocument(doc, null);
    linkService.setViewer({
      pagesCount: doc.numPages,
      currentPageNumber: layout.pageNumber,
      scrollPageIntoView: ({ pageNumber }: { pageNumber: number }) => {
        if (!cancelled) onNavigateRef.current(pageNumber);
      },
    });
    // Override goToDestination / goToPage so internal PDF links flip directly
    const origGoToPage = linkService.goToPage.bind(linkService);
    linkService.goToPage = (val: string | number) => {
      const pageNum = typeof val === 'number' ? val : parseInt(String(val), 10);
      if (Number.isFinite(pageNum) && pageNum >= 1 && pageNum <= doc.numPages) {
        if (!cancelled) onNavigateRef.current(pageNum);
        return;
      }
      origGoToPage(val);
    };

    const origGoToDest = linkService.goToDestination.bind(linkService);
    linkService.goToDestination = async (dest: string | unknown[]) => {
      const resolved = await pdfService.resolveDestinationPage(dest);
      if (cancelled) return;
      if (resolved !== null) {
        onNavigateRef.current(resolved);
        return;
      }
      try {
        await origGoToDest(dest);
      } catch {
        // Document may have been replaced while resolving the destination.
      }
    };

    (async () => {
      try {
        const page = await pdfService.getPageProxy(layout.pageNumber);
        if (cancelled) return;

        const baseViewport = page.getViewport({ scale: 1 });
        const fitted = fitPageContentRect(
          layout.width,
          layout.height,
          baseViewport.width / Math.max(1, baseViewport.height),
        );
        host.style.left = `${layout.x + fitted.x}px`;
        host.style.top = `${layout.y + fitted.y}px`;
        host.style.width = `${fitted.width}px`;
        host.style.height = `${fitted.height}px`;
        const scale = fitted.width / Math.max(1, baseViewport.width);
        const viewport = page.getViewport({ scale });

        host.style.setProperty('--total-scale-factor', String(viewport.scale));
        host.style.setProperty('--scale-round-x', '1px');
        host.style.setProperty('--scale-round-y', '1px');

        pdfjsLib.setLayerDimensions(textDiv, viewport);
        pdfjsLib.setLayerDimensions(annotationDiv, viewport);

        const textContent = await page.getTextContent();
        if (cancelled) return;

        activeTextLayer = new pdfjsLib.TextLayer({
          textContentSource: textContent,
          container: textDiv,
          viewport,
        });
        await activeTextLayer.render();
        if (cancelled) return;

        const annotations = await page.getAnnotations({ intent: 'display' });
        if (cancelled) return;

        if (annotations.length > 0) {
          const annotationLayer = new pdfjsLib.AnnotationLayer({
            div: annotationDiv,
            accessibilityManager: null,
            annotationCanvasMap: null,
            annotationEditorUIManager: null,
            page,
            viewport: viewport.clone({ dontFlip: true }),
            structTreeLayer: null,
            commentManager: null,
            linkService,
            annotationStorage: doc.annotationStorage,
          });
          const cancelable = annotationLayer as unknown as { cancel?: () => void };
          if (typeof cancelable.cancel === 'function') {
            cancelAnnotation = () => cancelable.cancel?.();
          }
          await annotationLayer.render({
            viewport: viewport.clone({ dontFlip: true }),
            div: annotationDiv,
            annotations,
            page,
            linkService,
            imageResourcesPath: '/images/pdfjs/',
            renderForms: true,
            annotationStorage: doc.annotationStorage,
          });
        }
      } catch (error) {
        if (cancelled) return;
        if (error instanceof Error && error.name === 'RenderingCancelledException') {
          return;
        }
        const message =
          error instanceof Error && error.message
            ? error.message
            : 'Unable to render this page text and annotations.';
        onLayerErrorRef.current?.(layout.pageNumber, message);
      }
    })();

    return () => {
      cancelled = true;
      if (activeTextLayer) {
        try {
          activeTextLayer.cancel();
        } catch {
          // Ignore
        }
      }
      if (cancelAnnotation) {
        try {
          cancelAnnotation();
        } catch {
          // Ignore
        }
      }
      host.replaceChildren();
    };
  }, [
    pdfService,
    documentVersion,
    retryAttempt,
    layout.pageNumber,
    layout.x,
    layout.y,
    layout.width,
    layout.height,
  ]);

  return (
    <div
      ref={hostRef}
      className="fb-pdf-page-overlay"
      data-page-number={layout.pageNumber}
      style={{
        left: `${layout.x}px`,
        top: `${layout.y}px`,
        width: `${layout.width}px`,
        height: `${layout.height}px`,
      }}
    />
  );
}

export function PdfOverlayLayer({
  pdfService,
  documentVersion,
  layouts,
  isAnimating,
  enabled,
  retryAttempt = 0,
  onLayerError,
  onNavigatePage,
}: PdfOverlayLayerProps) {
  if (!enabled || layouts.length === 0) return null;

  return (
    <div
      className={`fb-pdf-overlays ${isAnimating ? 'fb-animating' : ''}`}
      aria-label="PDF text and links"
    >
      {layouts.map((layout) => (
        <PageLayerSlot
          key={`${documentVersion}-${layout.pageNumber}-${layout.side}`}
          pdfService={pdfService}
          documentVersion={documentVersion}
          layout={layout}
          retryAttempt={retryAttempt}
          onLayerError={onLayerError}
          onNavigatePage={onNavigatePage}
        />
      ))}
    </div>
  );
}
