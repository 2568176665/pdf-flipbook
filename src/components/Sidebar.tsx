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
  cacheVersion: number;
  onSelectPage: (page: number) => void;
  onSelectOutlineNode: (node: OutlineNode) => void;
  onClose?: () => void;
}

interface ThumbnailRowProps {
  pageNumber: number;
  selected: boolean;
  pageCache: PageCacheManager;
  cacheVersion: number;
  onSelectPage: (page: number) => void;
}

function ThumbnailRow({
  pageNumber,
  selected,
  pageCache,
  cacheVersion,
  onSelectPage,
}: ThumbnailRowProps) {
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const el = buttonRef.current;
    if (!el) return;

    const cached = pageCache.get(pageNumber, true);
    if (cached && canvasRef.current) {
      const canvas = canvasRef.current;
      canvas.width = cached.width;
      canvas.height = cached.height;
      const ctx = canvas.getContext('2d');
      try {
        ctx?.drawImage(cached.bitmap, 0, 0, canvas.width, canvas.height);
      } catch {
        // Ignore closed bitmap
      }
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          pageCache.requestThumbnail(pageNumber, 130, 170);
          observer.disconnect();
        }
      },
      { rootMargin: '200px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [pageNumber, pageCache, cacheVersion]);

  useEffect(() => {
    if (selected && buttonRef.current) {
      buttonRef.current.scrollIntoView({ block: 'nearest' });
    }
  }, [selected]);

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
  cacheVersion,
  onSelectPage,
  onSelectOutlineNode,
  onClose,
}: SidebarProps) {
  const isOpen = activeSidebar !== 'none';
  const title = activeSidebar === 'outline' ? 'Outline' : 'Thumbnails';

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

      <div className="fb-sidemenu-body">
        {activeSidebar === 'thumbnails' && (
          <div>
            {Array.from({ length: totalPages }, (_, idx) => idx + 1).map((pageNum) => (
              <ThumbnailRow
                key={pageNum}
                pageNumber={pageNum}
                selected={pageNum === currentPage}
                pageCache={pageCache}
                cacheVersion={cacheVersion}
                onSelectPage={onSelectPage}
              />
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
