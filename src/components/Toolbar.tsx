import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { ActiveSidebar, Direction, PageMode, ResolvedTheme } from '../types/flipbook';
import {
  BookOpenIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronsLeftIcon,
  ChevronsRightIcon,
  DownloadIcon,
  FullscreenIcon,
  GridIcon,
  HelpIcon,
  ListTreeIcon,
  MoreVerticalIcon,
  PauseIcon,
  PlayIcon,
  SearchIcon,
  ShareIcon,
  SinglePageIcon,
  SunMoonIcon,
  VolumeIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from './Icons';

interface ToolbarProps {
  currentPage: number;
  totalPages: number;
  pageMode: PageMode;
  direction: Direction;
  zoom: number;
  minZoom: number;
  maxZoom: number;
  resolvedTheme: ResolvedTheme;
  activeSidebar: ActiveSidebar;
  soundEnabled: boolean;
  autoPlay: boolean;
  showAutoPlay: boolean;
  enableDownload: boolean;
  downloadUrl: string | null;
  enableSearch: boolean;
  hasOutline: boolean;
  searchPopoverId: string;
  onPrev: () => void;
  onNext: () => void;
  onGotoPage: (page: number) => void;
  onToggleAutoPlay: () => void;
  onToggleSidebar: (panel: Exclude<ActiveSidebar, 'none'>) => void;
  onZoomToggle: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onToggleFullscreen: () => void;
  onTogglePageMode: () => void;
  onToggleSound: () => void;
  onToggleTheme: () => void;
  onOpenShare: () => void;
  onOpenHelp: () => void;
}

export function Toolbar({
  currentPage,
  totalPages,
  pageMode,
  direction,
  zoom,
  minZoom,
  maxZoom,
  resolvedTheme,
  activeSidebar,
  soundEnabled,
  autoPlay,
  showAutoPlay,
  enableDownload,
  downloadUrl,
  enableSearch,
  hasOutline,
  searchPopoverId,
  onPrev,
  onNext,
  onGotoPage,
  onToggleAutoPlay,
  onToggleSidebar,
  onZoomToggle,
  onZoomIn,
  onZoomOut,
  onToggleFullscreen,
  onTogglePageMode,
  onToggleSound,
  onToggleTheme,
  onOpenShare,
  onOpenHelp,
}: ToolbarProps) {
  const pageInputId = useId();
  const moreMenuId = useId();
  const moreBtnRef = useRef<HTMLButtonElement | null>(null);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);

  const [draftPage, setDraftPage] = useState(String(currentPage));
  const scrubbing = useRef(false);
  const [preview, setPreview] = useState<number | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);

  useEffect(() => {
    setDraftPage(String(currentPage));
  }, [currentPage]);

  useEffect(() => {
    const menu = moreMenuRef.current;
    if (!menu) return;
    const handleToggle = (e: Event) => {
      const ev = e as ToggleEvent;
      setMoreOpen(ev.newState === 'open');
    };
    menu.addEventListener('toggle', handleToggle);
    return () => menu.removeEventListener('toggle', handleToggle);
  }, []);

  const isRtl = direction === 'rtl';
  const atStart = currentPage <= 1;
  const atEnd = totalPages > 0 && currentPage >= totalPages;
  const prevDisabled = isRtl ? atEnd : atStart;
  const nextDisabled = isRtl ? atStart : atEnd;

  const commitPage = () => {
    const parsed = parseInt(draftPage, 10);
    if (Number.isFinite(parsed) && totalPages > 0) {
      const clamped = Math.min(totalPages, Math.max(1, parsed));
      setDraftPage(String(clamped));
      if (clamped !== currentPage) {
        onGotoPage(clamped);
      }
    } else {
      setDraftPage(String(currentPage));
    }
  };

  const handlePageSubmit = (e: FormEvent) => {
    e.preventDefault();
    e.currentTarget.querySelector('input')?.blur();
  };

  const closeMoreMenu = () => {
    const menu = moreMenuRef.current;
    if (menu && typeof menu.hidePopover === 'function') {
      try {
        menu.hidePopover();
      } catch {
        // Ignore if already closed
      }
    }
  };

  const positionMoreMenu = () => {
    const btn = moreBtnRef.current;
    const menu = moreMenuRef.current;
    if (!btn || !menu) return;
    const rect = btn.getBoundingClientRect();
    menu.style.position = 'fixed';
    menu.style.right = `${Math.max(8, window.innerWidth - rect.right)}px`;
    const above = rect.top > window.innerHeight / 2;
    menu.style.bottom = above ? (window.innerHeight - rect.top + 10) + 'px' : 'auto';
    menu.style.top = above ? 'auto' : (rect.bottom + 10) + 'px';
    menu.style.maxHeight = (Math.max(rect.top, window.innerHeight - rect.bottom) - 20) + 'px';
    menu.style.left = 'auto';
  };

  return (
    <nav className="fb-toolbar" aria-label="Flipbook controls">
      <button
        type="button"
        className="fb-btn"
        aria-label="Previous Page"
        title="Previous Page"
        disabled={prevDisabled}
        onClick={onPrev}
      >
        <ChevronLeftIcon />
      </button>

      <form className="fb-page-box" onSubmit={handlePageSubmit}>
        <input
          id={pageInputId}
          className="fb-page-input"
          type="text"
          inputMode="numeric"
          aria-label="Go to page"
          value={draftPage}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => setDraftPage(e.target.value)}
          onBlur={commitPage}
        />
        <label className="fb-page-label" htmlFor={pageInputId}>
          <strong>{preview ?? currentPage}</strong> / {totalPages || 0}
        </label>
      </form>

      <button
        type="button"
        className="fb-btn"
        aria-label="Next Page"
        title="Next Page"
        disabled={nextDisabled}
        onClick={onNext}
      >
        <ChevronRightIcon />
      </button>

      <input
        className="fb-scrubber"
        style={{ backgroundSize: (100 * ((preview ?? currentPage) - 1) / Math.max(1, totalPages - 1)) + '% 3px' }}
        type="range"
        aria-label="Browse pages"
        dir={direction}
        min={1}
        max={Math.max(1, totalPages)}
        disabled={totalPages < 2}
        value={preview ?? currentPage}
        onPointerDown={(e) => {
          scrubbing.current = true;
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onChange={(e) => {
          const page = e.currentTarget.valueAsNumber;
          if (scrubbing.current) setPreview(page);
          else onGotoPage(page);
        }}
        onPointerUp={(e) => {
          scrubbing.current = false;
          onGotoPage(e.currentTarget.valueAsNumber);
          setPreview(null);
        }}
        onLostPointerCapture={() => {
          scrubbing.current = false;
          setPreview(null);
        }}
      />

      {showAutoPlay && (
        <button
          type="button"
          className={`fb-btn fb-hide-medium ${autoPlay ? 'fb-active' : ''}`}
          aria-label={autoPlay ? 'Pause AutoPlay' : 'Start AutoPlay'}
          aria-pressed={autoPlay}
          title={autoPlay ? 'Pause AutoPlay' : 'Start AutoPlay'}
          onClick={onToggleAutoPlay}
        >
          {autoPlay ? <PauseIcon /> : <PlayIcon />}
        </button>
      )}

      {hasOutline && (
        <button
          type="button"
          className={`fb-btn fb-outline-button ${activeSidebar === 'outline' ? 'fb-active' : ''}`}
          aria-label="Toggle Outline/Bookmark"
          aria-pressed={activeSidebar === 'outline'}
          title="Toggle Outline/Bookmark"
          onClick={() => onToggleSidebar('outline')}
        >
          <ListTreeIcon />
        </button>
      )}

      <button
        type="button"
        className={`fb-btn ${activeSidebar === 'thumbnails' ? 'fb-active' : ''}`}
        aria-label="Toggle Thumbnails"
        aria-pressed={activeSidebar === 'thumbnails'}
        title="Toggle Thumbnails"
        onClick={() => onToggleSidebar('thumbnails')}
      >
        <GridIcon />
      </button>

      <button
        type="button"
        className="fb-btn fb-hide-medium"
        aria-label="Zoom Out"
        title="Zoom Out"
        disabled={zoom <= minZoom + 0.01}
        onClick={onZoomOut}
      >
        <ZoomOutIcon />
      </button>

      <button
        type="button"
        className="fb-btn fb-zoom-level"
        onClick={onZoomToggle}
        title={zoom > 1.01 ? 'Fit to screen' : 'Enlarge page'}
        aria-label={zoom > 1.01 ? 'Fit to screen' : 'Enlarge page'}
      >
        {Math.round(zoom * 100)}%
      </button>

      <button
        type="button"
        className="fb-btn fb-hide-medium"
        aria-label="Zoom In"
        title="Zoom In"
        disabled={zoom >= maxZoom - 0.01}
        onClick={onZoomIn}
      >
        <ZoomInIcon />
      </button>

      <button
        type="button"
        className="fb-btn fb-hide-medium"
        aria-label="Toggle Fullscreen"
        title="Toggle Fullscreen"
        onClick={onToggleFullscreen}
      >
        <FullscreenIcon />
      </button>

      <button
        type="button"
        className="fb-btn fb-hide-medium"
        aria-label="Share"
        title="Share"
        onClick={onOpenShare}
      >
        <ShareIcon />
      </button>

      <button
        ref={moreBtnRef}
        type="button"
        className={`fb-btn ${moreOpen ? 'fb-active' : ''}`}
        aria-label="More"
        title="More"
        aria-expanded={moreOpen}
        aria-controls={moreMenuId}
        popoverTarget={moreMenuId}
        onClick={positionMoreMenu}
      >
        <MoreVerticalIcon />
      </button>

      <div
        ref={moreMenuRef}
        id={moreMenuId}
        popover="auto"
        className="fb-popover-menu"
        role="menu"
        aria-label="More actions"
      >
        <button
          type="button"
          className="fb-menu-item fb-compact-action"
          role="menuitem"
          onClick={() => {
            closeMoreMenu();
            onOpenShare();
          }}
        >
          <ShareIcon />
          <span>Share</span>
        </button>
        <button
          type="button"
          className="fb-menu-item fb-compact-action"
          role="menuitem"
          onClick={() => {
            closeMoreMenu();
            onToggleFullscreen();
          }}
        >
          <FullscreenIcon />
          <span>Toggle fullscreen</span>
        </button>
        {enableSearch && (
          <button
            type="button"
            className="fb-menu-item"
            role="menuitem"
            popoverTarget={searchPopoverId}
            onClick={closeMoreMenu}
          >
            <SearchIcon />
            <span>Search</span>
          </button>
        )}
        <button
          type="button"
          className="fb-menu-item"
          role="menuitem"
          onClick={() => {
            onToggleTheme();
            closeMoreMenu();
          }}
        >
          <SunMoonIcon isDark={resolvedTheme === 'dark'} />
          <span>{resolvedTheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}</span>
        </button>

        {enableDownload && downloadUrl && (
          <a
            href={downloadUrl}
            download
            target="_blank"
            rel="noopener noreferrer"
            className="fb-menu-item"
            role="menuitem"
            onClick={closeMoreMenu}
          >
            <DownloadIcon style={{ width: 15, height: 15 }} />
            <span>Download PDF File</span>
          </a>
        )}

        <button
          type="button"
          className="fb-menu-item"
          role="menuitem"
          onClick={() => {
            onTogglePageMode();
            closeMoreMenu();
          }}
        >
          {pageMode === 'single' ? (
            <BookOpenIcon style={{ width: 15, height: 15 }} />
          ) : (
            <SinglePageIcon style={{ width: 15, height: 15 }} />
          )}
          <span>{pageMode === 'single' ? 'Double Page Mode' : 'Single Page Mode'}</span>
        </button>

        <button
          type="button"
          className="fb-menu-item"
          role="menuitem"
          onClick={() => {
            onGotoPage(1);
            closeMoreMenu();
          }}
        >
          <ChevronsLeftIcon style={{ width: 15, height: 15 }} />
          <span>Goto First Page</span>
        </button>

        <button
          type="button"
          className="fb-menu-item"
          role="menuitem"
          onClick={() => {
            if (totalPages > 0) onGotoPage(totalPages);
            closeMoreMenu();
          }}
        >
          <ChevronsRightIcon style={{ width: 15, height: 15 }} />
          <span>Goto Last Page</span>
        </button>

        <button
          type="button"
          className={`fb-menu-item ${!soundEnabled ? 'fb-btn-muted' : ''}`}
          role="menuitem"
          onClick={() => {
            onToggleSound();
            closeMoreMenu();
          }}
        >
          <VolumeIcon muted={!soundEnabled} style={{ width: 15, height: 15 }} />
          <span>{soundEnabled ? 'Turn off Sound' : 'Turn on Sound'}</span>
        </button>

        <button
          type="button"
          className="fb-menu-item"
          role="menuitem"
          onClick={() => {
            closeMoreMenu();
            onOpenHelp();
          }}
        >
          <HelpIcon style={{ width: 15, height: 15 }} />
          <span>Keyboard &amp; Gestures</span>
        </button>
      </div>
    </nav>
  );
}
