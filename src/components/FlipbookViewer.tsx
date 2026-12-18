import {
  forwardRef,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useStore } from 'zustand';
import { createMountedFlipEngine } from '../engine/createFlipEngine';
import { resolveEngineKind } from '../engine/detectEngine';
import {
  getMaxSpreadIndex,
  pageToSpreadIndex,
  type FlipEngine,
  type SpreadSlotLayout,
} from '../engine/types';
import { getNextDocumentSpreadPage } from '../engine/stepTurn';
import { PageCacheManager } from '../pdf/pageCache';
import { PdfService } from '../pdf/pdfService';
import { createFlipbookStore } from '../store/flipbookStore';
import type {
  FlipbookOptions,
  OutlineNode,
  PageMode,
  ResolvedTheme,
  ThemeMode,
} from '../types/flipbook';
import { ContactPopover } from './ContactPopover';
import { ChevronLeftIcon, ChevronRightIcon } from './Icons';
import { Sidebar } from './Sidebar';
import { Toolbar } from './Toolbar';

const PdfOverlayLayer = lazy(() =>
  import('./PdfOverlayLayer').then((module) => ({ default: module.PdfOverlayLayer })),
);
const ShareDialog = lazy(() =>
  import('./Dialogs').then((module) => ({ default: module.ShareDialog })),
);
const HelpDialog = lazy(() =>
  import('./Dialogs').then((module) => ({ default: module.HelpDialog })),
);
const SearchPopover = lazy(() =>
  import('./Dialogs').then((module) => ({ default: module.SearchPopover })),
);

export interface FlipbookHandle {
  gotoPage: (page: number) => void;
  next: () => void;
  prev: () => void;
  setZoom: (zoom: number) => void;
  setTheme: (theme: ThemeMode) => void;
  getCacheStats: () => ReturnType<PageCacheManager['getBudgetStats']>;
  dispose: () => void;
}

function resolveTheme(mode: ThemeMode): ResolvedTheme {
  if (mode === 'light' || mode === 'dark') return mode;
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return 'light';
}

function resolveAutoPageMode(
  option: FlipbookOptions['pageMode'],
  containerWidth: number,
  pageCount: number,
): PageMode {
  if (option === 'single' || option === 'double') return option;
  if (pageCount <= 2) return 'single';
  return containerWidth < 680 ? 'single' : 'double';
}

// Keyboard ownership stays with the focused or most recently interacted
// viewer. A single viewer acts as the default owner only when focus is on the
// page body, so host inputs and controls outside the viewer keep their keys.
const viewerTokens = new Set<symbol>();
let activeViewerToken: symbol | null = null;

function isInteractiveHostTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(
    target.closest(
      'a[href], button, input, textarea, select, summary, dialog, [popover], [contenteditable="true"], [role="button"], [role="link"]',
    ),
  );
}

function isFocusedWithinViewer(root: HTMLElement | null): boolean {
  if (!root) return false;
  let node: Element | null = document.activeElement;
  while (node) {
    if (node === root || root.contains(node)) return true;
    const inner: Element | null = (node as HTMLElement).shadowRoot?.activeElement ?? null;
    if (inner && (inner === root || root.contains(inner))) return true;
    node = inner;
  }
  return false;
}

export const FlipbookViewer = forwardRef<FlipbookHandle, FlipbookOptions>(
  function FlipbookViewer(props, ref) {
    const {
      source,
      openPage = 1,
      engine: preferredEngine = 'auto',
      pageMode: pageModeOption = 'auto',
      direction = 'ltr',
      theme: initialTheme = 'light',
      duration = 700,
      stiffness = 1.5,
      hard = 'none',
      backgroundImage = '',
      backgroundColor = '',
      transparent = false,
      soundEnable = true,
      soundFile = '/sound/turn2.mp3',
      enableDownload = true,
      search = true,
      enableAnnotation = true,
      scrollWheel = true,
      zoomRatio = 1.25,
      maxDpr = 2,
      maxTextureSize = 2048,
      cacheBudgetBytes = 96 * 1024 * 1024,
      autoPlayDuration = 5000,
      autoPlay: showAutoPlay = false,
      autoPlayStart = false,
      controlsPosition = 'bottom',
      autoEnableOutline = false,
      autoEnableThumbnail = false,
      cMapUrl = '/cmaps/',
      title = '',
      showContactWidget = false,
      onPageChange,
      onReady,
    } = props;

    const searchPopoverId = useId();
    const rootRef = useRef<HTMLDivElement | null>(null);
    const stageHostRef = useRef<HTMLDivElement | null>(null);
    const audioRef = useRef<HTMLAudioElement | null>(null);

    const store = useMemo(
      () =>
        createFlipbookStore({
          initialPage: openPage,
          pageMode: pageModeOption === 'single' ? 'single' : 'double',
          direction,
          themeMode: initialTheme,
          resolvedTheme: resolveTheme(initialTheme),
          engineKind: resolveEngineKind(preferredEngine),
          soundEnabled: soundEnable,
          autoPlay: autoPlayStart && showAutoPlay,
        }),
      // Store is instantiated once per viewer instance
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [],
    );

    const currentPage = useStore(store, (s) => s.currentPage);
    const totalPages = useStore(store, (s) => s.totalPages);
    const pageMode = useStore(store, (s) => s.pageMode);
    const storeDirection = useStore(store, (s) => s.direction);
    const zoom = useStore(store, (s) => s.zoom);
    const minZoom = useStore(store, (s) => s.minZoom);
    const maxZoom = useStore(store, (s) => s.maxZoom);
    const themeMode = useStore(store, (s) => s.themeMode);
    const resolvedTheme = useStore(store, (s) => s.resolvedTheme);
    const engineKind = useStore(store, (s) => s.engineKind);
    const activeSidebar = useStore(store, (s) => s.activeSidebar);
    const isShareOpen = useStore(store, (s) => s.isShareOpen);
    const isHelpOpen = useStore(store, (s) => s.isHelpOpen);
    const isSearchOpen = useStore(store, (s) => s.isSearchOpen);
    const soundEnabled = useStore(store, (s) => s.soundEnabled);
    const autoPlay = useStore(store, (s) => s.autoPlay);
    const isLoading = useStore(store, (s) => s.isLoading);
    const loadingMessage = useStore(store, (s) => s.loadingMessage);
    const errorMessage = useStore(store, (s) => s.errorMessage);
    const outline = useStore(store, (s) => s.outline);

    const [spreadLayouts, setSpreadLayouts] = useState<SpreadSlotLayout[]>([]);
    const [isAnimating, setIsAnimating] = useState(false);
    const [documentVersion, setDocumentVersion] = useState(0);
    const [pageRenderError, setPageRenderError] = useState<{
      pageNumber: number;
      message: string;
    } | null>(null);
    const [loadAttempt, setLoadAttempt] = useState(0);
    const [pageLayerAttempt, setPageLayerAttempt] = useState(0);
    const documentEpochRef = useRef(0);
    const lifecycleRef = useRef<(() => void) | null>(null);
    const viewerTokenRef = useRef<symbol | null>(null);
    if (!viewerTokenRef.current) {
      viewerTokenRef.current = Symbol('flipbook-viewer');
    }
    const viewerToken = viewerTokenRef.current;

    const pageAspectRef = useRef(0.707);
    const engineRef = useRef<FlipEngine | null>(null);
    const pdfServiceRef = useRef<PdfService | null>(null);
    if (!pdfServiceRef.current) {
      pdfServiceRef.current = new PdfService();
    }
    const pdfService = pdfServiceRef.current;

    const pageCacheRef = useRef<PageCacheManager | null>(null);
    if (!pageCacheRef.current) {
      pageCacheRef.current = new PageCacheManager({
        maxBudgetBytes: cacheBudgetBytes,
        maxDpr,
        maxTextureSize,
        onEvict: (entry) => {
          if (!entry.isThumbnail) {
            engineRef.current?.clearPageTexture(entry.pageNumber);
          }
        },
        onPageReady: (entry) => {
          if (!entry.isThumbnail) {
            setPageRenderError((prev) =>
              prev && prev.pageNumber === entry.pageNumber ? null : prev,
            );
            engineRef.current?.setPageTexture(entry.pageNumber, {
              pageNumber: entry.pageNumber,
              width: entry.width,
              height: entry.height,
              bitmap: entry.bitmap,
              aspectRatio: entry.width / Math.max(1, entry.height),
            });
          }
        },
        onPageError: (failure) => {
          setPageRenderError({
            pageNumber: failure.pageNumber,
            message:
              failure.error instanceof Error
                ? failure.error.message
                : 'Unable to render this page.',
          });
        },
      });
    }
    const pageCache = pageCacheRef.current;

    const latestPropsRef = useRef({
      onPageChange,
      onReady,
      soundEnable,
      soundFile,
      pageModeOption,
      openPage,
    });
    latestPropsRef.current = {
      onPageChange,
      onReady,
      soundEnable,
      soundFile,
      pageModeOption,
      openPage,
    };

    const schedulePrefetch = useCallback(
      (page: number) => {
        const state = store.getState();
        if (state.totalPages <= 0) return;
        const stageEl = stageHostRef.current;
        const stageW = stageEl?.clientWidth || 800;
        const stageH = stageEl?.clientHeight || 600;
        const spreadCols = state.pageMode === 'single' ? 1 : 2;
        const ratio = pageAspectRef.current;
        const width = Math.min(stageW / spreadCols, stageH * ratio) * 0.93;
        const pageCssWidth = Math.max(1, width);
        const pageCssHeight = pageCssWidth / ratio;

        const deviceDpr =
          typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
        pageCache.updatePrefetchWindow({
          activePage: page,
          pageCount: state.totalPages,
          pageMode: state.pageMode,
          direction: state.direction,
          pageCssWidth,
          pageCssHeight,
          zoom: state.zoom,
          deviceDpr: Math.max(1.5, deviceDpr),
        });
      },
      [pageCache, store],
    );

    const playTurnSound = useCallback(() => {
      if (!store.getState().soundEnabled) return;
      try {
        if (!audioRef.current) {
          audioRef.current = new Audio(latestPropsRef.current.soundFile);
        }
        audioRef.current.currentTime = 0;
        void audioRef.current.play().catch(() => {
          // Ignore browser autoplay policy error before gesture
        });
      } catch {
        // Ignore audio errors in headless environments
      }
    }, [store]);

    // Sync system color-scheme changes when themeMode === 'auto'
    useEffect(() => {
      if (themeMode !== 'auto' || typeof window.matchMedia !== 'function') return;
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      const update = () => {
        const next: ResolvedTheme = mq.matches ? 'dark' : 'light';
        store.getState().setThemeMode('auto', next);
        engineRef.current?.setTheme(next);
      };
      mq.addEventListener('change', update);
      return () => mq.removeEventListener('change', update);
    }, [themeMode, store]);

    // Main lifecycle: mount FlipEngine, load PDF, wire ResizeObserver, dispose cleanly
    useEffect(() => {
      const host = stageHostRef.current;
      if (!host) return;

      let disposed = false;
      let zoomTimer: number | undefined;
      let engine: FlipEngine | null = null;
      let resizeObserver: ResizeObserver | null = null;
      const documentEpoch = ++documentEpochRef.current;
      const isCurrent = () => !disposed && documentEpoch === documentEpochRef.current;

      const release = () => {
        if (disposed) return;
        disposed = true;
        if (documentEpochRef.current === documentEpoch) {
          documentEpochRef.current++;
        }
        window.clearTimeout(zoomTimer);
        host.classList.remove('fb-zooming');
        resizeObserver?.disconnect();
        resizeObserver = null;
        pageCache.dispose();
        if (engine) {
          if (engineRef.current === engine) {
            engineRef.current = null;
          }
          try {
            engine.dispose();
          } catch {
            // A partially mounted engine may already be disposed.
          }
          engine = null;
        } else if (engineRef.current) {
          engineRef.current = null;
        }
        void pdfService.dispose();
      };
      lifecycleRef.current = release;

      setDocumentVersion(documentEpoch);
      setPageRenderError(null);
      setSpreadLayouts([]);
      setIsAnimating(false);
      const stateAtMount = store.getState();
      if (stateAtMount.totalPages > 0 || stateAtMount.documentTitle || stateAtMount.errorMessage) {
        stateAtMount.resetDocument();
      }
      // React StrictMode runs mount → cleanup → mount in development. The
      // ref-held cache/service instances may have been disposed by the first
      // cleanup; revive them so rendering and prefetching become functional
      // again on the second mount.
      pageCache.revive();

      try {
        engine = createMountedFlipEngine(
          preferredEngine,
          {
            onPageChange: (page) => {
              if (!isCurrent()) return;
              store.getState().setCurrentPage(page);
              latestPropsRef.current.onPageChange?.(page, store.getState().totalPages);
            },
            onFlipStart: () => {
              if (!isCurrent()) return;
              setIsAnimating(true);
              playTurnSound();
            },
            onFlipEnd: () => {
              if (!isCurrent()) return;
              setIsAnimating(false);
              if (engine) {
                setSpreadLayouts(engine.getSpreadLayouts());
              }
            },
            onZoomChange: (z, minZ, maxZ) => {
              if (!isCurrent()) return;
              store.getState().setZoomState(z, minZ, maxZ);
              // Reuse the current textures during a wheel burst. Rebuild PDF layers once at rest.
              host.classList.add('fb-zooming');
              window.clearTimeout(zoomTimer);
              zoomTimer = window.setTimeout(() => {
                zoomTimer = undefined;
                host.classList.remove('fb-zooming');
                if (!isCurrent() || !engine) return;
                setSpreadLayouts(engine.getSpreadLayouts());
                schedulePrefetch(store.getState().currentPage);
              }, 160);
            },
            onRequestPages: () => {
              if (!isCurrent()) return;
              schedulePrefetch(store.getState().currentPage);
            },
            onSpreadLayoutChange: (layouts) => {
              if (!isCurrent() || zoomTimer !== undefined) return;
              setSpreadLayouts(layouts);
            },
          },
          host,
        );
      } catch (err) {
        if (!disposed) {
          const msg =
            err instanceof Error && err.message
              ? err.message
              : 'Unable to initialize the flipbook renderer.';
          store.getState().setError(msg);
        }
        release();
        return;
      }

      if (!engine) {
        release();
        return;
      }
      const activeEngine = engine;
      engineRef.current = activeEngine;
      store.getState().setEngineKind(activeEngine.kind);
      activeEngine.setTheme(store.getState().resolvedTheme);
      activeEngine.setDirection(store.getState().direction);
      activeEngine.setGestureOptions({ scrollWheel, zoomRatio });

      resizeObserver = new ResizeObserver((entries) => {
        if (!isCurrent() || !engine) return;
        const entry = entries[0];
        if (!entry) return;
        const { width, height } = entry.contentRect;
        if (width > 0 && height > 0) {
          engine.resize(width, height);
          if (
            latestPropsRef.current.pageModeOption === 'auto' &&
            store.getState().totalPages > 0
          ) {
            const autoMode = resolveAutoPageMode(
              'auto',
              width,
              store.getState().totalPages,
            );
            if (autoMode !== store.getState().pageMode) {
              store.getState().setPageMode(autoMode);
              engine.setPageMode(autoMode);
            }
          }
          schedulePrefetch(store.getState().currentPage);
        }
      });
      resizeObserver.observe(host);

      pageCache.setExecutor(pdfService);
      store.getState().setLoading(true, 'Loading PDF...');

      (async () => {
        try {
          const docMeta = await pdfService.load(source, cMapUrl);
          if (!isCurrent() || !engine) return;

          const initialMode = resolveAutoPageMode(
            latestPropsRef.current.pageModeOption,
            host.clientWidth || 800,
            docMeta.pageCount,
          );
          const requestedPage = latestPropsRef.current.openPage;
          const initialPage = Math.min(Math.max(1, requestedPage), docMeta.pageCount);

          store.getState().setPageMode(initialMode);
          store.getState().setDocumentLoaded({
            totalPages: docMeta.pageCount,
            title: title || docMeta.title,
            outline: docMeta.outline,
            initialPage,
          });

          if (autoEnableOutline && docMeta.outline.length > 0) {
            store.getState().toggleSidebar('outline');
          } else if (autoEnableThumbnail) {
            store.getState().toggleSidebar('thumbnails');
          }

          pageAspectRef.current = docMeta.aspectRatio;
          engine.setPageMode(initialMode);
          engine.setDocumentInfo({
            pageCount: docMeta.pageCount,
            pageAspectRatio: docMeta.aspectRatio,
            hardMode: hard,
            duration,
            stiffness,
          });
          engine.gotoPage(initialPage, true);
          schedulePrefetch(initialPage);
          setSpreadLayouts(engine.getSpreadLayouts());

          latestPropsRef.current.onReady?.(docMeta.pageCount);
        } catch (err) {
          if (!isCurrent()) return;
          const msg = err instanceof Error ? err.message : 'Unable to load PDF document.';
          store.getState().setError(msg);
        }
      })();

      return () => {
        if (lifecycleRef.current === release) {
          lifecycleRef.current = null;
        }
        release();
      };
      // Re-initialize engine & PDF when source or engine preference changes
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [source, preferredEngine, loadAttempt]);

    // Sync option changes (including Web Component attribute updates) with the
    // active engine, store, and render cache.
    useEffect(() => {
      engineRef.current?.setGestureOptions({ scrollWheel, zoomRatio });
    }, [scrollWheel, zoomRatio]);

    useEffect(() => {
      const state = store.getState();
      if (state.direction === direction) return;
      state.setDirection(direction);
      engineRef.current?.setDirection(direction);
      schedulePrefetch(state.currentPage);
    }, [direction, schedulePrefetch, store]);

    useEffect(() => {
      const state = store.getState();
      if (state.totalPages <= 0) return;
      const nextMode = resolveAutoPageMode(
        pageModeOption,
        stageHostRef.current?.clientWidth || 800,
        state.totalPages,
      );
      if (state.pageMode !== nextMode) {
        state.setPageMode(nextMode);
        schedulePrefetch(state.currentPage);
      }
      engineRef.current?.setPageMode(nextMode);
    }, [pageModeOption, schedulePrefetch, store]);

    useEffect(() => {
      store.getState().setSoundEnabled(soundEnable);
    }, [soundEnable, store]);

    useEffect(() => {
      const nextResolved = resolveTheme(initialTheme);
      const state = store.getState();
      if (state.themeMode === initialTheme && state.resolvedTheme === nextResolved) {
        return;
      }
      state.setThemeMode(initialTheme, nextResolved);
      engineRef.current?.setTheme(nextResolved);
    }, [initialTheme, store]);

    useEffect(() => {
      pageCache.setMaxDpr(maxDpr);
      if (store.getState().totalPages > 0) {
        schedulePrefetch(store.getState().currentPage);
      }
    }, [maxDpr, pageCache, schedulePrefetch, store]);

    // AutoPlay timer
    useEffect(() => {
      if (!autoPlay || totalPages <= 0) return;
      const timer = window.setInterval(() => {
        const eng = engineRef.current;
        if (!eng) return;
        const state = store.getState();
        if (state.totalPages <= 0) return;
        const nextPage = getNextDocumentSpreadPage(
          state.currentPage,
          state.totalPages,
          state.pageMode,
        );
        eng.gotoPage(nextPage);
      }, autoPlayDuration);
      return () => window.clearInterval(timer);
    }, [autoPlay, totalPages, autoPlayDuration, store]);

    // Keyboard shortcuts are scoped to the focused or most recently
    // interacted viewer. Host inputs and controls keep their keyboard behavior.
    useEffect(() => {
      const root = rootRef.current;
      viewerTokens.add(viewerToken);
      const activate = () => {
        activeViewerToken = viewerToken;
      };
      root?.addEventListener('pointerdown', activate, true);
      root?.addEventListener('focusin', activate, true);

      const onKeyDown = (e: KeyboardEvent) => {
        if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
        const pathTarget = e.composedPath?.()[0] ?? e.target;
        const target = pathTarget instanceof HTMLElement ? pathTarget : null;
        if (
          target &&
          (target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.closest('dialog, [popover], select') ||
            target.isContentEditable)
        ) {
          return;
        }
        const focusedInside = isFocusedWithinViewer(root);
        if (focusedInside) {
          activeViewerToken = viewerToken;
        }
        if (!focusedInside && activeViewerToken !== viewerToken) {
          const isDefaultSingleOwner =
            activeViewerToken === null && viewerTokens.size === 1;
          if (!isDefaultSingleOwner) return;
        }
        const activeEl = document.activeElement;
        const focusedHostElement =
          activeEl &&
          activeEl !== document.body &&
          activeEl !== document.documentElement &&
          !focusedInside;
        if (focusedHostElement) return;
        if (!focusedInside && isInteractiveHostTarget(e.target)) return;
        if (e.key === 'ArrowLeft') {
          engineRef.current?.prev();
        } else if (e.key === 'ArrowRight') {
          engineRef.current?.next();
        } else if (e.key === '+' || e.key === '=') {
          engineRef.current?.zoomBy(1);
        } else if (e.key === '-') {
          engineRef.current?.zoomBy(-1);
        }
      };
      window.addEventListener('keydown', onKeyDown);
      return () => {
        window.removeEventListener('keydown', onKeyDown);
        root?.removeEventListener('pointerdown', activate, true);
        root?.removeEventListener('focusin', activate, true);
        viewerTokens.delete(viewerToken);
        if (activeViewerToken === viewerToken) activeViewerToken = null;
      };
    }, [viewerToken]);

    // Sync fullscreen state with browser
    useEffect(() => {
      const onFsChange = () => {
        store.getState().setFullscreen(Boolean(document.fullscreenElement));
      };
      document.addEventListener('fullscreenchange', onFsChange);
      return () => document.removeEventListener('fullscreenchange', onFsChange);
    }, [store]);

    const handleGotoPage = useCallback((page: number, immediate = false) => {
      engineRef.current?.gotoPage(page, immediate);
    }, []);

    const handlePrev = useCallback(() => {
      engineRef.current?.prev();
    }, []);

    const handleNext = useCallback(() => {
      engineRef.current?.next();
    }, []);

    const handleRetryPageRender = useCallback(() => {
      pageCache.retryFailedPages();
      setPageRenderError(null);
      setPageLayerAttempt((attempt) => attempt + 1);
      schedulePrefetch(store.getState().currentPage);
    }, [pageCache, schedulePrefetch, store]);

    const handleRetryLoad = useCallback(() => {
      store.getState().setError(null);
      setLoadAttempt((attempt) => attempt + 1);
    }, [store]);

    const handleLayerError = useCallback((pageNumber: number, message: string) => {
      setPageRenderError({ pageNumber, message });
    }, []);

    const handleTogglePageMode = useCallback(() => {
      const nextMode: PageMode = store.getState().pageMode === 'single' ? 'double' : 'single';
      store.getState().setPageMode(nextMode);
      engineRef.current?.setPageMode(nextMode);
      schedulePrefetch(store.getState().currentPage);
    }, [schedulePrefetch, store]);

    const handleToggleTheme = useCallback(() => {
      const nextTheme: ResolvedTheme =
        store.getState().resolvedTheme === 'dark' ? 'light' : 'dark';
      store.getState().setThemeMode(nextTheme, nextTheme);
      engineRef.current?.setTheme(nextTheme);
    }, [store]);

    const handleToggleFullscreen = useCallback(async () => {
      const root = rootRef.current;
      if (!root) return;
      try {
        if (!document.fullscreenElement) {
          await root.requestFullscreen();
        } else {
          await document.exitFullscreen();
        }
      } catch {
        // Ignore fullscreen API rejections
      }
    }, []);

    const handleSelectOutlineNode = useCallback(
      async (node: OutlineNode) => {
        if (node.url) {
          window.open(node.url, '_blank', 'noopener noreferrer');
          return;
        }
        if (node.pageNumber) {
          handleGotoPage(node.pageNumber);
          return;
        }
        if (node.dest) {
          const epoch = documentEpochRef.current;
          const resolved = await pdfService.resolveDestinationPage(node.dest);
          if (resolved !== null && epoch === documentEpochRef.current) {
            handleGotoPage(resolved);
          }
        }
      },
      [handleGotoPage, pdfService],
    );

    useImperativeHandle(
      ref,
      () => ({
        gotoPage: handleGotoPage,
        next: handleNext,
        prev: handlePrev,
        setZoom: (z: number) => engineRef.current?.setZoom(z),
        setTheme: (mode: ThemeMode) => {
          const resolved = resolveTheme(mode);
          store.getState().setThemeMode(mode, resolved);
          engineRef.current?.setTheme(resolved);
        },
        getCacheStats: () => pageCache.getBudgetStats(),
        dispose: () => {
          if (lifecycleRef.current) {
            lifecycleRef.current();
          } else {
            pageCache.dispose();
            engineRef.current?.dispose();
            engineRef.current = null;
            void pdfService.dispose();
          }
        },
      }),
      [handleGotoPage, handleNext, handlePrev, pageCache, pdfService, store],
    );

    const isRtl = storeDirection === 'rtl';
    const spreadIndex = pageToSpreadIndex(currentPage, pageMode);
    const maxSpread = getMaxSpreadIndex(totalPages, pageMode);
    const atStart = spreadIndex <= 0;
    const atEnd = totalPages > 0 && spreadIndex >= maxSpread;
    const prevDisabled = isRtl ? atEnd : atStart;
    const nextDisabled = isRtl ? atStart : atEnd;

    const shareUrl = useMemo(() => {
      if (typeof window === 'undefined') return '';
      const url = new URL(window.location.href);
      url.hash = `#page=${currentPage}`;
      return url.toString();
    }, [currentPage]);

    const rootClasses = [
      'fb-root',
      `fb-controls-${controlsPosition}`,
      activeSidebar !== 'none' ? 'fb-sidemenu-open' : '',
      zoom > 1.01 ? 'fb-zoomed' : '',
      transparent ? 'fb-transparent' : '',
      backgroundImage ? 'fb-has-bg-image' : '',
    ]
      .filter(Boolean)
      .join(' ');

    return (
      <div
        ref={rootRef}
        tabIndex={0}
        className={rootClasses}
        dir={storeDirection}
        data-theme={resolvedTheme}
        data-engine={engineKind}
        data-page={currentPage}
        data-total-pages={totalPages}
        data-page-mode={pageMode}
        style={{
          backgroundImage: backgroundImage ? `url('${backgroundImage}')` : undefined,
          backgroundColor: backgroundColor || undefined,
        }}
      >
        <div className="fb-stage-shell">
          <div ref={stageHostRef} className="fb-stage-viewport">
            {enableAnnotation && spreadLayouts.length > 0 && !errorMessage && (
              <Suspense fallback={null}>
                <PdfOverlayLayer
                  pdfService={pdfService}
                  documentVersion={documentVersion}
                  layouts={spreadLayouts}
                  isAnimating={isAnimating}
                  enabled={!isLoading}
                  retryAttempt={pageLayerAttempt}
                  onLayerError={handleLayerError}
                  onNavigatePage={handleGotoPage}
                />
              </Suspense>
            )}
          </div>
        </div>

        <button
          type="button"
          className="fb-side-arrow fb-side-arrow-prev"
          aria-label="Previous Page"
          disabled={prevDisabled || isLoading}
          onClick={handlePrev}
        >
          <ChevronLeftIcon style={{ width: 28, height: 28 }} />
        </button>

        <button
          type="button"
          className="fb-side-arrow fb-side-arrow-next"
          aria-label="Next Page"
          disabled={nextDisabled || isLoading}
          onClick={handleNext}
        >
          <ChevronRightIcon style={{ width: 28, height: 28 }} />
        </button>

        <Sidebar
          activeSidebar={activeSidebar}
          totalPages={totalPages}
          currentPage={currentPage}
          outline={outline}
          pageCache={pageCache}
          documentVersion={documentVersion}
          onSelectPage={handleGotoPage}
          onSelectOutlineNode={handleSelectOutlineNode}
          onClose={controlsPosition === 'hide' || activeSidebar === 'outline'
            ? store.getState().closeSidebar
            : undefined}
        />

        {controlsPosition !== 'hide' && (
          <Toolbar
            currentPage={currentPage}
            totalPages={totalPages}
            pageMode={pageMode}
            direction={storeDirection}
            zoom={zoom}
            minZoom={minZoom}
            maxZoom={maxZoom}
            resolvedTheme={resolvedTheme}
            activeSidebar={activeSidebar}
            soundEnabled={soundEnabled}
            autoPlay={autoPlay}
            showAutoPlay={showAutoPlay}
            enableDownload={enableDownload}
            downloadUrl={typeof source === 'string' ? source : null}
            enableSearch={search}
            hasOutline={outline.length > 0}
            onOpenSearch={() => store.getState().setSearchOpen(true)}
            onPrev={handlePrev}
            onNext={handleNext}
            onGotoPage={handleGotoPage}
            onToggleAutoPlay={() => store.getState().setAutoPlay(!autoPlay)}
            onToggleSidebar={(panel) => store.getState().toggleSidebar(panel)}
            onZoomToggle={() => engineRef.current?.setZoom(zoom > 1.01 ? 1 : 1.75)}
            onZoomIn={() => engineRef.current?.zoomBy(1)}
            onZoomOut={() => engineRef.current?.zoomBy(-1)}
            onToggleFullscreen={handleToggleFullscreen}
            onTogglePageMode={handleTogglePageMode}
            onToggleSound={() => store.getState().toggleSound()}
            onToggleTheme={handleToggleTheme}
            onOpenShare={() => store.getState().setShareOpen(true)}
            onOpenHelp={() => store.getState().setHelpOpen(true)}
          />
        )}

        {isLoading && (
          <div className="fb-loading-pill" role="status" aria-live="polite">
            <div className="fb-spinner" aria-hidden="true" />
            <span>{loadingMessage}</span>
          </div>
        )}

        {errorMessage && (
          <div className="fb-loading-pill" role="alert">
            <span>{errorMessage}</span>
            <button
              type="button"
              className="fb-retry-button"
              onClick={handleRetryLoad}
            >
              Retry
            </button>
          </div>
        )}

        {pageRenderError && (
          <div className="fb-loading-pill" role="alert">
            <span>
              Page {pageRenderError.pageNumber} could not be rendered.
            </span>
            <button
              type="button"
              className="fb-retry-button"
              onClick={handleRetryPageRender}
            >
              Retry page
            </button>
          </div>
        )}

        {showContactWidget && <ContactPopover />}

        {isShareOpen && (
          <Suspense fallback={null}>
            <ShareDialog
              open
              shareUrl={shareUrl}
              onClose={() => store.getState().setShareOpen(false)}
            />
          </Suspense>
        )}

        {isHelpOpen && (
          <Suspense fallback={null}>
            <HelpDialog
              open
              onClose={() => store.getState().setHelpOpen(false)}
            />
          </Suspense>
        )}

        {search && isSearchOpen && (
          <Suspense fallback={null}>
            <SearchPopover
              id={searchPopoverId}
              pdfService={pdfService}
              documentVersion={documentVersion}
              onNavigatePage={handleGotoPage}
              open
              onClose={() => store.getState().setSearchOpen(false)}
            />
          </Suspense>
        )}
      </div>
    );
  },
);
