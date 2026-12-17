import { useEffect, useRef, useState } from 'react';
import type { ActiveSidebar, OutlineNode } from '../types/flipbook';
import type { PageCacheManager } from '../pdf/pageCache';
import { ChevronRightIcon, CloseIcon } from './Icons';

interface SidebarProps {
  activeSidebar: ActiveSidebar;
  totalPages: number;
  currentPage: number;
  outline: OutlineNode[];
  pageCache: PageCacheManager;
  documentVersion: number;
  onSelectPage: (page: number) => void;
  onSelectOutlineNode: (node: OutlineNode) => void;
  onClose?: () => void;
}

interface ThumbnailRowProps {
  pageNumber: number;
  selected: boolean;
  pageCache: PageCacheManager;
  onSelectPage: (page: number) => void;
}

const THUMB_ROW_HEIGHT = 210;
const THUMB_OVERSCAN = 3;

function ThumbnailRow({
  pageNumber,
  selected,
  pageCache,
  onSelectPage,
}: ThumbnailRowProps) {
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const el = buttonRef.current;
    const canvas = canvasRef.current;
    if (!el || !canvas) return;

    const paint = () => {
      const cached = pageCache.peek(pageNumber, true);
      if (!cached) {
        const ctx = canvas.getContext('2d');
        ctx?.clearRect(0, 0, canvas.width, canvas.height);
        return;
      }
      canvas.width = cached.width;
      canvas.height = cached.height;
      const ctx = canvas.getContext('2d');
      try {
        ctx?.drawImage(cached.bitmap, 0, 0, canvas.width, canvas.height);
      } catch {
        // Ignore closed bitmap
      }
    };

    paint();
    const unsubscribe = pageCache.subscribePage(pageNumber, paint);

    if (typeof IntersectionObserver !== 'function') {
      if (!pageCache.peek(pageNumber, true)) {
        pageCache.requestThumbnail(pageNumber, 130, 170);
      }
      return unsubscribe;
    }

    const root = el.closest('.fb-sidemenu-body');
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          if (!pageCache.peek(pageNumber, true)) {
            pageCache.requestThumbnail(pageNumber, 130, 170);
          }
        }
      },
      { root, rootMargin: '200px' },
    );
    observer.observe(el);
    return () => {
      unsubscribe();
      observer.disconnect();
    };
  }, [pageNumber, pageCache]);

  return (
    <button
      ref={buttonRef}
      type="button"
      className={`fb-thumb-item ${selected ? 'fb-selected' : ''}`}
      aria-label={`Go to page ${pageNumber}`}
      aria-current={selected ? 'page' : undefined}
      onClick={() => onSelectPage(pageNumber)}
    >
      <canvas ref={canvasRef} className="fb-thumb-canvas" width={130} height={170} />
      <span className="fb-thumb-num">{pageNumber}</span>
    </button>
  );
}

function OutlineItem({
  node,
  onSelect,
}: {
  node: OutlineNode;
  onSelect: (node: OutlineNode) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const hasChildren = node.items.length > 0;

  return (
    <li>
      <div className="fb-outline-row">
        {hasChildren ? (
          <button
            type="button"
            className="fb-outline-toggle"
            aria-expanded={expanded}
            aria-label={`Toggle ${node.title}`}
            onClick={() => setExpanded((prev) => !prev)}
          >
            <ChevronRightIcon
              style={{
                width: 14,
                height: 14,
                transform: expanded ? 'rotate(90deg)' : 'none',
                transition: 'transform 0.15s ease',
              }}
            />
          </button>
        ) : (
          <span style={{ width: 24, flexShrink: 0 }} aria-hidden="true" />
        )}
        <button
          type="button"
          className="fb-outline-link"
          title={node.title}
          onClick={() => onSelect(node)}
        >
          {node.title || 'Untitled'}
        </button>
      </div>
      {hasChildren && expanded && (
        <ul className="fb-outline-children">
          {node.items.map((child, idx) => (
            <OutlineItem key={`${child.title}-${idx}`} node={child} onSelect={onSelect} />
          ))}
        </ul>
      )}
    </li>
  );
}

export function Sidebar({
  activeSidebar,
  totalPages,
  currentPage,
  outline,
  pageCache,
  documentVersion,
  onSelectPage,
  onSelectOutlineNode,
  onClose,
}: SidebarProps) {
  const isOpen = activeSidebar !== 'none';
  const title = activeSidebar === 'outline' ? 'Outline' : 'Thumbnails';
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(600);

  // Cancel any queued/running thumbnail renders as soon as thumbnails are
  // closed or another panel (outline) replaces them.
  useEffect(() => {
    if (activeSidebar === 'thumbnails') {
      return () => pageCache.cancelThumbnails();
    }
    pageCache.cancelThumbnails();
  }, [activeSidebar, documentVersion, pageCache]);

  // Keep the current page's thumbnail in view even when virtualized.
  useEffect(() => {
    if (activeSidebar !== 'thumbnails') return;
    const body = bodyRef.current;
    if (!body) return;
    const rowTop = (Math.max(1, currentPage) - 1) * THUMB_ROW_HEIGHT;
    const rowBottom = rowTop + THUMB_ROW_HEIGHT;
    if (rowTop < body.scrollTop) {
      body.scrollTop = rowTop;
    } else if (rowBottom > body.scrollTop + body.clientHeight) {
      body.scrollTop = rowBottom - body.clientHeight;
    }
    setScrollTop(body.scrollTop);
  }, [activeSidebar, currentPage]);

  useEffect(() => {
    if (activeSidebar !== 'thumbnails') return;
    const body = bodyRef.current;
    if (!body) return;
    const update = () => {
      setScrollTop(body.scrollTop);
      if (body.clientHeight > 0) setViewportHeight(body.clientHeight);
    };
    update();
    body.addEventListener('scroll', update, { passive: true });
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver === 'function') {
      observer = new ResizeObserver(() => update());
      observer.observe(body);
    }
    return () => {
      body.removeEventListener('scroll', update);
      observer?.disconnect();
    };
  }, [activeSidebar]);

  const startIndex = Math.max(
    0,
    Math.floor(scrollTop / THUMB_ROW_HEIGHT) - THUMB_OVERSCAN,
  );
  const endIndex = Math.min(
    totalPages,
    Math.ceil((scrollTop + viewportHeight) / THUMB_ROW_HEIGHT) + THUMB_OVERSCAN,
  );
  const visiblePages =
    activeSidebar === 'thumbnails'
      ? Array.from({ length: Math.max(0, endIndex - startIndex) }, (_, i) => startIndex + i + 1)
      : [];

  return (
    <aside
      className={`fb-sidemenu ${isOpen ? 'fb-sidemenu-visible' : ''}`}
      aria-label={title}
      aria-hidden={!isOpen}
      inert={!isOpen || undefined}
    >
      {activeSidebar === 'outline' && (
        <div className="fb-sidemenu-header">
          <span>{title}</span>
        </div>
      )}

      {onClose && (
        <button
          type="button"
          className="fb-sidemenu-close-tab"
          aria-label={`Close ${title.toLowerCase()}`}
          onClick={onClose}
        >
          <CloseIcon style={{ width: 15, height: 15 }} />
        </button>
      )}

      <div ref={bodyRef} className="fb-sidemenu-body">
        {activeSidebar === 'thumbnails' && (
          <div
            className="fb-thumb-virtual"
            style={{ height: `${totalPages * THUMB_ROW_HEIGHT}px` }}
          >
            {visiblePages.map((pageNum) => (
              <div
                key={`${documentVersion}-${pageNum}`}
                className="fb-thumb-cell"
                style={{
                  top: `${(pageNum - 1) * THUMB_ROW_HEIGHT}px`,
                  height: `${THUMB_ROW_HEIGHT}px`,
                }}
              >
                <ThumbnailRow
                  pageNumber={pageNum}
                  selected={pageNum === currentPage}
                  pageCache={pageCache}
                  onSelectPage={onSelectPage}
                />
              </div>
            ))}
          </div>
        )}

        {activeSidebar === 'outline' && (
          outline.length > 0 ? (
            <ul className="fb-outline-list">
              {outline.map((node, idx) => (
                <OutlineItem
                  key={`${node.title}-${idx}`}
                  node={node}
                  onSelect={onSelectOutlineNode}
                />
              ))}
            </ul>
          ) : (
            <p style={{ fontSize: 13, color: 'var(--fb-fg-muted)', margin: 0 }}>
              No outline available.
            </p>
          )
        )}
      </div>
    </aside>
  );
}
