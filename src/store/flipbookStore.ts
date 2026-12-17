import { createStore, type StoreApi } from 'zustand/vanilla';
import type {
  ActiveSidebar,
  Direction,
  EngineKind,
  OutlineNode,
  PageMode,
  ResolvedTheme,
  ThemeMode,
} from '../types/flipbook';

export interface FlipbookUIState {
  currentPage: number;
  totalPages: number;
  pageMode: PageMode;
  direction: Direction;
  zoom: number;
  minZoom: number;
  maxZoom: number;
  themeMode: ThemeMode;
  resolvedTheme: ResolvedTheme;
  engineKind: EngineKind;
  activeSidebar: ActiveSidebar;
  isFullscreen: boolean;
  isShareOpen: boolean;
  isHelpOpen: boolean;
  isSearchOpen: boolean;
  soundEnabled: boolean;
  autoPlay: boolean;
  isLoading: boolean;
  loadingMessage: string;
  errorMessage: string | null;
  documentTitle: string;
  outline: OutlineNode[];

  setDocumentLoaded: (payload: {
    totalPages: number;
    title: string;
    outline: OutlineNode[];
    initialPage: number;
  }) => void;
  resetDocument: () => void;
  setCurrentPage: (page: number) => void;
  setPageMode: (mode: PageMode) => void;
  setDirection: (direction: Direction) => void;
  setZoomState: (zoom: number, minZoom: number, maxZoom: number) => void;
  setThemeMode: (mode: ThemeMode, resolved: ResolvedTheme) => void;
  setEngineKind: (kind: EngineKind) => void;
  toggleSidebar: (panel: Exclude<ActiveSidebar, 'none'>) => void;
  closeSidebar: () => void;
  setFullscreen: (open: boolean) => void;
  setShareOpen: (open: boolean) => void;
  setHelpOpen: (open: boolean) => void;
  setSearchOpen: (open: boolean) => void;
  toggleSound: () => void;
  setSoundEnabled: (enabled: boolean) => void;
  setAutoPlay: (active: boolean) => void;
  setLoading: (loading: boolean, message?: string) => void;
  setError: (error: string | null) => void;
}

export interface CreateFlipbookStoreOptions {
  initialPage?: number;
  pageMode?: PageMode;
  direction?: Direction;
  themeMode?: ThemeMode;
  resolvedTheme?: ResolvedTheme;
  engineKind?: EngineKind;
  soundEnabled?: boolean;
  autoPlay?: boolean;
  activeSidebar?: ActiveSidebar;
}

export function createFlipbookStore(
  init: CreateFlipbookStoreOptions = {},
): StoreApi<FlipbookUIState> {
  return createStore<FlipbookUIState>((set) => ({
    currentPage: init.initialPage ?? 1,
    totalPages: 0,
    pageMode: init.pageMode ?? 'double',
    direction: init.direction ?? 'ltr',
    zoom: 1,
    minZoom: 1,
    maxZoom: 3.2,
    themeMode: init.themeMode ?? 'light',
    resolvedTheme: init.resolvedTheme ?? 'light',
    engineKind: init.engineKind ?? 'webgl',
    activeSidebar: init.activeSidebar ?? 'none',
    isFullscreen: false,
    isShareOpen: false,
    isHelpOpen: false,
    isSearchOpen: false,
    soundEnabled: init.soundEnabled ?? true,
    autoPlay: init.autoPlay ?? false,
    isLoading: true,
    loadingMessage: 'Loading PDF...',
    errorMessage: null,
    documentTitle: '',
    outline: [],

    setDocumentLoaded: ({ totalPages, title, outline, initialPage }) =>
      set({
        totalPages,
        documentTitle: title,
        outline,
        currentPage: initialPage,
        isLoading: false,
        errorMessage: null,
      }),

    resetDocument: () =>
      set({
        totalPages: 0,
        documentTitle: '',
        outline: [],
        currentPage: 1,
        isLoading: true,
        loadingMessage: 'Loading PDF...',
        errorMessage: null,
      }),

    setCurrentPage: (currentPage) => set({ currentPage }),
    setPageMode: (pageMode) => set({ pageMode }),
    setDirection: (direction) => set({ direction }),
    setZoomState: (zoom, minZoom, maxZoom) => set({ zoom, minZoom, maxZoom }),
    setThemeMode: (themeMode, resolvedTheme) => set({ themeMode, resolvedTheme }),
    setEngineKind: (engineKind) => set({ engineKind }),

    toggleSidebar: (panel) =>
      set((state) => ({
        activeSidebar: state.activeSidebar === panel ? 'none' : panel,
      })),

    closeSidebar: () => set({ activeSidebar: 'none' }),
    setFullscreen: (isFullscreen) => set({ isFullscreen }),
    setShareOpen: (isShareOpen) => set({ isShareOpen }),
    setHelpOpen: (isHelpOpen) => set({ isHelpOpen }),
    setSearchOpen: (isSearchOpen) => set({ isSearchOpen }),
    toggleSound: () => set((state) => ({ soundEnabled: !state.soundEnabled })),
    setSoundEnabled: (soundEnabled) => set({ soundEnabled }),
    setAutoPlay: (autoPlay) => set({ autoPlay }),
    setLoading: (isLoading, message) =>
      set((state) => ({
        isLoading,
        loadingMessage: message ?? state.loadingMessage,
      })),
    setError: (errorMessage) => set({ errorMessage, isLoading: false }),
  }));
}
