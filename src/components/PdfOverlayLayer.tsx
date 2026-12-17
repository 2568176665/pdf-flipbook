import { useEffect, useRef } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import { EventBus, LinkTarget, PDFLinkService } from 'pdfjs-dist/web/pdf_viewer.mjs';
import type { SpreadSlotLayout } from '../engine/types';
import type { PdfService } from '../pdf/pdfService';

interface PdfOverlayLayerProps {
  pdfService: PdfService;
  layouts: SpreadSlotLayout[];
  isAnimating: boolean;
  enabled: boolean;
  onNavigatePage: (pageNumber: number) => void;
}

interface PageLayerSlotProps {
  pdfService: PdfService;
  layout: SpreadSlotLayout;
  onNavigatePage: (pageNumber: number) => void;
}

function PageLayerSlot({ pdfService, layout, onNavigatePage }: PageLayerSlotProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const onNavigateRef = useRef(onNavigatePage);
  onNavigateRef.current = onNavigatePage;

  useEffect(() => {
    const host = hostRef.current;
    const doc = pdfService.getDocumentProxy();
    if (!host || !doc || layout.width < 10 || layout.height < 10) return;

    let cancelled = false;
    let activeTextLayer: pdfjsLib.TextLayer | null = null;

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
        onNavigateRef.current(pageNumber);
      },
    });
    // Override goToDestination / goToPage so internal PDF links flip directly
    const origGoToPage = linkService.goToPage.bind(linkService);
    linkService.goToPage = (val: string | number) => {
      const pageNum = typeof val === 'number' ? val : parseInt(String(val), 10);
      if (Number.isFinite(pageNum) && pageNum >= 1 && pageNum <= doc.numPages) {
        onNavigateRef.current(pageNum);
        return;
      }
      origGoToPage(val);
    };

    const origGoToDest = linkService.goToDestination.bind(linkService);
    linkService.goToDestination = async (dest: string | unknown[]) => {
      const resolved = await pdfService.resolveDestinationPage(dest);
      if (resolved !== null) {
        onNavigateRef.current(resolved);
        return;
      }
      return origGoToDest(dest);
    };

    (async () => {
      try {
        const page = await pdfService.getPageProxy(layout.pageNumber);
        if (cancelled) return;

        const baseViewport = page.getViewport({ scale: 1 });
        const scale = Math.min(
          layout.width / Math.max(1, baseViewport.width),
          layout.height / Math.max(1, baseViewport.height),
        );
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
      } catch {
        // Ignore cancelled/disposed page layer tasks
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
      host.replaceChildren();
    };
  }, [pdfService, layout.pageNumber, layout.width, layout.height]);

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
  layouts,
  isAnimating,
  enabled,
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
          key={`${layout.pageNumber}-${layout.side}`}
          pdfService={pdfService}
          layout={layout}
          onNavigatePage={onNavigatePage}
        />
      ))}
    </div>
  );
}
